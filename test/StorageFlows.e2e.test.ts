import { Effect } from "effect"
import { expect, test } from "vitest"
import { GitProxy, GitRemote } from "../src/index.ts"
import { httpClient } from "./fixtures.ts"
import { branch, collect, commit, entry, offline, repo, tree, utf8 } from "./offlineStorage.ts"

test("follow a continuation, then read the selected path at the listing's resolved revision", async () => {
  const cursor = "page+/2="
  const path = "src/文 + notes.md"
  const tip = "a".repeat(40)
  const h = offline(Response.json({ ...tree, has_more: true, next_cursor: cursor }), (request) => {
    if (new URL(request.url).searchParams.get("cursor") !== cursor) return new Response(null, { status: 400 })
    return Response.json({ ...tree, ref: tip, paths: [path], entries: [{ ...entry, path }] })
  }, (request) => {
    const params = new URL(request.url).searchParams
    return params.get("path") === path && params.get("ref") === tip
      ? new Response("hello")
      : new Response(null, { status: 404 })
  })
  const file = await h.run((c) =>
    Effect.gen(function*() {
      const first = yield* c.listFiles(repo)
      const second = yield* c.listFiles(repo, { cursor: first.nextCursor })
      return yield* c.readFile(repo, { ref: second.ref, path: second.paths[0]!, maxBytes: 5 })
    })
  )
  expect(file.bytes).toEqual(utf8("hello"))
  expect(h.seen).toHaveLength(3)
})

test("fall back from an oversized buffered read to streaming the same revision", async () => {
  const content = "line one\nline two\n"
  const h = offline(
    new Response(content, { headers: { "content-length": String(utf8(content).length) } }),
    new Response(content, { headers: { "x-blob-sha": "abc" } })
  )
  const selection = { ref: "release/2", path: "notes.md" }
  const file = await h.run((c) =>
    Effect.gen(function*() {
      const failure = yield* Effect.flip(c.readFile(repo, { ...selection, maxBytes: 3 }))
      expect(failure.code).toBe("too_large")
      return yield* c.streamFile(repo, selection)
    })
  )
  expect(h.url().href).toBe(h.url(1).href)
  expect(file.blobSha).toBe("abc")
  expect(await collect(file.stream)).toEqual(utf8(content))
})

test("create a review branch at a listed commit and use its canonical name for history", async () => {
  const h = offline(Response.json({ commits: [commit], has_more: false }), async (request) => {
    const body = await request.json() as { base_ref: string; target_is_ephemeral: boolean }
    if (body.base_ref !== commit.sha || !body.target_is_ephemeral) return new Response(null, { status: 400 })
    return Response.json({ target_branch: branch.name, commit_sha: commit.sha })
  }, (request) => {
    const params = new URL(request.url).searchParams
    if (params.get("ref") !== branch.name || params.get("ephemeral") !== "true") {
      return new Response(null, { status: 404 })
    }
    return Response.json({ commits: [commit], has_more: false })
  })
  const history = await h.run((c) =>
    Effect.gen(function*() {
      const base = yield* c.listCommits(repo, { limit: 1 })
      const review = yield* c.createBranch(repo, {
        from: base.commits[0]!.sha,
        branch: "review",
        namespace: "ephemeral"
      })
      return yield* c.listCommits(repo, { ref: review.branch, namespace: "ephemeral" })
    })
  )
  expect(history.commits[0]?.sha).toBe(commit.sha)
})

test("discover the default branch and resolve its tip through both smart HTTP routes", async () => {
  const tip = "a".repeat(40)
  const pkt = (text: string) => (4 + utf8(text).length).toString(16).padStart(4, "0") + text
  const routes: Array<string> = []
  const layer = httpClient(async (input, init) => {
    const request = new Request(input, init)
    const route = GitProxy.classify(request.method, request.url)
    routes.push(route ?? "unknown")
    if (route === "info-refs") {
      return new Response(
        pkt("# service=git-upload-pack\n") + "0000" + pkt(`${tip} HEAD\0symref=HEAD:refs/heads/春\n`),
        { headers: { "content-type": "application/x-git-upload-pack-advertisement" } }
      )
    }
    if (route === "upload-pack" && (await request.text()).includes("ref-prefix refs/heads/春\n")) {
      return new Response(pkt(`${tip} refs/heads/春\n`) + "0000", {
        headers: { "content-type": "application/x-git-upload-pack-result" }
      })
    }
    return new Response(null, { status: 404 })
  })
  const url = "https://git.invalid/work/repo.git"
  const result = await Effect.runPromise(
    Effect.gen(function*() {
      const head = yield* GitRemote.head(url)
      return yield* GitRemote.ref({ url }, head.branch!)
    }).pipe(Effect.provide(layer))
  )
  expect(result).toBe(tip)
  expect(routes).toEqual(["info-refs", "upload-pack"])
})
