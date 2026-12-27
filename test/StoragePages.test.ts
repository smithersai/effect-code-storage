import { expect, test } from "vitest"
import { branch, chunks, commit, entry, offline, repo, tag, tree, utf8 } from "./offlineStorage.ts"

const json = (value: unknown) => offline(Response.json(value))
const files = (extra: object) => json({ ...tree, ...extra }).run((c) => c.listFiles(repo))
const history = (...commits: ReadonlyArray<unknown>) =>
  json({ commits, has_more: false }).run((c) => c.listCommits(repo))
const invalid = { code: "invalid_response", status: 200 }

test("the resolved tree ref may differ from the requested branch", async () => {
  const page = await json({ ...tree, ref: "d".repeat(40) }).run((c) => c.listFiles(repo, { ref: "release" }))
  expect(page.ref).toBe("d".repeat(40))
})
test("directory-only listings retain tree entries without inventing blob paths", async () => {
  const folder = { path: "bin", type: "tree", mode: "040000" }
  const page = await files({ entries: [folder] })
  expect(page.entries).toEqual([folder])
  expect(page.paths).toEqual([])
})
test("symlinks, executable blobs and submodules keep their distinct Git modes", async () => {
  const entries = [entry, { path: "current", type: "symlink", mode: "120000" }, {
    path: "deps",
    type: "submodule",
    mode: "160000"
  }]
  expect((await files({ entries })).entries).toEqual(entries)
})
test("entry decoding permits future provider types without exposing extra metadata", async () => {
  const opaque = { ...entry, type: "artifact" }
  expect((await files({ entries: [{ ...opaque, provider_id: 3 }] })).entries).toEqual([opaque])
})
test("blob path order is independent of the order of detailed entries", async () => {
  const entries = [entry, { ...entry, path: "a" }]
  expect((await files({ paths: ["a", entry.path], entries })).paths).toEqual(["a", entry.path])
})
test("an empty page can carry a usable continuation", async () => {
  const page = await files({ has_more: true, next_cursor: "opaque==" })
  expect(page.paths).toEqual([])
  expect(page.nextCursor).toBe("opaque==")
})
test("a terminal page ignores a stale continuation supplied by the server", async () => {
  expect((await files({ next_cursor: "stale" })).nextCursor).toBeUndefined()
})
test("opaque cursors are never trimmed by the page decoder", async () => {
  expect((await files({ has_more: true, next_cursor: "  next  " })).nextCursor).toBe("  next  ")
})
test("file page byte counts include JSON whitespace and unmodeled multibyte fields", async () => {
  const raw = JSON.stringify({ ...tree, extra: "文🌿" }, null, 2) + "\n"
  const page = await offline(new Response(raw)).run((c) => c.listFiles(repo))
  expect(page.bytesRead).toBe(utf8(raw).length)
})
test("a UTF-8 BOM is counted on the wire but stripped for JSON parsing", async () => {
  const raw = "\ufeff" + JSON.stringify(tree)
  const page = await offline(new Response(raw)).run((c) => c.listFiles(repo))
  expect(page.ref).toBe("main")
  expect(page.bytesRead).toBe(utf8(raw).length)
})
test("decoding joins a multi-byte path split across response chunks", async () => {
  const raw = utf8(JSON.stringify({ ...tree, paths: ["🌿.txt"] }))
  const cut = raw.indexOf(0xf0) + 2
  const h = offline(new Response(chunks(raw.slice(0, cut), raw.slice(cut))))
  expect((await h.run((c) => c.listFiles(repo))).paths).toEqual(["🌿.txt"])
})
test("one malformed entry fails the entire listing even after a valid first row", async () => {
  const h = json({ ...tree, entries: [entry, { ...entry, mode: 100755 }] })
  expect(await h.fail((c) => c.listFiles(repo))).toMatchObject({ ...invalid, operation: "listFiles" })
})
test("a malformed path cannot be hidden behind an otherwise valid entry list", async () => {
  expect(await json({ ...tree, paths: [null] }).fail((c) => c.listFiles(repo))).toMatchObject(invalid)
})
test("stringified pagination flags do not coerce to booleans", async () => {
  expect(await json({ ...tree, has_more: "false" }).fail((c) => c.listFiles(repo))).toMatchObject(invalid)
})
test("a terminal page must still satisfy the optional cursor field type", async () => {
  expect(await json({ ...tree, next_cursor: null }).fail((c) => c.listFiles(repo))).toMatchObject(invalid)
})
test("an empty JSON document on a body-bearing success preserves the actual status", async () => {
  const h = offline(new Response("", { status: 202 }))
  expect(await h.fail((c) => c.listFiles(repo))).toMatchObject({
    operation: "listFiles",
    code: "invalid_response",
    status: 202
  })
})
test("multi-parent merges preserve first-parent traversal order", async () => {
  const page = await history({ ...commit, parent_shas: ["c", "a", "b"] })
  expect(page.commits[0]?.parentShas).toEqual(["c", "a", "b"])
})
test("commit subjects, blank lines, trailers and final newlines are returned verbatim", async () => {
  const message = "Fix café\n\nBody\n\nReviewed-by: A\n"
  expect((await history({ ...commit, message })).commits[0]?.message).toBe(message)
})
test("timestamps keep original offsets and fractional precision without Date conversion", async () => {
  const date = "2026-04-01T01:02:03.123456+05:30"
  expect((await history({ ...commit, date })).commits[0]?.date).toBe(date)
})
test("commit author fields keep a non-ASCII display name separate from a plus-address", async () => {
  const page = await history({ ...commit, author_name: "林 文", author_email: "a+docs@example.invalid" })
  expect(page.commits[0]).toMatchObject({ authorName: "林 文", authorEmail: "a+docs@example.invalid" })
})
test("the server's topological order wins over author timestamp order", async () => {
  const page = await history({ ...commit, sha: "child", date: "2001-01-01T00:00:00Z" }, commit)
  expect(page.commits.map((c) => c.sha)).toEqual(["child", "abc"])
})
test("a non-string parent fails commit history before it can be traversed", async () => {
  const h = json({ commits: [{ ...commit, parent_shas: ["abc", null] }], has_more: false })
  expect(await h.fail((c) => c.listCommits(repo))).toMatchObject({ ...invalid, operation: "listCommits" })
})
test("commit history refuses a missing continuation instead of silently stopping", async () => {
  const h = json({ commits: [commit], has_more: true })
  expect(await h.fail((c) => c.listCommits(repo))).toMatchObject({ ...invalid, operation: "listCommits" })
})
test("distinct branch names pointing at the same commit are not deduplicated", async () => {
  const h = json({ branches: [branch, { ...branch, name: "stable" }], has_more: false })
  const page = await h.run((c) => c.listBranches(repo))
  expect(page.branches.map((b) => [b.name, b.sha])).toEqual([[branch.name, branch.head_sha], [
    "stable",
    branch.head_sha
  ]])
})
test("a tag-shaped row cannot substitute for a branch with a head and creation date", async () => {
  const h = json({ branches: [tag], has_more: false })
  expect(await h.fail((c) => c.listBranches(repo))).toMatchObject({ ...invalid, operation: "listBranches" })
})
test("tag names are not interpreted or sorted by semantic version", async () => {
  const names = ["v2", "v10", "archive/2025"]
  const page = await json({ tags: names.map((name) => ({ ...tag, name })), has_more: false }).run((c) =>
    c.listTags(repo)
  )
  expect(page.tags.map((t) => t.name)).toEqual(names)
})
test("an annotated tag's extra fields do not replace its commit id", async () => {
  const page = await json({ tags: [{ ...tag, tag_sha: "different", message: "release" }], has_more: false }).run((c) =>
    c.listTags(repo)
  )
  expect(page.tags).toEqual([tag])
})
test("a missing tag commit fails instead of falling back to the tag name", async () => {
  const h = json({ tags: [{ name: "v1" }], has_more: false })
  expect(await h.fail((c) => c.listTags(repo))).toMatchObject({ ...invalid, operation: "listTags" })
})
test("creation returns the provider's canonical repository name on a non-201 success", async () => {
  const h = offline(Response.json({ repo_name: "Team/Project" }, { status: 202 }))
  expect(await h.run((c) => c.createRepo({ name: repo }))).toEqual({ name: "Team/Project", created: false })
})
test("a branch creation response uses the returned name and commit, not the request's base", async () => {
  const h = json({ target_branch: "Work", commit_sha: "def" })
  expect(await h.run((c) => c.createBranch(repo, { branch: "work", from: "main" }))).toEqual({
    branch: "Work",
    sha: "def"
  })
})
test("a null branch commit is not equivalent to omitting the optional field", async () => {
  const h = json({ target_branch: "work", commit_sha: null })
  expect(await h.fail((c) => c.createBranch(repo, { branch: "work", from: "main" }))).toMatchObject({
    ...invalid,
    operation: "createBranch"
  })
})
