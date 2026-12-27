import { Fuzz } from "@smthrs/fuzz"
import { Arbitrary, Effect, Schema, Stream } from "effect"
import { test } from "vitest"
import { readAtMost, readPackets } from "../src/internal/bounded.ts"
import { packet } from "../src/internal/scopedGit.ts"
import { offline, repo, tree, utf8 } from "./offlineStorage.ts"

const settings = {
  seed: Number(process.env.EFFECT_FUZZ_SEED ?? "20261227"),
  executions: Number(process.env.EFFECT_FUZZ_EXECUTIONS ?? "80")
}
const length = Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))
const corpus = Arbitrary.schema(Schema.Struct({ size: length, small: length, extra: length }))
const fragment = Schema.Literals(["C++", "文", "é", "e\u0301", "🌿", "a & b", "x%2Fy", "a#b", "docs/notes"])
const names = Arbitrary.schema(Schema.Struct({ first: fragment, second: fragment, n: length }))

test("a smaller preview equals the corresponding prefix of a larger read under independent chunking", async () => {
  const report = await Effect.runPromise(Fuzz.run(corpus, ({ size, small, extra }) =>
    Effect.gen(function*() {
      const body = Uint8Array.from({ length: size }, (_, i) => i)
      const short = yield* readAtMost(Stream.make(body), small)
      const long = yield* readAtMost(Stream.make(body.slice(0, extra), body.slice(extra)), small + extra)
      return short.bytes.length === Math.min(long.bytes.length, small) && short.bytes.every((v, i) =>
        long.bytes[i] === v
      ) && (!long.truncated || short.truncated)
    }), settings))
  const failure = Fuzz.formatReport(report)
  if (failure !== undefined) throw new Error(failure)
})

test("UTF-8 packet framing recovers generated names on either side of a flush", async () => {
  const report = await Effect.runPromise(Fuzz.run(names, ({ first, second, n }) =>
    Effect.gen(function*() {
      const body = utf8(packet(first) + "0000" + packet(second))
      const cut = n % (body.length + 1)
      const seen: Array<string | null> = []
      const status = yield* readPackets(Stream.make(body.slice(0, cut), body.slice(cut)), body.length, (p) => {
        seen.push(p === null ? null : new TextDecoder().decode(p))
        return true
      })
      return !status.invalid && !status.truncated && seen.length === 3 && seen[0] === first && seen[1] === null &&
        seen[2] === second
    }), settings))
  const failure = Fuzz.formatReport(report)
  if (failure !== undefined) throw new Error(failure)
})

test("page query values and opaque continuations round-trip independently through the client", async () => {
  const report = await Effect.runPromise(Fuzz.run(names, ({ first, second, n }) =>
    Effect.promise(async () => {
      const cursor = `${second}+${n}==`
      const path = `${first}/${second}`
      const h = offline(Response.json({ ...tree, has_more: true, next_cursor: cursor }))
      const result = await h.run((c) => c.listFiles(repo, { ref: first, path, limit: n, cursor }))
      const sent = h.query()
      return sent.path === path && sent.ref === first && sent.limit === String(n) && sent.cursor === cursor &&
        result.nextCursor === cursor
    }), settings))
  const failure = Fuzz.formatReport(report)
  if (failure !== undefined) throw new Error(failure)
})

test("identity-file admission agrees with both declared and actual byte counts", async () => {
  const report = await Effect.runPromise(Fuzz.run(corpus, ({ size, small, extra }) =>
    Effect.promise(async () => {
      const h = offline(new Response("x".repeat(size), { headers: { "content-length": String(extra) } }))
      const select = { path: "data", maxBytes: small }
      if (size <= small && extra <= small) return (await h.run((c) => c.readFile(repo, select))).bytes.length === size
      const error = await h.fail((c) => c.readFile(repo, select))
      return error.code === "too_large" && error.size === (extra > small ? extra : undefined)
    }), settings))
  const failure = Fuzz.formatReport(report)
  if (failure !== undefined) throw new Error(failure)
})
