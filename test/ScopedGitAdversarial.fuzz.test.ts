import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { HttpClient, HttpClientResponse } from "effect/http"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as Stream from "effect/Stream"
import * as NodeCrypto from "node:crypto"
import { describe, expect, it } from "vitest"
import * as CodeStorage from "../src/CodeStorage.ts"
import * as Bounded from "../src/internal/bounded.ts"
import * as ScopedGit from "../src/internal/scopedGit.ts"

/** Deterministic xorshift32 PRNG for reproducible adversarial fuzzing. */
const makeRng = (seed: number) => {
  let state = seed >>> 0 || 0x9e3779b9
  const nextU32 = (): number => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state >>> 0
  }
  const int = (min: number, max: number): number => min + (nextU32() % (max - min + 1))
  const pick = <A>(items: ReadonlyArray<A>): A => items[nextU32() % items.length]!
  return { nextU32, int, pick }
}

/** Independent reference specification mirroring `formal/CodeStorageFormal.lean`. */
const hasUnpairedSurrogate = (text: string): boolean => {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return true
      const next = text.charCodeAt(i + 1)
      if (next < 0xdc00 || next > 0xdfff) return true
      i++
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

const referenceValidBranch = (branch: string): boolean => {
  if (hasUnpairedSurrogate(branch)) return false
  if (branch.length === 0 || branch.length > 255 || branch === "@") return false
  for (let i = 0; i < branch.length; i++) {
    const c = branch.charCodeAt(i)
    if (
      c <= 0x20 ||
      c === 0x7f ||
      c === 0x7e || // ~
      c === 0x5e || // ^
      c === 0x3a || // :
      c === 0x3f || // ?
      c === 0x2a || // *
      c === 0x5b || // [
      c === 0x5c // \
    ) {
      return false
    }
  }
  if (branch.includes("..") || branch.includes("@{") || branch.includes("//")) return false
  if (branch.startsWith("-") || branch.startsWith("/") || branch.endsWith("/") || branch.endsWith(".")) {
    return false
  }
  for (const seg of branch.split("/")) {
    if (seg.length === 0 || seg.startsWith(".") || seg.endsWith(".lock")) return false
  }
  return true
}

const cases = Number(process.env.EFFECT_FUZZ_EXECUTIONS ?? (process.env.EFFECT_FUZZ ? "1500" : "250"))
const baseSeed = Number(process.env.EFFECT_FUZZ_SEED ?? "20261206")
const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

const testPem = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()

describe(`@smthrs/effect-code-storage adversarial fuzz invariants (${cases} cases per property)`, () => {
  it(`fuzzes scopedGit.validBranch against formal reference oracle over ${cases} adversarial branch & UTF-16 cases`, () => {
    const rng = makeRng(baseSeed)
    const tokens = [
      "main",
      "feat",
      "release",
      "v1.2",
      "/",
      "//",
      ".",
      "..",
      ".lock",
      "@",
      "@{",
      "-",
      "_",
      "~",
      "^",
      ":",
      "?",
      "*",
      "[",
      "\\",
      "\x00",
      "\x0a",
      "\x0d",
      "\x1f",
      " ",
      "\x7f",
      "\ud800", // lone high surrogate
      "\udbff", // lone high surrogate max
      "\udc00", // lone low surrogate
      "\udfff", // lone low surrogate max
      "\ud83d\ude80", // valid surrogate pair (rocket)
      "a".repeat(64)
    ]

    let acceptedCount = 0
    let rejectedCount = 0

    // Boundary & known attack corpus
    const fixedCorpus = [
      "",
      "@",
      "a".repeat(255),
      "a".repeat(256),
      "-flag",
      "/leading",
      "trailing/",
      "trailing.",
      "a//b",
      "a/..b",
      "a/.hidden",
      "a/ref.lock",
      "main@{0}",
      "foo\x00bar",
      "foo\nbar",
      "foo\rbar",
      "foo bar",
      "foo\x7fbar",
      "foo\\bar",
      "\ud800",
      "\udc00",
      `valid/\ud800/bad`,
      `valid/\udc00/bad`,
      `valid/\ud83d\ude80/ok`,
      "main",
      "feat/scope-v2"
    ]

    for (const candidate of fixedCorpus) {
      const actual = ScopedGit.validBranch(candidate)
      const expected = referenceValidBranch(candidate)
      expect(actual).toBe(expected)
      if (actual) acceptedCount++
      else rejectedCount++
    }

    for (let i = 0; i < cases; i++) {
      const mode = rng.int(0, 4)
      let candidate = ""
      if (mode === 0) {
        // Construct likely-valid multi-segment branch with occasional Unicode pair
        const segCount = rng.int(1, 5)
        const segAlphabet = ["main", "feat", "bugfix", "v2.1", "alpha-1", "x_y", "\ud83d\ude80"]
        candidate = Array.from({ length: segCount }, () => rng.pick(segAlphabet)).join("/")
      } else if (mode === 1) {
        // Construct adversarial mutation mixing tokens
        const len = rng.int(1, 6)
        candidate = Array.from({ length: len }, () => rng.pick(tokens)).join("")
      } else if (mode === 2) {
        // Surrogate stress: splice lone high/low surrogates into otherwise valid branch
        const base = "feat/branch-name"
        const pos = rng.int(0, base.length)
        const sur = String.fromCharCode(rng.int(0xd800, 0xdfff))
        candidate = base.slice(0, pos) + sur + base.slice(pos)
      } else if (mode === 3) {
        // Length boundary stress around 255
        candidate = "a".repeat(rng.int(250, 265))
      } else {
        // Control & git metacharacter sweep across full ASCII range
        const len = rng.int(1, 16)
        let s = ""
        for (let k = 0; k < len; k++) {
          s += String.fromCharCode(rng.int(0, 127))
        }
        candidate = s
      }

      const actual = ScopedGit.validBranch(candidate)
      const expected = referenceValidBranch(candidate)
      expect(actual).toBe(expected)

      if (actual) {
        acceptedCount++
        // Formal confinement properties checked dynamically on every accepted branch
        expect(candidate.length).toBeGreaterThan(0)
        expect(candidate.length).toBeLessThanOrEqual(255)
        expect(candidate).not.toBe("@")
        expect(hasUnpairedSurrogate(candidate)).toBe(false)
        expect(candidate).not.toContain("..")
        expect(candidate).not.toContain("@{")
        expect(candidate).not.toContain("//")
        expect(candidate.startsWith("-")).toBe(false)
        expect(candidate.startsWith("/")).toBe(false)
        expect(candidate.endsWith("/")).toBe(false)
        expect(candidate.endsWith(".")).toBe(false)
        for (const seg of candidate.split("/")) {
          expect(seg.length).toBeGreaterThan(0)
          expect(seg.startsWith(".")).toBe(false)
          expect(seg.endsWith(".lock")).toBe(false)
        }
        // Synthesizing refs/heads/<branch> must never inject NUL, CR, LF, or space
        const fullRef = `refs/heads/${candidate}`
        expect(/[\x00\x0a\x0d ]/.test(fullRef)).toBe(false)
      } else {
        rejectedCount++
      }
    }

    expect(acceptedCount).toBeGreaterThan(20)
    expect(rejectedCount).toBeGreaterThan(100)
  })

  it(`fuzzes CodeStorage repository name & path validation over ${cases} adversarial paths and surrogates`, async () => {
    const rng = makeRng(baseSeed + 17)
    let httpCalls = 0
    const fakeHttp = HttpClient.make((req) => {
      httpCalls++
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          req,
          new Response(JSON.stringify({ ref: "main", paths: [], entries: [], has_more: false }), {
            status: 200,
            headers: { "content-type": "application/json" }
          })
        )
      )
    })
    const layer = CodeStorage.CodeStorage.layer({
      org: "acme",
      key: Redacted.make(testPem),
      apiUrl: "https://api.code.storage",
      gitUrl: "https://git.code.storage"
    }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, fakeHttp)),
      Layer.provide(Logger.layer([]))
    )

    const badTokens = ["", ".", "..", "/", "//", "\ud800", "\udc00", "org", "repo", "a..b", "a.b"]
    const isValidRepoOracle = (repo: string): boolean =>
      !hasUnpairedSurrogate(repo) &&
      repo.split("/").every((seg) => seg !== "" && seg !== "." && seg !== "..")

    await Effect.runPromise(
      Effect.gen(function*() {
        const cs = yield* CodeStorage.CodeStorage
        let validSeen = 0
        let invalidSeen = 0

        for (let i = 0; i < cases; i++) {
          const segCount = rng.int(1, 4)
          const repo = Array.from({ length: segCount }, () => rng.pick(badTokens)).join("/")
          const expectValid = isValidRepoOracle(repo)
          const beforeCalls = httpCalls

          const exit = yield* Effect.exit(cs.gitRemote(repo, i % 2 === 0 ? "default" : "ephemeral"))
          if (expectValid) {
            validSeen++
            expect(Exit.isSuccess(exit)).toBe(true)
            if (Exit.isSuccess(exit)) {
              expect(exit.value.url.endsWith(i % 2 === 0 ? ".git" : "+ephemeral.git")).toBe(true)
            }
          } else {
            invalidSeen++
            expect(Exit.isFailure(exit)).toBe(true)
            // Must reject before any HTTP request is issued
            const apiRes = yield* Effect.result(cs.listFiles(repo))
            expect(Result.isFailure(apiRes)).toBe(true)
            if (Result.isFailure(apiRes)) {
              expect(apiRes.failure.code).toBe("invalid_argument")
            }
            expect(httpCalls).toBe(beforeCalls)
          }
        }

        expect(validSeen).toBeGreaterThan(10)
        expect(invalidSeen).toBeGreaterThan(50)
      }).pipe(Effect.provide(layer))
    )
  })

  it(`fuzzes bounded.readPackets and bounded.readAtMost chunk-split invariance over ${cases} arbitrary partitions`, async () => {
    const rng = makeRng(baseSeed + 31)
    const payloadPool = ["alpha\n", "want 0123456789abcdef0123456789abcdef01234567\n", "done\n", "x", ""]

    for (let i = 0; i < cases; i++) {
      const packetCount = rng.int(1, 6)
      const expectedPayloads: Array<string | null> = []
      let wire = ""
      for (let k = 0; k < packetCount; k++) {
        if (rng.int(0, 3) === 0) {
          wire += "0000"
          expectedPayloads.push(null)
        } else {
          const body = rng.pick(payloadPool)
          wire += ScopedGit.packet(body)
          expectedPayloads.push(body)
        }
      }
      const raw = encoder.encode(wire)

      // Partition raw bytes into random non-uniform chunks (including 0-byte and 1-byte chunks)
      const chunks: Array<Uint8Array> = []
      let pos = 0
      while (pos < raw.length) {
        const size = rng.int(0, Math.min(7, raw.length - pos))
        chunks.push(raw.subarray(pos, pos + size))
        pos += size
        if (size === 0 && chunks.length > raw.length + 8) {
          chunks.push(raw.subarray(pos))
          break
        }
      }

      const delivered: Array<string | null> = []
      const res = await Effect.runPromise(
        Bounded.readPackets(Stream.fromIterable(chunks), raw.length + 16, (p) => {
          delivered.push(p === null ? null : decoder.decode(p))
          return true
        })
      )

      expect(res.invalid).toBe(false)
      expect(res.truncated).toBe(false)
      expect(delivered).toEqual(expectedPayloads)

      // Also verify readAtMost under random byte cap matches exact slice
      const cap = rng.int(0, raw.length + 4)
      const bounded = await Effect.runPromise(Bounded.readAtMost(Stream.fromIterable(chunks), cap))
      expect(bounded.bytes.length).toBe(Math.min(raw.length, cap))
      expect(bounded.truncated).toBe(raw.length > cap)
      expect(bounded.bytes).toEqual(raw.subarray(0, Math.min(raw.length, cap)))
    }
  })

  it(`fuzzes scopedGit.negotiation with ${cases} mutated wire sequences: strips all haves, enforces tip-only wants, never throws`, () => {
    const rng = makeRng(baseSeed + 79)
    const tip = "0123456789abcdef0123456789abcdef01234567"
    const other = "fedcba9876543210fedcba9876543210fedcba98"
    const lines = [
      ScopedGit.packet(`want ${tip}\n`),
      ScopedGit.packet(`want ${tip} side-band-64k\n`),
      ScopedGit.packet(`want ${tip} side-band-64k ofs-delta\n`),
      ScopedGit.packet(`want ${other}\n`),
      ScopedGit.packet(`want ${tip} thin-pack\n`),
      ScopedGit.packet(`have ${other}\n`),
      ScopedGit.packet(`have ${tip}\n`),
      ScopedGit.packet(`shallow ${tip}\n`),
      ScopedGit.packet("done\n"),
      "0000",
      "0003",
      "zzzz",
      "0010short"
    ]

    let accepted = 0
    for (let i = 0; i < cases; i++) {
      let bytes: Uint8Array
      if (i % 5 === 0) {
        // Valid-shaped negotiation with random haves to guarantee high acceptance coverage
        const haveCount = rng.int(0, 4)
        let s = ScopedGit.packet(`want ${tip} side-band-64k\n`) + "0000"
        for (let h = 0; h < haveCount; h++) {
          s += ScopedGit.packet(`have ${other}\n`)
        }
        s += rng.int(0, 1) === 0 ? ScopedGit.packet("done\n") : "0000"
        bytes = encoder.encode(s)
      } else if (i % 5 === 1) {
        // Random raw bytes including invalid UTF-8
        const len = rng.int(0, 48)
        bytes = new Uint8Array(len)
        for (let b = 0; b < len; b++) bytes[b] = rng.int(0, 255)
      } else {
        // Random sequence of pkt-line fragments
        const count = rng.int(1, 6)
        bytes = encoder.encode(Array.from({ length: count }, () => rng.pick(lines)).join(""))
      }

      const out = ScopedGit.negotiation(bytes, tip)
      if (out !== undefined) {
        accepted++
        expect(out).not.toContain("have ")
        expect(out).not.toContain(`want ${other}`)
        expect(out).toContain(`want ${tip}`)
        expect(out).toContain("0000")
      }
    }

    expect(accepted).toBeGreaterThan(40)
  })
})
