import { Effect, Layer, Redacted } from "effect"
import { beforeAll, describe, expect, test } from "vitest"
import { CodeStorage } from "../src/index.ts"
import { BASE, brokenBody, codeStorage, httpClient, keyPair, longBody, ORG, telemetry } from "./fixtures.ts"

const REPO = "github/o/r"
const SHA = "a".repeat(40)
const patch = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new café\n"

// The answer `GET /api/repos/{repo}/diff` documents: a branch against a base, with one file Code Storage filtered out.
const answer = {
  sha: SHA,
  base_sha: "b".repeat(40),
  merge_base_sha: "c".repeat(40),
  stats: { files: 3, additions: 1, deletions: 1, changes: 2 },
  files: [
    { path: "README.md", state: "M", raw: patch, bytes: 9, is_eof: true, additions: 1, deletions: 1 },
    { path: "b.ts", old_path: "a.ts", state: "R", raw: "", bytes: 4, is_eof: true, additions: 0, deletions: 0 }
  ],
  filtered_files: [{ path: "logo.png", old_path: "", state: "A", bytes: 9_000_000, is_eof: false }]
}

let pem: string
let publicKey: CryptoKey
beforeAll(async () => {
  ;({ pem, publicKey } = await keyPair())
})

const harness = (response: Response) => {
  const service = codeStorage(publicKey)
  service.faults.push(response)
  const recorded = telemetry()
  const layer = CodeStorage.CodeStorage.layer({ org: ORG, key: Redacted.make(pem) }).pipe(
    Layer.provide(httpClient(service.fetch))
  )
  const call = (options: CodeStorage.ReadDiffOptions) =>
    CodeStorage.CodeStorage.use((client) => client.readDiff(REPO, options)).pipe(Effect.provide(layer))
  return {
    ...service,
    ...recorded,
    run: (options: CodeStorage.ReadDiffOptions) => Effect.runPromise(recorded.provide(call(options))),
    fail: (options: CodeStorage.ReadDiffOptions) => Effect.runPromise(recorded.provide(Effect.flip(call(options))))
  }
}

describe("readDiff", () => {
  test("reads a branch against a base, keeping the files that came without a patch", async () => {
    const h = harness(Response.json(answer))
    const diff = await h.run({ ref: "conversation", base: "main" })
    const size = new TextEncoder().encode(JSON.stringify(answer)).length
    expect(diff).toEqual({
      sha: SHA,
      baseSha: "b".repeat(40),
      mergeBaseSha: "c".repeat(40),
      stats: { files: 3, additions: 1, deletions: 1 },
      files: [
        { path: "README.md", oldPath: undefined, state: "M", size: 9, patch, additions: 1, deletions: 1 },
        { path: "b.ts", oldPath: "a.ts", state: "R", size: 4, patch: "", additions: 0, deletions: 0 }
      ],
      omitted: [{ path: "logo.png", oldPath: undefined, state: "A", size: 9_000_000 }],
      bytesRead: size
    })
    const [request] = h.seen
    expect(request!.method).toBe("GET")
    expect(request!.url.href).toBe(`${BASE}/api/repos/github%2Fo%2Fr/diff?ref=conversation&base_ref=main`)
    expect(request!.claims).toMatchObject({ iss: ORG, repo: REPO, scopes: ["git:read"] })
    expect(h.count(CodeStorage.requests, { operation: "readDiff", outcome: "ok" })).toBe(1)
    expect(h.count(CodeStorage.bytesRead, { operation: "readDiff" })).toBe(size)
    // The operation's span names only the repository, never a ref, a path or a patch.
    expect(h.spans.find((span) => span.name === "CodeStorage.readDiff")!.attributes).toEqual(
      new Map([["code_storage.repo", REPO]])
    )
  })

  test("sends each namespace, one path parameter per path, and the git-apply flag, all encoded", async () => {
    const h = harness(Response.json(answer))
    await h.run({
      ref: "x&base_ref=evil",
      namespace: "ephemeral",
      base: "main",
      baseNamespace: "default",
      paths: ["src/a b.ts", "docs?x=1#y"],
      gitApply: true
    })
    expect([...h.seen[0]!.url.searchParams]).toEqual([
      ["ref", "x&base_ref=evil"],
      ["ref_is_ephemeral", "true"],
      ["base_ref", "main"],
      ["base_is_ephemeral", "false"],
      ["git_apply_compatible", "true"],
      ["path", "src/a b.ts"],
      ["path", "docs?x=1#y"]
    ])
  })

  test.each([{}, { base_sha: "", merge_base_sha: "" }])(
    "a commit against its parent has no base, whether Code Storage leaves it out or sends %j",
    async (base) => {
      const h = harness(Response.json({ sha: SHA, stats: answer.stats, files: [], filtered_files: [], ...base }))
      const diff = await h.run({ ref: SHA, paths: [] })
      expect(diff).toMatchObject({ sha: SHA, baseSha: undefined, mergeBaseSha: undefined, files: [], omitted: [] })
      expect(h.seen[0]!.url.search).toBe(`?ref=${SHA}`)
    }
  )

  test("an answer exactly at maxBytes is read; one byte over fails too_large, never a partial diff", async () => {
    const size = new TextEncoder().encode(JSON.stringify(answer)).length
    expect((await harness(Response.json(answer)).run({ ref: "f", maxBytes: size })).files).toHaveLength(2)
    const error = await harness(Response.json(answer)).fail({ ref: "f", maxBytes: size - 1 })
    expect(error).toMatchObject({ operation: "readDiff", code: "too_large", status: 200 })
    expect(CodeStorage.isTransient(error)).toBe(false)
  })

  test("without maxBytes the cap is 8 MiB", async () => {
    const h = harness(new Response(longBody(9 * 1024 * 1024)))
    expect(await h.fail({ ref: "f" })).toMatchObject({ code: "too_large" })
    expect(h.count(CodeStorage.bytesRead, { operation: "readDiff" })).toBeLessThan(9 * 1024 * 1024)
  })

  test.each([-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])(
    "maxBytes %d fails before any request",
    async (maxBytes) => {
      const h = harness(Response.json(answer))
      expect(await h.fail({ ref: "f", maxBytes })).toMatchObject({ operation: "readDiff", code: "invalid_argument" })
      expect(h.seen).toEqual([])
    }
  )

  test.each<CodeStorage.ReadDiffOptions>([
    { ref: "" },
    { ref: "", base: "main" },
    { ref: "f", base: "" },
    { ref: "f", baseNamespace: "ephemeral" }
  ])("%j names no diff, so it fails before any request instead of reading another one", async (options) => {
    const h = harness(Response.json(answer))
    expect(await h.fail(options)).toMatchObject({ operation: "readDiff", code: "invalid_argument" })
    expect(h.seen).toEqual([])
  })

  test.each([
    { base_sha: undefined },
    { base_sha: "" },
    { merge_base_sha: undefined },
    { merge_base_sha: "" }
  ])("with a base, an answer with %o is invalid_response", async (missing) => {
    const h = harness(Response.json({ ...answer, ...missing }))
    expect(await h.fail({ ref: "f", base: "main" })).toMatchObject({
      operation: "readDiff",
      code: "invalid_response",
      status: 200
    })
  })

  test("an answer without filtered_files is invalid_response, not a diff that hides them", async () => {
    const { filtered_files: _, ...partial } = answer
    expect(await harness(Response.json(partial)).fail({ ref: "f" })).toMatchObject({ code: "invalid_response" })
  })

  test("a missing ref is ref_not_found; a body that breaks off is transport", async () => {
    const missing = Response.json({ code: "ref_not_found", detail: "secret text" }, { status: 404 })
    const error = await harness(missing).fail({ ref: "gone", base: "main" })
    expect(error).toMatchObject({ operation: "readDiff", code: "ref_not_found", status: 404 })
    expect(error.message).toBe("Code Storage readDiff failed: ref_not_found (404)")
    expect(await harness(new Response(brokenBody("{"))).fail({ ref: "f" })).toMatchObject({ code: "transport" })
  })
})
