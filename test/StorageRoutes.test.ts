import { Effect } from "effect"
import { expect, test } from "vitest"
import { offline, repo, tree } from "./offlineStorage.ts"

const listing = () => offline(Response.json(tree))
const created = () => offline(Response.json({ target_branch: "work" }))
const read = () => offline(new Response("ok"))

test("API paths retain a deployment prefix and encode nested repository names in one segment", async () => {
  const h = listing()
  await h.run((c) => c.listFiles("team/文 notes/demo"))
  expect(h.url().pathname).toBe("/v1/api/repos/team%2F%E6%96%87%20notes%2Fdemo/files")
})
test("Git paths keep repository directories distinct from the deployment prefix", async () => {
  const remote = await offline().run((c) => c.gitRemote("org/a b/文"))
  expect(remote.url).toBe("https://git.invalid/work/org/a%20b/%E6%96%87.git")
})
test("a literal plus in a repository is distinct from the ephemeral suffix", async () => {
  const h = offline()
  const plain = await h.run((c) => c.gitRemote("demo+ephemeral"))
  const temporary = await h.run((c) => c.gitRemote("demo", "ephemeral"))
  expect(plain.url).toBe("https://git.invalid/work/demo%2Bephemeral.git")
  expect(temporary.url).toBe("https://git.invalid/work/demo+ephemeral.git")
})
test("a literal percent-encoded directory name survives one URL decode", async () => {
  const h = listing()
  await h.run((c) => c.listFiles("samples/a%2Fb"))
  expect(decodeURIComponent(h.url().pathname.split("/").at(-2)!)).toBe("samples/a%2Fb")
})
test("an explicit shallow listing transmits false instead of relying on provider defaults", async () => {
  const h = listing()
  await h.run((c) => c.listFiles(repo, { recursive: false }))
  expect(h.query()).toEqual({ recursive: "false" })
})
test("listing the root with an explicit empty path keeps the path parameter", async () => {
  const h = listing()
  await h.run((c) => c.listFiles(repo, { path: "" }))
  expect(h.query()).toEqual({ path: "" })
})
test("the caller's zero limit is distinct from a missing page size", async () => {
  const h = listing()
  await h.run((c) => c.listFiles(repo, { limit: 0 }))
  expect(h.query()).toEqual({ limit: "0" })
})
test("an opaque pagination cursor with base64 punctuation stays one parameter", async () => {
  const h = listing()
  const cursor = "next+/=&part#2"
  await h.run((c) => c.listFiles(repo, { cursor }))
  expect([...h.url().searchParams]).toEqual([["cursor", cursor]])
})
test("listing preserves the distinction between an identically named directory and branch", async () => {
  const h = listing()
  const path = "release/next/"
  await h.run((c) => c.listFiles(repo, { ref: "release/next", path }))
  expect(h.query()).toEqual({ ref: "release/next", path })
})
test("buffered reads keep their byte limit local and omit unselected query options", async () => {
  const h = read()
  await h.run((c) => c.readFile(repo, { path: "README", maxBytes: 10 }))
  expect(h.query()).toEqual({ path: "README" })
})
test("a filename containing a query delimiter, plus and fragment round-trips as data", async () => {
  const h = read()
  const path = "résumé/C++ & C#?.md"
  await h.run((c) => c.readFile(repo, { path, maxBytes: 2 }))
  expect(h.url().hash).toBe("")
  expect(h.query()).toEqual({ path })
})
test("streaming uses the same file route and selection as buffered reads", async () => {
  const h = offline(new Response("a"), new Response("b"))
  const options = { path: "web/app.css", ref: "topic/one", namespace: "ephemeral" } as const
  await h.run((c) => c.streamFile(repo, options))
  await h.run((c) => c.readFile(repo, { ...options, maxBytes: 1 }))
  expect(h.url().href).toBe(h.url(1).href)
  expect(h.query()).toEqual({ path: options.path, ref: options.ref, ephemeral: "true" })
})
test("file paths keep separate NFC and NFD spellings on the wire", async () => {
  const h = offline(new Response("a"), new Response("b"))
  for (const path of ["é", "e\u0301"]) await h.run((c) => c.readFile(repo, { path, maxBytes: 1 }))
  expect(h.query().path).not.toBe(h.query(1).path)
})
test("file history can combine a path filter, revision and page token without losing slashes", async () => {
  const h = offline(Response.json({ commits: [], has_more: false }))
  const options = { path: "pkg/a+b", ref: "team/fix", cursor: "2/3=", limit: 7 }
  await h.run((c) => c.listCommits(repo, options))
  expect(h.query()).toEqual({ ...options, limit: "7" })
})
test("branch cursors pass through independently of the explicit default namespace", async () => {
  const h = offline(Response.json({ branches: [], has_more: false }))
  await h.run((c) => c.listBranches(repo, { namespace: "default", cursor: "a+/=", limit: 1 }))
  expect(h.query()).toEqual({ ephemeral: "false", cursor: "a+/=", limit: "1" })
})
test("tag paging emits only its supported options even when a shared options object contains extra fields", async () => {
  const h = offline(Response.json({ tags: [], has_more: false }))
  const options = { namespace: "ephemeral", ref: "next", cursor: "page 2", limit: 10 }
  await h.run((c) => c.listTags(repo, options))
  expect(h.query()).toEqual({ cursor: "page 2", limit: "10" })
})
test("promoting a temporary branch sets independent source and destination namespaces", async () => {
  const h = created()
  await h.run((c) =>
    c.createBranch(repo, { from: "review", branch: "main", fromNamespace: "ephemeral", namespace: "default" })
  )
  expect(await h.seen[0]!.json()).toEqual({
    base_ref: "review",
    target_branch: "main",
    base_is_ephemeral: true,
    target_is_ephemeral: false
  })
})
test("an explicitly selected target namespace does not fill in a missing source namespace", async () => {
  const h = created()
  await h.run((c) => c.createBranch(repo, { from: "main", branch: "work", namespace: "ephemeral" }))
  expect(await h.seen[0]!.json()).toEqual({ base_ref: "main", target_branch: "work", target_is_ephemeral: true })
})
test("explicit false force is omitted while a specified base namespace survives", async () => {
  const h = created()
  await h.run((c) => c.createBranch(repo, { from: "main", branch: "work", fromNamespace: "default", force: false }))
  expect(await h.seen[0]!.json()).toEqual({ base_ref: "main", target_branch: "work", base_is_ephemeral: false })
})
test("a commit-based branch request preserves an opaque source and Unicode target as JSON", async () => {
  const h = created()
  const from = "1a".repeat(32)
  await h.run((c) => c.createBranch(repo, { from, branch: "release/春", force: true }))
  expect(await h.seen[0]!.json()).toEqual({ base_ref: from, target_branch: "release/春", force: true })
  expect(h.url().pathname).toBe("/v1/api/repos/team%2Fproject/branches/create")
})
test("creating a standalone repository can override the default branch without sending an upstream", async () => {
  const h = offline(Response.json({ repo_name: repo }))
  await h.run((c) => c.createRepo({ name: repo, defaultBranch: "stable/v2" }))
  expect(await h.seen[0]!.json()).toEqual({ repo_name: repo, default_branch: "stable/v2" })
})
test("a mirror can inherit its default branch without synthesizing main", async () => {
  const h = offline(Response.json({ repo_name: repo }))
  await h.run((c) => c.createRepo({ name: repo, github: { owner: "Lib", name: "Docs" } }))
  expect(await h.seen[0]!.json()).toEqual({
    repo_name: repo,
    upstream: { provider: "github", access: "public", owner: "Lib", name: "Docs" }
  })
})
test("accepted upstream pulls need no response JSON and send no request body", async () => {
  const h = offline(new Response(null, { status: 202 }))
  expect(await h.run((c) => c.pullUpstream(repo))).toBeUndefined()
  expect(h.seen[0]!.method).toBe("POST")
  expect(await h.seen[0]!.text()).toBe("")
})
test("an accepted deletion ignores a non-JSON cleanup receipt", async () => {
  const h = offline(new Response("queued", { status: 202 }))
  expect(await h.run((c) => c.deleteRepo(repo))).toBeUndefined()
  expect(h.url().pathname).toBe("/v1/api/repos/team%2Fproject")
})
test("a constructed read remains lazy and can run twice with fresh responses", async () => {
  const h = offline(new Response("a"), new Response("b"))
  const pair = await h.run((c) => {
    const read = c.readFile(repo, { path: "a", maxBytes: 1 })
    expect(h.seen).toHaveLength(0)
    return Effect.all([read, read])
  })
  expect(pair.map((item) => item.bytes[0])).toEqual([97, 98])
  expect(h.seen).toHaveLength(2)
})
