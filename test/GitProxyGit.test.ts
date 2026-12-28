import { Effect } from "effect"
import { FetchHttpClient, HttpServerRequest, HttpServerResponse } from "effect/http"
import { execFile, spawn } from "node:child_process"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { expect, test } from "vitest"
import { GitProxy, GitRemote } from "../src/index.ts"

const execute = promisify(execFile)

test("native clone and gzip fetch agree with changing HEAD and v2 refs across a scoped proxy", async () => {
  const root = await mkdtemp(join(tmpdir(), "git-proxy-"))
  const repository = join(root, "remote")
  const guest = join(root, "guest")
  const git = async (cwd: string, ...args: Array<string>) =>
    (await execute(
      "git",
      [
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.com",
        "-c",
        "gc.auto=0",
        "-c",
        "maintenance.auto=false",
        ...args
      ],
      { cwd }
    )).stdout.trim()
  const requests: Array<{ encoding: string | undefined; status: number }> = []
  const failures: Array<unknown> = []
  const server = createServer(async (req, res) => {
    try {
      const chunks: Array<Buffer> = []
      for await (const chunk of req) chunks.push(Buffer.from(chunk))
      const body = Buffer.concat(chunks)
      if (req.url!.startsWith("/upstream")) {
        const discovery = req.method === "GET"
        const pack = await new Promise<Buffer>((resolve, reject) => {
          const child = spawn("git", [
            "upload-pack",
            "--stateless-rpc",
            ...(discovery ? ["--advertise-refs"] : []),
            repository
          ], { env: { ...process.env, GIT_PROTOCOL: String(req.headers["git-protocol"] ?? "") } })
          const output: Array<Buffer> = []
          let errors = ""
          child.stdout.on("data", (chunk: Buffer) => output.push(chunk))
          child.stderr.on("data", (chunk: Buffer) => {
            errors += String(chunk)
          })
          child.on("error", reject)
          child.on("close", (code) => code === 0 ? resolve(Buffer.concat(output)) : reject(new Error(errors)))
          // Advertisement reads no stdin and may already have exited. Even a zero-byte write can hit EPIPE.
          child.stdin.on("error", reject)
          if (discovery) child.stdin.end()
          else child.stdin.end(body)
        })
        res.writeHead(200, {
          "content-type": `application/x-git-upload-pack-${discovery ? "advertisement" : "result"}`
        })
        res.end(discovery ? Buffer.concat([Buffer.from("001e# service=git-upload-pack\n0000"), pack]) : pack)
        return
      }
      const request = new Request(`${origin}${req.url}`, {
        method: req.method!,
        headers: req.headers as Record<string, string>,
        ...(req.method === "POST" ? { body } : {})
      })
      const { response, context } = await Effect.runPromise(
        Effect.all({
          response: GitProxy.uploadPack(HttpServerRequest.fromWeb(request), { url: `${origin}/upstream` }, "main"),
          context: Effect.context<never>()
        }).pipe(Effect.provide(FetchHttpClient.layer))
      )
      const web = HttpServerResponse.toWeb(response, { context })
      if (req.method === "POST") {
        requests.push({ encoding: req.headers["content-encoding"], status: web.status })
      }
      res.writeHead(web.status, Object.fromEntries(web.headers))
      res.end(Buffer.from(await web.arrayBuffer()))
    } catch (error) {
      failures.push(error)
      res.writeHead(500)
      res.end()
    }
  })
  let origin = ""
  try {
    await mkdir(repository)
    await git(repository, "init", "-q", "-b", "main")
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const upstream = { url: `${origin}/upstream/` }
    const resolveTips = () =>
      Effect.runPromise(
        Effect.all({
          advertised: GitRemote.head(upstream),
          listed: GitRemote.ref(upstream, "main"),
          projected: GitRemote.head(`${origin}/proxy`)
        }).pipe(Effect.provide(FetchHttpClient.layer))
      )
    const missing = (branch: string) =>
      Effect.runPromise(Effect.flip(GitRemote.ref(upstream, branch)).pipe(Effect.provide(FetchHttpClient.layer)))
    const empty = await Effect.runPromise(
      Effect.flip(GitRemote.head(upstream)).pipe(Effect.provide(FetchHttpClient.layer))
    )
    expect(empty).toMatchObject({ code: "empty", status: 200 })
    expect(await missing("main")).toMatchObject({ code: "ref_not_found", status: 200 })
    for (let index = 0; index < 100; index++) {
      await git(repository, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-q", "-m", `commit ${index}`)
    }
    // The real v2 server returns main for these shorter prefixes. Only an exact match may resolve.
    for (const branch of ["m", "ma", "mai", "main-old", "main/next", "雪"]) {
      expect(await missing(branch)).toMatchObject({ code: "ref_not_found", status: 200 })
    }
    const before = await resolveTips()
    await git(root, "clone", "-q", `${origin}/proxy`, guest)
    const original = await git(guest, "rev-parse", "HEAD")
    const head = { sha: original, branch: "main" }
    expect(before).toEqual({ advertised: head, listed: original, projected: head })
    expect(await git(guest, "rev-list", "--count", "HEAD")).toBe("100")
    await git(repository, "-c", "commit.gpgsign=false", "commit", "--allow-empty", "-q", "-m", "new upstream commit")
    const tip = await git(repository, "rev-parse", "HEAD")
    expect(tip).not.toBe(original)
    const updated = { sha: tip, branch: "main" }
    expect(await resolveTips()).toEqual({ advertised: updated, listed: tip, projected: updated })
    await git(guest, "fetch", "origin")
    expect(await git(guest, "rev-parse", "origin/main")).toBe(tip)
    expect(await git(guest, "rev-list", "--count", "origin/main")).toBe("101")
    expect(requests.some((request) => request.encoding === "gzip")).toBe(true)
    expect(requests.every((request) => request.status === 200)).toBe(true)
    expect(failures).toEqual([])
  } finally {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
