import { Effect, Stream } from "effect"
import { expect, test } from "vitest"
import { readAtMost, readPackets } from "../src/internal/bounded.ts"
import { brokenBody } from "./fixtures.ts"
import { chunks, collect, offline, repo, utf8 } from "./offlineStorage.ts"

const path = "assets/data.bin"
const read = (body: Response, maxBytes: number) => offline(body).run((c) => c.readFile(repo, { path, maxBytes }))
const fail = (body: Response, maxBytes: number) => offline(body).fail((c) => c.readFile(repo, { path, maxBytes }))
const stream = (body: Response) => offline(body).run((c) => c.streamFile(repo, { path }))
const bytes = (...values: Array<number>) => new Uint8Array(values)

test("a zero-byte file is readable with a zero budget and no blob header", async () => {
  expect(await read(new Response(""), 0)).toEqual({ bytes: bytes(), blobSha: undefined })
})
test("a file's leading BOM and undecodable bytes survive buffered reads", async () => {
  const binary = bytes(239, 187, 191, 255, 0, 128)
  expect((await read(new Response(binary), 6)).bytes).toEqual(binary)
})
test("byte budgets measure UTF-8 octets rather than visible characters", async () => {
  const error = await fail(new Response("🌿"), 3)
  expect(error.code).toBe("too_large")
  expect(error.size).toBeUndefined()
})
test("an understated content length cannot hide a byte after an exact-cap chunk", async () => {
  const body = new Response(chunks(utf8("ok"), utf8("!")), { headers: { "Content-Length": "2" } })
  const error = await fail(body, 2)
  expect(error.code).toBe("too_large")
  expect(error.size).toBeUndefined()
})
test("a declared length below the cap does not pad a shorter body", async () => {
  const body = new Response("abc", { headers: { "Content-Length": "9" } })
  expect((await read(body, 9)).bytes).toEqual(utf8("abc"))
})
test.each(["unknown", "1e3", "0x10", "+4", "3.5", "Infinity"])(
  "an invalid Content-Length of %s leaves the actual byte stream authoritative",
  async (length) => {
    const body = new Response("abc", { headers: { "Content-Length": length } })
    expect((await read(body, 3)).bytes).toEqual(utf8("abc"))
  }
)
test("a decimal content length with leading zeros still counts toward the cap", async () => {
  const body = new Response("abc", { headers: { "Content-Length": "0004" } })
  expect(await fail(body, 3)).toMatchObject({ code: "too_large", size: 4 })
})
test("a tiny file can use the largest safe limit without preallocating that budget", async () => {
  expect((await read(new Response("a"), Number.MAX_SAFE_INTEGER)).bytes).toEqual(utf8("a"))
})
test("partial content carries the received bytes and blob identifier without filling missing ranges", async () => {
  const body = new Response("cd", { status: 206, headers: { "Content-Range": "bytes 2-3/99", "X-Blob-Sha": "abc" } })
  expect(await read(body, 2)).toEqual({ bytes: utf8("cd"), blobSha: "abc" })
})
test("a transport failure after the exact byte cap prevents reporting an incomplete file as whole", async () => {
  expect(await fail(new Response(brokenBody("ab")), 2)).toMatchObject({
    code: "transport",
    operation: "readFile",
    status: 200
  })
})
test("stream metadata is available before a failing body is consumed", async () => {
  const file = await stream(new Response(brokenBody("x"), { status: 206, headers: { "X-Blob-Sha": "blob" } }))
  expect(file.blobSha).toBe("blob")
  expect(await Effect.runPromise(Effect.flip(Stream.runCollect(file.stream)))).toMatchObject({
    code: "transport",
    status: 206
  })
})
test("streaming an empty blob emits no invented content", async () => {
  const file = await stream(new Response(chunks()))
  expect(await collect(file.stream)).toEqual(bytes())
})
test("streaming does not treat content length as a preview limit", async () => {
  const file = await stream(new Response(chunks(utf8("abc"), utf8("de")), { headers: { "Content-Length": "2" } }))
  expect(await collect(file.stream)).toEqual(utf8("abcde"))
})
test("independent response streams retain their own bytes when consumed out of order", async () => {
  const h = offline(new Response("first"), new Response("second"))
  const first = await h.run((c) => c.streamFile(repo, { path: "a" }))
  const second = await h.run((c) => c.streamFile(repo, { path: "b" }))
  expect(await collect(second.stream)).toEqual(utf8("second"))
  expect(await collect(first.stream)).toEqual(utf8("first"))
})
test("a response-level file error occurs before the caller obtains a stream", async () => {
  const h = offline(Response.json({ code: "not_found" }, { status: 404 }))
  expect(await h.fail((c) => c.streamFile(repo, { path }))).toMatchObject({
    operation: "readFile",
    status: 404,
    code: "not_found"
  })
})
test("a small user preview can be taken from a large stream with its own bound", async () => {
  const file = await stream(new Response(chunks(utf8("abcd"), utf8("efghi"))))
  expect(await Effect.runPromise(readAtMost(file.stream, 5))).toEqual({ bytes: utf8("abcde"), truncated: true })
})
test("readAtMost returns an owned copy of a sliced input buffer", async () => {
  const source = bytes(9, 1, 2, 3, 8)
  const result = await Effect.runPromise(readAtMost(Stream.make(source.subarray(1, 4)), 2))
  source.fill(0)
  expect(result.bytes).toEqual(bytes(1, 2))
})
test("empty stream chunks after an exact-cap body do not count as overflow", async () => {
  expect(await Effect.runPromise(readAtMost(Stream.make(bytes(), bytes(1), bytes()), 1))).toEqual({
    bytes: bytes(1),
    truncated: false
  })
})
test("a reusable read effect owns independent results across concurrent runs", async () => {
  const effect = readAtMost(Stream.make(bytes(1), bytes(2)), 2)
  const [a, b] = await Promise.all([Effect.runPromise(effect), Effect.runPromise(effect)])
  a.bytes.fill(0)
  expect(b.bytes).toEqual(bytes(1, 2))
})
test("a truncated read stops before evaluating an effectful stream tail", async () => {
  let pulls = 0
  const source = Stream.concat(
    Stream.make(bytes(1, 2)),
    Stream.fromEffect(Effect.sync(() => {
      pulls++
      return bytes(3)
    }))
  )
  expect((await Effect.runPromise(readAtMost(source, 1))).truncated).toBe(true)
  expect(pulls).toBe(0)
})

const packets = async (parts: Array<Uint8Array>, cap = 1024, stopAt = Infinity) => {
  const seen: Array<Uint8Array | null> = []
  const result = await Effect.runPromise(readPackets(Stream.fromIterable(parts), cap, (packet) => {
    seen.push(packet)
    return seen.length < stopAt
  }))
  return { ...result, seen }
}

test("zero-length data and flush packets remain distinguishable when adjacent", async () => {
  expect((await packets([utf8("000400000004")])).seen).toEqual([bytes(), null, bytes()])
})
test("consecutive flushes do not swallow the next complete payload", async () => {
  expect((await packets([utf8("000000000005z")])).seen).toEqual([null, null, utf8("z")])
})
test("packet payloads are binary and can contain header-looking bytes", async () => {
  expect((await packets([utf8("000a0000"), bytes(255, 0)])).seen).toEqual([bytes(48, 48, 48, 48, 255, 0)])
})
test("a nonzero byteOffset is honored for both header and payload", async () => {
  expect((await packets([utf8("xx0006okyy").subarray(2, 8)])).seen).toEqual([utf8("ok")])
})
test("after completing a split payload, partial header bytes remain for the next chunk", async () => {
  const result = await packets([utf8("0007a"), utf8("bc00"), bytes(), utf8("06de")])
  expect(result).toEqual({ seen: [utf8("abc"), utf8("de")], truncated: false, invalid: false })
})
test("a callback stopping on a flush leaves the rest of the current chunk undelivered", async () => {
  expect(await packets([utf8("00000005a")], 9, 1)).toEqual({ seen: [null], truncated: false, invalid: false })
})
test("a packet with its header inside the budget but its payload outside is never partially delivered", async () => {
  expect(await packets([utf8("0005x0007abc")], 11)).toEqual({ seen: [utf8("x")], truncated: true, invalid: false })
})
test("a stopped packet reader does not demand the next effectful chunk", async () => {
  let reads = 0
  const source = Stream.concat(
    Stream.make(utf8("0005z")),
    Stream.fromEffect(Effect.sync(() => {
      reads++
      return utf8("0000")
    }))
  )
  await Effect.runPromise(readPackets(source, 100, () => false))
  expect(reads).toBe(0)
})
test("replaying an effect with a trailing partial frame does not reuse old parser state", async () => {
  const seen: Array<Uint8Array | null> = []
  const program = readPackets(Stream.make(utf8("0005x0006y")), 20, (p) => {
    seen.push(p)
    return true
  })
  await Effect.runPromise(program)
  await Effect.runPromise(program)
  expect(seen).toEqual([utf8("x"), utf8("x")])
})
