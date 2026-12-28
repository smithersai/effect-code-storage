import { Effect } from "effect"
import { expect, test } from "vitest"
import { GitProxy, GitRemote } from "../src/index.ts"
import { httpClient } from "./fixtures.ts"

const url = "https://git.invalid/work/team/repo.git///"
const sha = "a".repeat(40)
const other = "b".repeat(40)
const pkt = (line: string) => (new TextEncoder().encode(line).length + 4).toString(16).padStart(4, "0") + line
const answer = (body: string, type: string) =>
  httpClient(async () =>
    new Response(body, { headers: { "content-type": `application/x-git-upload-pack-${type}; charset=utf-8` } })
  )
const head = (line: string) =>
  Effect.runPromise(
    GitRemote.head(url).pipe(
      Effect.provide(answer(pkt("# service=git-upload-pack\n") + "0000" + pkt(line), "advertisement"))
    )
  )
const ref = (branch: string, ...lines: Array<string>) =>
  Effect.runPromise(
    GitRemote.ref({ url }, branch).pipe(Effect.provide(answer(lines.map(pkt).join("") + "0000", "result")))
  )

test("HEAD accepts a bare object and ref without capabilities or a trailing LF", async () => {
  expect(await head(`${sha} HEAD`)).toEqual({ sha, branch: undefined })
})
test("a leading symref capability needs no preceding feature flag", async () => {
  expect((await head(`${sha} HEAD\0symref=HEAD:refs/heads/main agent=git\n`)).branch).toBe("main")
})
test("a HEAD pointing at a tag is not reported as a local branch", async () => {
  expect((await head(`${sha} HEAD\0symref=HEAD:refs/tags/v1\n`)).branch).toBeUndefined()
})
test("an unrelated symref does not mask the advertised HEAD mapping", async () => {
  const result = await head(`${sha} HEAD\0symref=OTHER:refs/heads/old symref=HEAD:refs/heads/new\n`)
  expect(result.branch).toBe("new")
})
test("a capability whose value merely contains symref text leaves HEAD detached", async () => {
  expect((await head(`${sha} HEAD\0agent=symref=HEAD:refs/heads/demo\n`)).branch).toBeUndefined()
})
test("a protocol-v2 response can resolve an exact 64-digit object id", async () => {
  const id = "be".repeat(32)
  expect(await ref("main", `${id} refs/heads/main\n`)).toBe(id)
})
test("a tag named like the requested branch is skipped", async () => {
  expect(await ref("release", `${other} refs/tags/release\n`, `${sha} refs/heads/release\n`)).toBe(sha)
})
test("ref selection compares case exactly", async () => {
  expect(await ref("Main", `${other} refs/heads/main\n`, `${sha} refs/heads/Main\n`)).toBe(sha)
})
test("composed and decomposed branch names remain distinct in ls-refs", async () => {
  expect(await ref("é", `${other} refs/heads/e\u0301\n`, `${sha} refs/heads/é\n`)).toBe(sha)
})
test("a peeled attribute is not substituted for the listed object", async () => {
  expect(await ref("main", `${sha} refs/heads/main peeled:${other}\n`)).toBe(sha)
})
test("an exact match in a packet with no final line feed is accepted", async () => {
  expect(await ref("main", `${sha} refs/heads/main`)).toBe(sha)
})
test("a flush ends ref lookup before later packet sections", async () => {
  const layer = answer("0000" + pkt(`${sha} refs/heads/main\n`), "result")
  const error = await Effect.runPromise(GitRemote.ref({ url }, "main").pipe(Effect.flip, Effect.provide(layer)))
  expect(error.code).toBe("ref_not_found")
})
test("a service parameter following independent discovery options is recognized", () => {
  expect(GitProxy.classify("GET", "repo/info/refs?trace=1&service=git-upload-pack")).toBe("info-refs")
})
test("percent escapes in a service value are decoded by query parsing", () => {
  expect(GitProxy.classify("GET", "/r/info/refs?service=git%2Dupload%2Dpack")).toBe("info-refs")
})
test("a trailing directory slash is not the git-upload-pack resource", () => {
  expect(GitProxy.classify("POST", "/r/git-upload-pack/")).toBeUndefined()
})
test("a URL fragment is not a query on a pack request", () => {
  expect(GitProxy.classify("POST", "https://git.invalid/r/git-upload-pack#section")).toBe("upload-pack")
})
