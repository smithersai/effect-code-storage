// Run inside the clean tarball consumer. Only loopback traffic and a disposable test key.
import assert from "node:assert/strict"
import { generateKeyPairSync } from "node:crypto"
import { once } from "node:events"
import { createServer } from "node:http"
import { after, test } from "node:test"
import { gzipSync } from "node:zlib"
import { CodeStorage } from "@smthrs/effect-code-storage"
import { Effect, Layer, Redacted } from "effect"
import { FetchHttpClient } from "effect/http"

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" })
const key = Redacted.make(privateKey.export({ type: "pkcs8", format: "pem" }))
const cursor = "page +/=?&雪"
const page = { paths: [], entries: [], ref: "main" }

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost")
  const [, , , repo, action] = url.pathname.split("/")
  if (action === "file") {
    const plain = Buffer.from(url.searchParams.get("path") ?? "")
    const body = repo === "identity" ? plain : gzipSync(plain)
    if (repo !== "identity") res.setHeader("Content-Encoding", "gzip")
    res.setHeader("Content-Length", body.length)
    res.end(body)
    return
  }
  if (action !== "files") {
    res.writeHead(404).end()
    return
  }
  if (repo.startsWith("retry-")) {
    res.writeHead(429, { "Retry-After": repo.slice(6) }).end()
    return
  }
  res.setHeader("Content-Type", "application/json")
  if (repo === "malformed") {
    res.write('{"paths":["')
    res.write(Buffer.from([0xff]))
    res.end('"],"entries":[],"ref":"main","has_more":false}')
    return
  }
  if (url.searchParams.get("cursor") === cursor) {
    res.end(JSON.stringify({ ...page, paths: ["last"], has_more: false }))
    return
  }
  const next = repo === "empty" ? "" : cursor
  res.end(JSON.stringify({ ...page, has_more: true, next_cursor: next }))
})
server.listen(0, "127.0.0.1")
await once(server, "listening")
after(() => new Promise((resolve) => server.close(resolve)))
const apiUrl = "http://127.0.0.1:" + server.address().port
const layer = CodeStorage.CodeStorage.layer({ org: "test", key, apiUrl }).pipe(Layer.provide(FetchHttpClient.layer))
const run = f => Effect.runPromise(CodeStorage.CodeStorage.use(f).pipe(Effect.provide(layer)))
const fail = f => run(client => Effect.flip(f(client)))

for (const text of ["", "x", "雪"]) {
  test("gzip permits exactly " + Buffer.byteLength(text) + " decoded bytes", async () => {
    const file = await run(client => client.readFile("gzip", { path: text, maxBytes: Buffer.byteLength(text) }))
    assert.deepEqual(Buffer.from(file.bytes), Buffer.from(text))
  })
}

test("the decoded stream still enforces the cap when compressed data is small", async () => {
  const error = await fail(client => client.readFile("gzip", { path: "x".repeat(1024), maxBytes: 128 }))
  assert.equal(error.code, "too_large")
  assert.equal(error.size, undefined)
})

test("identity responses retain the declared file size", async () => {
  const error = await fail(client => client.readFile("identity", { path: "tiny", maxBytes: 3 }))
  assert.equal(error.code, "too_large")
  assert.equal(error.size, 4)
})

test("opaque cursor round trips through a real URL", async () => {
  const first = await run(client => client.listFiles("ok"))
  assert.equal(first.nextCursor, cursor)
  const last = await run(client => client.listFiles("ok", { cursor: first.nextCursor }))
  assert.deepEqual(last.paths, ["last"])
  assert.equal(last.nextCursor, undefined)
})

for (const repo of ["empty", "malformed"]) {
  test(repo + " page fails with a typed response error", async () => {
    const error = await fail(client => client.listFiles(repo))
    assert.equal(error.code, "invalid_response")
    assert.equal(error.status, 200)
  })
}

for (const [hint, expected] of [["0", 0], ["3", 3000], ["-1", undefined], ["1.5", undefined]]) {
  test("429 with Retry-After " + hint, async () => {
    const error = await fail(client => client.listFiles("retry-" + hint))
    assert.equal(error.status, 429)
    assert.equal(error.retryAfterMillis, expected)
  })
}
