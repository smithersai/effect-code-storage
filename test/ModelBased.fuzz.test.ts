import { Effect, Layer, Logger, Redacted, Result } from "effect"
import { HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Stream from "effect/Stream"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import * as CodeStorage from "../src/CodeStorage.ts"
import { GitProxy, GitRemote } from "../src/index.ts"
import * as Bounded from "../src/internal/bounded.ts"
import * as ScopedGit from "../src/internal/scopedGit.ts"
import { httpClient, keyPair } from "./fixtures.ts"

// Model-based fuzzing: each property below is one a proof states about a model (`formal/CodeStorageFormal/*.lean`,
// `verify/smt/proofs/*.smt2`), checked here against the production code on seeded adversarial inputs. The models and
// this file share no code: the reference parser is written out again from the pkt-line format.

const cases = Number(process.env.EFFECT_FUZZ_EXECUTIONS ?? (process.env.EFFECT_FUZZ ? "1500" : "250"))
const baseSeed = Number(process.env.EFFECT_FUZZ_SEED ?? "20261206")
const encoder = new TextEncoder()
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })

/** Deterministic xorshift32, so a failure replays from its seed. */
const makeRng = (seed: number) => {
  let state = seed >>> 0 || 0x9e3779b9
  const next = (): number => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state >>> 0
  }
  const int = (min: number, max: number): number => min + (next() % (max - min + 1))
  const pick = <A>(items: ReadonlyArray<A>): A => items[next() % items.length]!
  const chance = (oneIn: number): boolean => next() % oneIn === 0
  return { next, int, pick, chance }
}
type Rng = ReturnType<typeof makeRng>

const hex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")

/** What a pkt-line reader delivers from complete bytes: gitprotocol-common's format, read front to back. */
const referencePackets = (bytes: Uint8Array) => {
  const packets: Array<Uint8Array | null> = []
  let offset = 0
  for (;;) {
    if (bytes.length - offset < 4) return { packets, invalid: false }
    let length = 0
    for (let index = 0; index < 4; index++) {
      const digit = "0123456789abcdef".indexOf(String.fromCharCode(bytes[offset + index]!))
      if (digit < 0) return { packets, invalid: true }
      length = length * 16 + digit
    }
    if (length === 0) {
      packets.push(null)
      offset += 4
      continue
    }
    if (length < 4) return { packets, invalid: true }
    if (bytes.length - offset < length) return { packets, invalid: false }
    packets.push(bytes.subarray(offset + 4, offset + length))
    offset += length
  }
}

const packetStream = (rng: Rng, maxPackets: number): Uint8Array => {
  const parts: Array<Uint8Array> = []
  const count = rng.int(0, maxPackets)
  for (let i = 0; i < count; i++) {
    const kind = rng.int(0, 11)
    if (kind === 0) parts.push(encoder.encode("0000"))
    else if (kind === 1) {
      parts.push(encoder.encode(rng.pick(["0001", "0002", "0003", "0004", "000A", "00g0", "ffff", "0 04", "00-1"])))
    } else {
      const payload = Uint8Array.from({ length: rng.pick([0, 1, 2, 11, 12, 60, 300]) }, () => rng.int(0, 255))
      parts.push(encoder.encode((payload.length + 4).toString(16).padStart(4, "0")), payload)
    }
  }
  const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
  let offset = 0
  for (const part of parts) {
    bytes.set(part, offset)
    offset += part.length
  }
  if (rng.chance(8) && bytes.length > 0) bytes[rng.int(0, bytes.length - 1)] = rng.int(0, 255)
  return rng.chance(6) ? bytes.subarray(0, rng.int(0, bytes.length)) : bytes
}

const chunked = (rng: Rng, bytes: Uint8Array, sizes: ReadonlyArray<number>): Array<Uint8Array> => {
  const chunks: Array<Uint8Array> = []
  let offset = 0
  while (offset < bytes.length) {
    const size = rng.chance(9) ? 0 : rng.int(1, rng.pick(sizes))
    chunks.push(bytes.subarray(offset, offset + size))
    offset += size
  }
  return chunks
}

const shaOf = (rng: Rng, length: number): string =>
  Array.from({ length }, () => "0123456789abcdef"[rng.int(0, 15)]).join("")

let pem: string
beforeAll(async () => {
  ;({ pem } = await keyPair())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe("model-based fuzz: the properties the proofs state, on the production code", () => {
  it("readPackets delivers exactly the reference parser's packets of the capped prefix, for any chunking, cap and stop", async () => {
    const rng = makeRng(baseSeed + 101)
    let truncatedSeen = 0
    let invalidSeen = 0
    let stoppedSeen = 0
    let wholeSeen = 0
    for (let i = 0; i < cases; i++) {
      const bytes = packetStream(rng, 7)
      const cap = rng.chance(3) ? rng.int(0, bytes.length) : bytes.length + rng.int(0, 8)
      const stopAfter = rng.chance(4) ? rng.int(1, 4) : Number.POSITIVE_INFINITY
      const delivered: Array<string> = []
      const stopped = await Effect.runPromise(
        Bounded.readPackets(Stream.fromIterable(chunked(rng, bytes, [1, 2, 3, 5, 8, 64, 4096])), cap, (payload) => {
          delivered.push(payload === null ? "flush" : hex(payload))
          return delivered.length < stopAfter
        })
      )
      const reference = referencePackets(bytes.subarray(0, Math.min(cap, bytes.length)))
      const expected = reference.packets.map((payload) => (payload === null ? "flush" : hex(payload)))
      if (expected.length >= stopAfter) {
        // The reader said stop: nothing after its last packet is delivered, and no later header is judged.
        expect(delivered).toEqual(expected.slice(0, stopAfter))
        expect(stopped.invalid).toBe(false)
        stoppedSeen++
        continue
      }
      expect(delivered).toEqual(expected)
      expect(stopped.invalid).toBe(reference.invalid)
      if (!reference.invalid) expect(stopped.truncated).toBe(bytes.length > cap)
      if (stopped.truncated) truncatedSeen++
      else if (reference.invalid) invalidSeen++
      else wholeSeen++
    }
    // Every way a read ends was exercised, so no branch of the property passed by never being reached.
    expect(truncatedSeen).toBeGreaterThan(cases / 50)
    expect(invalidSeen).toBeGreaterThan(cases / 50)
    expect(stoppedSeen).toBeGreaterThan(cases / 50)
    expect(wholeSeen).toBeGreaterThan(cases / 50)
  })

  it("readPackets copies each byte at most 3 times, however the network cuts the stream (the SMT potential bound)", async () => {
    const rng = makeRng(baseSeed + 202)
    const runs = Math.max(24, Math.floor(cases / 10))
    let worst = 0
    for (let i = 0; i < runs; i++) {
      // Valid framing only, so the whole stream is read: the adversary is the chunking.
      const parts: Array<Uint8Array> = []
      const count = rng.int(1, 40)
      for (let p = 0; p < count; p++) {
        if (rng.chance(10)) parts.push(encoder.encode("0000"))
        else {
          const payload = new Uint8Array(rng.pick([0, 1, 3, 40, 200, 900])).fill(0x61)
          parts.push(encoder.encode((payload.length + 4).toString(16).padStart(4, "0")), payload)
        }
      }
      const bytes = new Uint8Array(parts.reduce((size, part) => size + part.length, 0))
      let offset = 0
      for (const part of parts) {
        bytes.set(part, offset)
        offset += part.length
      }
      // Single bytes split every header; 3 leaves each header one byte short; 5 straddles header and payload.
      const chunks = chunked(rng, bytes, rng.pick([[1], [3], [5], [1, 2, 3], [7, 64], [4096]]))
      let copied = 0
      const original = Uint8Array.prototype.set
      const set = vi.spyOn(Uint8Array.prototype, "set").mockImplementation(function(this: Uint8Array, source, at) {
        copied += source.length
        original.call(this, source, at)
      })
      let delivered = 0
      const stopped = await Effect.runPromise(
        Bounded.readPackets(Stream.fromIterable(chunks), bytes.length, () => {
          delivered++
          return true
        })
      )
      set.mockRestore()
      expect(stopped).toEqual({ truncated: false, invalid: false })
      expect(delivered).toBe(referencePackets(bytes).packets.length)
      expect(copied).toBeLessThanOrEqual(3 * bytes.length)
      worst = Math.max(worst, copied / bytes.length)
    }
    // The bound is exercised, not vacuous: some chunking forced re-joining.
    expect(worst).toBeGreaterThan(1)
  })

  it("readAtMost returns the first maxBytes bytes and truncated exactly when the stream is longer, for any chunking", async () => {
    const rng = makeRng(baseSeed + 303)
    let truncatedSeen = 0
    for (let i = 0; i < cases; i++) {
      const bytes = Uint8Array.from({ length: rng.pick([0, 1, 2, 17, 255, 256, 1000]) }, () => rng.int(0, 255))
      const cap = rng.chance(3) ? bytes.length : rng.int(0, bytes.length + 3)
      const once = await Effect.runPromise(
        Bounded.readAtMost(Stream.fromIterable(chunked(rng, bytes, [1, 2, 7, 64, 4096])), cap)
      )
      const again = await Effect.runPromise(
        Bounded.readAtMost(Stream.fromIterable(chunked(rng, bytes, [1, 3, 9])), cap)
      )
      expect(hex(once.bytes)).toBe(hex(bytes.subarray(0, cap)))
      expect(once.truncated).toBe(bytes.length > cap)
      expect(once.bytes.length).toBeLessThanOrEqual(cap)
      expect({ bytes: hex(again.bytes), truncated: again.truncated }).toEqual({
        bytes: hex(once.bytes),
        truncated: once.truncated
      })
      if (once.truncated) truncatedSeen++
    }
    expect(truncatedSeen).toBeGreaterThan(cases / 20)
  })

  it("negotiation's output is a fixed point with no have, tip-only wants and intact framing; havoc never throws", () => {
    const rng = makeRng(baseSeed + 404)
    let accepted = 0
    let strippedHaves = 0
    for (let i = 0; i < cases * 2; i++) {
      const tip = shaOf(rng, rng.pick([40, 40, 64]))
      const other = shaOf(rng, tip.length)
      const caps = () =>
        Array.from({ length: rng.int(0, 3) }, () => rng.pick([" side-band-64k", " ofs-delta"])).join("")
      const lines: Array<string> = []
      const wants = rng.int(1, 3)
      for (let w = 0; w < wants; w++) lines.push(ScopedGit.packet(`want ${tip}${w === 0 ? caps() : ""}\n`))
      lines.push("0000")
      const haves = rng.int(0, 5)
      for (let h = 0; h < haves; h++) lines.push(ScopedGit.packet(`have ${shaOf(rng, rng.pick([40, 64]))}\n`))
      lines.push(rng.chance(5) ? "0000" : ScopedGit.packet("done\n"))
      if (rng.chance(3)) {
        lines.splice(
          rng.int(0, lines.length),
          0,
          rng.pick([
            ScopedGit.packet(`want ${other}\n`),
            ScopedGit.packet(`want ${tip} thin-pack\n`),
            ScopedGit.packet(`shallow ${other}\n`),
            ScopedGit.packet("deepen 1\n"),
            ScopedGit.packet("filter blob:none\n"),
            ScopedGit.packet("done\n"),
            "0000",
            "0004",
            "0003"
          ])
        )
      }
      const whole = encoder.encode(lines.join(""))
      if (rng.chance(5) && whole.length > 0) whole[rng.int(0, whole.length - 1)] = rng.int(0, 255)
      const body = rng.chance(12) ? whole.subarray(0, rng.int(0, whole.length)) : whole
      const result = ScopedGit.negotiation(body, tip)
      if (result === undefined) continue
      accepted++
      const reference = referencePackets(encoder.encode(result))
      expect(reference.invalid).toBe(false)
      const texts = reference.packets.map((payload) => (payload === null ? null : decoder.decode(payload)))
      // Re-framing the parsed packets gives the output back: no byte of it sits outside a packet.
      expect(texts.map((text) => (text === null ? "0000" : ScopedGit.packet(text))).join("")).toBe(result)
      expect(texts.some((text) => text !== null && text.startsWith("have "))).toBe(false)
      const wantLines = texts.filter((text): text is string => text !== null && text.startsWith("want "))
      expect(wantLines.length).toBeGreaterThanOrEqual(1)
      for (const line of wantLines) expect(line.slice(5, 5 + tip.length)).toBe(tip)
      for (const text of texts) {
        expect(text === null || text === "done\n" || text.startsWith(`want ${tip}`)).toBe(true)
      }
      expect(ScopedGit.negotiation(encoder.encode(result), tip)).toBe(result)
      if (decoder.decode(body).includes("have ")) strippedHaves++
    }
    expect(accepted).toBeGreaterThan(cases / 4)
    expect(strippedHaves).toBeGreaterThan(cases / 10)
  })

  it("the scoped advertisement is five well-framed packets under 2 KiB with no injected line, for any valid branch", async () => {
    const rng = makeRng(baseSeed + 505)
    const words = ["main", "feat", "v1.2", "a", "a-b_c", "é", "\u3000", "\ud83d\ude00", "x+%#=", "HEAD", "r.c", "@x"]
    let checked = 0
    let longest = 0
    for (let i = 0; i < cases; i++) {
      // The first is the longest a branch can be in bytes: 255 units of 3 UTF-8 bytes each.
      let branch = i === 0 ? "\u3000".repeat(255) : rng.pick(words)
      const target = rng.pick([1, 4, 12, 60, 200, 255])
      while (i > 0 && branch.length < target) {
        const next = branch + (rng.chance(3) ? "/" : "") + rng.pick(words)
        if (next.length > 255) break
        branch = next
      }
      if (!ScopedGit.validBranch(branch)) continue
      const tip = shaOf(rng, rng.pick([40, 64]))
      const fetch: typeof globalThis.fetch = async () =>
        new Response(`${ScopedGit.packet(`${tip} refs/heads/${branch}\n`)}0000`, {
          status: 200,
          headers: { "content-type": "application/x-git-upload-pack-result" }
        })
      const request = new Request("http://forge.smithers.internal/o/n/info/refs?service=git-upload-pack")
      const response = await Effect.runPromise(
        GitProxy.uploadPack(
          HttpServerRequest.fromWeb(request),
          { url: "https://acme.code.storage/r.git", authorization: Redacted.make("Basic eDp5") },
          branch
        ).pipe(Effect.provide(Layer.merge(httpClient(fetch), Logger.layer([]))))
      )
      expect(response.status).toBe(200)
      const body = new Uint8Array(await HttpServerResponse.toWeb(response).arrayBuffer())
      // The bound `scoped_advertisement_fits_pkt_line` proves.
      expect(body.length).toBeLessThanOrEqual(2048)
      const reference = referencePackets(body)
      expect(reference.invalid).toBe(false)
      const texts = reference.packets.map((payload) => (payload === null ? null : decoder.decode(payload)))
      expect(texts).toEqual([
        "# service=git-upload-pack\n",
        null,
        `${tip} HEAD\0side-band-64k ofs-delta symref=HEAD:refs/heads/${branch}\n`,
        `${tip} refs/heads/${branch}\n`,
        null
      ])
      // Every byte belongs to one of the five packets: nothing trails the final flush.
      const framed = texts.map((text) => (text === null ? 4 : encoder.encode(text).length + 4))
      expect(framed.reduce((size, part) => size + part, 0)).toBe(body.length)
      // The properties `scoped_ref_line_no_injection` proves, on the ref line as sent.
      const line = texts[3]!
      expect(line.indexOf("\n")).toBe(line.length - 1)
      expect(line.indexOf(" ")).toBe(tip.length)
      expect(line.indexOf(" ", tip.length + 1)).toBe(-1)
      expect(line.includes("\0")).toBe(false)
      longest = Math.max(longest, body.length)
      checked++
    }
    expect(checked).toBeGreaterThan(cases / 2)
    // A 255-unit branch of 3-byte characters was framed, so the bound was approached, not just met by `main`.
    expect(longest).toBeGreaterThan(1600)
  })

  it("a credentialed answer is read only for statuses 1 to 299: every status from 200 to 599, and the opaque 0", async () => {
    let status = 204
    const fetch: typeof globalThis.fetch = async () =>
      status === 0
        ? Response.error()
        : new Response([204, 205, 304].includes(status) ? null : "{}", { status })
    const layer = CodeStorage.CodeStorage.layer({ org: "acme", key: Redacted.make(pem) }).pipe(
      Layer.provideMerge(httpClient(fetch))
    )
    const upstream = { url: "https://acme.code.storage/r.git", authorization: Redacted.make("Basic eDp5") }
    const outcomes = { redirect: 0, failure: 0, success: 0, notFound: 0, unavailable: 0, read: 0 }
    await Effect.runPromise(
      Effect.gen(function*() {
        const storage = yield* CodeStorage.CodeStorage
        for (const next of [0, ...Array.from({ length: 400 }, (_, index) => 200 + index)]) {
          status = next
          const sent = yield* Effect.result(storage.deleteRepo("org/repo"))
          const outcome = Result.isSuccess(sent) ? "success" : sent.failure.code === "redirect" ? "redirect" : "failure"
          const expected = next === 0 || (next >= 300 && next < 400) ? "redirect" : next >= 300 ? "failure" : "success"
          expect(`${next} ${outcome}`).toBe(`${next} ${expected}`)
          outcomes[outcome]++

          // The scripted 2xx bodies contain no branch list. All lookup failures keep
          // the same guest status while recording exactly one bounded outcome.
          const labels: string[] = []
          const reply = yield* GitProxy.uploadPack(
            HttpServerRequest.fromWeb(new Request("https://guest.test/r/info/refs?service=git-upload-pack")),
            upstream,
            "main",
            { onResponse: (observation) => labels.push(observation.outcome) }
          )
          expect(reply.status).toBe(502)
          const label = expected === "success" ?
            "invalid_response"
            : expected === "redirect" ?
            "redirect"
            : next < 500
            ? "4xx"
            : "5xx"
          expect(labels).toEqual([label])

          for (
            const read of [Effect.asVoid(GitRemote.head(upstream)), Effect.asVoid(GitRemote.ref(upstream, "main"))]
          ) {
            const answer = yield* Effect.result(read)
            const code = Result.isSuccess(answer) ? "ok" : answer.failure.code
            const gate = code === "not_found" ? "notFound" : code === "unavailable" ? "unavailable" : "read"
            const expectedGate = [401, 403, 404].includes(next)
              ? "notFound"
              : next === 0 || next >= 300
              ? "unavailable"
              : "read"
            expect(`${next} ${gate}`).toBe(`${next} ${expectedGate}`)
            outcomes[gate]++
          }
        }
      }).pipe(Effect.provide(layer), Effect.provide(Logger.layer([])))
    )
    expect(outcomes).toEqual({ redirect: 101, failure: 200, success: 100, notFound: 6, unavailable: 596, read: 200 })
  })

  it("a provider's code reaches an error only as an identifier of at most 64 characters, never as free text", async () => {
    const rng = makeRng(baseSeed + 606)
    let sent = ""
    const fetch: typeof globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: sent, detail: "secret detail", title: "secret title" }), { status: 400 })
    const layer = CodeStorage.CodeStorage.layer({ org: "acme", key: Redacted.make(pem) }).pipe(
      Layer.provideMerge(httpClient(fetch))
    )
    const hostile = [" ", "\n", "\"", "/", "\\", "\0", "A", "-", ".", "é", "<script>", "Bearer eyJ", "\u2028"]
    const safe = "abcdefghijklmnopqrstuvwxyz0123456789_"
    let passed = 0
    let refused = 0
    await Effect.runPromise(
      Effect.gen(function*() {
        const storage = yield* CodeStorage.CodeStorage
        // A space also occurs in the fixed message. Test it independently of the seed.
        sent = " "
        const blank = yield* Effect.flip(storage.deleteRepo("org/repo"))
        expect(blank.message).toBe("Code Storage deleteRepo failed: bad_request (400)")
        expect(blank.unknownCode).toBeUndefined()
        for (let i = 0; i < cases; i++) {
          const length = rng.pick([0, 1, 2, 8, 30, 63, 64, 65, 90])
          sent = Array.from(
            { length },
            (_, index) =>
              rng.chance(25)
                ? rng.pick(hostile)
                : index === 0 && !rng.chance(8)
                ? safe[rng.int(0, 25)]!
                : safe[rng.int(0, 36)]!
          )
            .join("")
          const failure = yield* Effect.flip(storage.deleteRepo("org/repo"))
          const identifier = /^[a-z][a-z0-9_]{0,63}$/.test(sent)
          const surfaced = failure.unknownCode === sent || failure.code === sent
          expect(surfaced).toBe(identifier)
          // Whatever was sent, what the error carries is an identifier, and none of the provider's free text.
          expect(failure.code).toMatch(/^[a-z][a-z0-9_]{0,63}$/)
          if (failure.unknownCode !== undefined) expect(failure.unknownCode).toMatch(/^[a-z][a-z0-9_]{0,63}$/)
          expect(failure.message).not.toContain("secret detail")
          expect(failure.message).not.toContain("secret title")
          if (!identifier) {
            expect(failure.unknownCode).toBeUndefined()
            expect(failure.message).toBe("Code Storage deleteRepo failed: bad_request (400)")
          }
          if (identifier) passed++
          else refused++
        }
      }).pipe(Effect.provide(layer))
    )
    expect(passed).toBeGreaterThan(cases / 20)
    expect(refused).toBeGreaterThan(cases / 20)
  })
})

describe("decoded HTTP response invariants", () => {
  it("a coded response fits exactly when its decoded stream fits, regardless of wire length", async () => {
    const rng = makeRng(baseSeed ^ 0x1201)
    let body = new Uint8Array(0)
    const fetch: typeof globalThis.fetch = async () =>
      new Response(body, {
        headers: { "content-encoding": rng.pick(["gzip", "br", "deflate"]), "content-length": String(rng.int(0, 512)) }
      })
    const layer = CodeStorage.CodeStorage.layer({ org: "acme", key: Redacted.make(pem) }).pipe(
      Layer.provide(httpClient(fetch))
    )
    await Effect.runPromise(
      Effect.gen(function*() {
        const client = yield* CodeStorage.CodeStorage
        for (let index = 0; index < cases; index++) {
          const size = rng.int(0, 256)
          body = new Uint8Array(size).fill(rng.int(0, 255))
          const maxBytes = Math.max(0, size + rng.int(-2, 2))
          const result = yield* Effect.result(client.readFile("r", { path: "f", maxBytes }))
          if (Result.isSuccess(result)) {
            expect(size).toBeLessThanOrEqual(maxBytes)
            expect(result.success.bytes).toEqual(body)
          } else {
            expect(size).toBeGreaterThan(maxBytes)
            expect(result.failure.code).toBe("too_large")
            expect(result.failure.size).toBeUndefined()
          }
        }
      }).pipe(Effect.provide(layer))
    )
  })

  it("a continuation needs a nonempty token and preserves its exact text", async () => {
    const rng = makeRng(baseSeed ^ 0x1202)
    let more = true
    let token: string | undefined
    const fetch: typeof globalThis.fetch = async () => Response.json({ tags: [], has_more: more, next_cursor: token })
    const layer = CodeStorage.CodeStorage.layer({ org: "acme", key: Redacted.make(pem) }).pipe(
      Layer.provide(httpClient(fetch))
    )
    await Effect.runPromise(
      Effect.gen(function*() {
        const client = yield* CodeStorage.CodeStorage
        for (let index = 0; index < cases; index++) {
          more = rng.chance(2)
          token = rng.pick([undefined, "", " ", "�", "📚" + rng.next(), "=%" + rng.next()])
          const result = yield* Effect.result(client.listTags("r"))
          if (Result.isSuccess(result)) {
            expect(!more || Boolean(token)).toBe(true)
            expect(result.success.nextCursor).toBe(more ? token : undefined)
          } else {
            expect(more && !token).toBe(true)
            expect(result.failure.code).toBe("invalid_response")
          }
        }
      }).pipe(Effect.provide(layer))
    )
  })

  it("retry hints round-trip on the wire and invalid numeric forms leave the delay unset", async () => {
    const rng = makeRng(baseSeed ^ 0x1203)
    let hint = ""
    const fetch: typeof globalThis.fetch = async () =>
      new Response(null, { status: 429, headers: { "retry-after": hint } })
    const layer = CodeStorage.CodeStorage.layer({ org: "acme", key: Redacted.make(pem) }).pipe(
      Layer.provide(httpClient(fetch))
    )
    await Effect.runPromise(
      Effect.gen(function*() {
        const client = yield* CodeStorage.CodeStorage
        for (let index = 0; index < cases; index++) {
          const seconds = rng.next()
          const at = Date.UTC(rng.int(1970, 2099), rng.int(0, 11), rng.int(1, 28), rng.int(0, 23))
          const date = new Date(at).toUTCString()
          hint = rng.pick([date, String(seconds), "-" + seconds, seconds + ".5", seconds + "e2"])
          const before = Date.now()
          const error = yield* Effect.flip(client.listFiles("r"))
          if (hint === date) {
            expect(error.retryAfterMillis).toBeGreaterThanOrEqual(Math.max(0, at - Date.now()))
            expect(error.retryAfterMillis).toBeLessThanOrEqual(Math.max(0, at - before))
          } else {
            expect(error.retryAfterMillis).toBe(hint === String(seconds) ? seconds * 1000 : undefined)
          }
        }
      }).pipe(Effect.provide(layer))
    )
  })
})
