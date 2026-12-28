/**
 * Lean <-> TypeScript differential fuzzer.
 *
 * Generates seeded adversarial inputs, runs the production TypeScript on each, asks the
 * machine-checked Lean models (`formal/Oracle.lean`, built by `lake build oracle`) the same
 * question, and fails on the first disagreement. Seven targets:
 *
 *   B  `scopedGit.validBranch`                       vs `CodeStorageFormal.validBranch`
 *   R  `validRepo`, through `CodeStorage.gitRemote`  vs `CodeStorageFormal.validRepo`
 *   P  `bounded.readPackets` under random chunking   vs `CodeStorageFormal.parsePackets`
 *   N  `scopedGit.negotiation`                       vs `CodeStorageFormal.negotiation`
 *   A  `bounded.readAtMost`                          vs `CodeStorageFormal.readAtMost`
 *   S  status gates of `send` and `GitRemote.head`   vs `sendOutcome` and `remoteGate`
 *   C  `problemCode`, through an error's code        vs `CodeStorageFormal.problemCodeOk`
 *
 * `R` also checks the hypothesis the namespace-separation proofs assume: every character of a
 * remote path is one `encodeURIComponent` can emit, or `/`.
 *
 * Usage:
 *   cd formal && lake build oracle && cd ..
 *   node tools/lean-differential.ts [--cases 2000] [--seed 20261206] [--oracle formal/.lake/build/bin/oracle]
 */

import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { HttpClient, HttpClientResponse } from "effect/http"
import * as Layer from "effect/Layer"
import * as Logger from "effect/Logger"
import * as Redacted from "effect/Redacted"
import * as Result from "effect/Result"
import * as Stream from "effect/Stream"
import { spawnSync } from "node:child_process"
import * as NodeCrypto from "node:crypto"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as CodeStorage from "../src/CodeStorage.ts"
import * as GitRemote from "../src/GitRemote.ts"
import * as Bounded from "../src/internal/bounded.ts"
import * as ScopedGit from "../src/internal/scopedGit.ts"

const argument = (name: string, fallback: string): string => {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1]! : fallback
}

const cases = Number(argument("cases", "2000"))
const seed = Number(argument("seed", "20261206"))
const oracle = argument("oracle", "formal/.lake/build/bin/oracle")

/** Deterministic xorshift32, so a failure replays from its seed. */
const makeRng = (start: number) => {
  let state = start >>> 0 || 0x9e3779b9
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

const encoder = new TextEncoder()
const hex2 = (bytes: Uint8Array | ReadonlyArray<number>): string =>
  bytes.length === 0 ? "-" : Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
const hexUnits = (text: string): string =>
  text.length === 0
    ? "-"
    : Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, "0")).join("")

/** Cuts `bytes` into chunks at random places, empty chunks included. */
const chunked = (rng: Rng, bytes: Uint8Array): Array<Uint8Array> => {
  const chunks: Array<Uint8Array> = []
  let offset = 0
  while (offset < bytes.length) {
    const size = rng.chance(8) ? 0 : rng.int(1, rng.pick([1, 2, 3, 5, 8, 64, 4096]))
    chunks.push(bytes.subarray(offset, offset + size))
    offset += size
  }
  if (rng.chance(4)) chunks.push(new Uint8Array(0))
  return chunks
}

interface Vector {
  readonly target: string
  readonly query: string
  readonly actual: string
  readonly detail: string
}

// B: branch names -----------------------------------------------------------------------------

const branchTokens: ReadonlyArray<string> = [
  "main",
  "feat",
  "release",
  "v1.2",
  "a",
  "b",
  "/",
  "//",
  ".",
  "..",
  ".lock",
  "x.lock",
  "@",
  "@{",
  "{",
  "-",
  "_",
  "~",
  "^",
  ":",
  "?",
  "*",
  "[",
  "]",
  "\\",
  "\x00",
  "\x09",
  "\x0a",
  "\x0d",
  "\x1f",
  " ",
  "\x7f",
  "\x80",
  "é",
  "\u3000",
  "\ud800",
  "\udbff",
  "\udc00",
  "\udfff",
  "\ud83d\ude00",
  "\ufeff",
  "+",
  "%",
  "#",
  "lock",
  ".l",
  "HEAD"
]

const randomUnits = (rng: Rng, tokens: ReadonlyArray<string>, maxTokens: number): string => {
  let text = ""
  const count = rng.int(0, maxTokens)
  for (let i = 0; i < count; i++) {
    text += rng.chance(12) ? String.fromCharCode(rng.int(0, 0xffff)) : rng.pick(tokens)
  }
  return text
}

const branchVector = (rng: Rng): Vector => {
  // One in sixteen sits at the length cap, where `branch.length <= 255` decides.
  const branch = rng.chance(16) ? "a".repeat(rng.int(253, 257)) : randomUnits(rng, branchTokens, rng.pick([1, 2, 4, 9]))
  return {
    target: "B",
    query: `B ${hexUnits(branch)}`,
    actual: ScopedGit.validBranch(branch) ? "1" : "0",
    detail: JSON.stringify(branch)
  }
}

// R: repository names -------------------------------------------------------------------------

const repoTokens: ReadonlyArray<string> = [
  "org",
  "repo",
  "a",
  "/",
  "//",
  ".",
  "..",
  "...",
  ".git",
  "+",
  "+ephemeral",
  "%",
  "%2F",
  " ",
  "?",
  "#",
  "\\",
  "\x00",
  "é",
  "\ud800",
  "\udc00",
  "\ud83d\ude00",
  "~",
  "!",
  "*",
  "'",
  "(",
  ")",
  "&",
  "=",
  ":",
  "@"
]

const uriOut = /^[0-9A-Za-z\-_.!~*'()%/]*$/

// S, C: one scripted answer per request --------------------------------------------------------

let scripted: () => Response = () => new Response(null, { status: 204 })
const http = HttpClient.make((request) => Effect.sync(() => HttpClientResponse.fromWeb(request, scripted())))
const pem = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString()
const gitBase = "https://git.example.test"
const layer = CodeStorage.CodeStorage.layer({
  org: "acme",
  key: Redacted.make(pem),
  apiUrl: "https://api.example.test",
  gitUrl: gitBase
}).pipe(
  Layer.provideMerge(Layer.succeed(HttpClient.HttpClient, http)),
  Layer.provide(Logger.layer([]))
)

const answerWith = (status: number, body: string | null = null): Response =>
  status === 0 ? Response.error() : new Response([204, 205, 304].includes(status) ? null : body, { status })

const codeAlphabet = "abcxyz019_ -.A\n\"/\\"

// N: negotiation bodies -----------------------------------------------------------------------

const shaOf = (rng: Rng, length: number): string =>
  Array.from({ length }, () => "0123456789abcdef"[rng.int(0, 15)]).join("")

const negotiationBody = (rng: Rng, tip: string, other: string): Uint8Array => {
  const caps = () => Array.from({ length: rng.int(0, 3) }, () => rng.pick([" side-band-64k", " ofs-delta"])).join("")
  const lines: Array<string> = []
  const wants = rng.int(0, 3)
  for (let i = 0; i < wants; i++) {
    const sha = rng.chance(10) ? other : tip
    lines.push(ScopedGit.packet(`want ${sha}${i === 0 || rng.chance(8) ? caps() : ""}\n`))
  }
  if (!rng.chance(12)) lines.push("0000")
  const haves = rng.int(0, 4)
  for (let i = 0; i < haves; i++) lines.push(ScopedGit.packet(`have ${shaOf(rng, rng.pick([40, 40, 64, 39]))}\n`))
  if (!rng.chance(6)) lines.push(rng.chance(5) ? "0000" : ScopedGit.packet("done\n"))
  if (rng.chance(4)) {
    const extra = [
      ScopedGit.packet("shallow " + other + "\n"),
      ScopedGit.packet("deepen 1\n"),
      ScopedGit.packet("filter blob:none\n"),
      ScopedGit.packet(`want ${tip} thin-pack\n`),
      ScopedGit.packet(`want ${tip}\n`),
      ScopedGit.packet("done\n"),
      ScopedGit.packet("done"),
      ScopedGit.packet(`have ${other}\n`),
      "0000",
      "0004",
      "0001",
      "0005\n",
      "00",
      ScopedGit.packet(`WANT ${tip}\n`),
      ScopedGit.packet(`want ${tip.toUpperCase()}\n`),
      ScopedGit.packet(`want ${tip} \n`),
      ScopedGit.packet(`want ${tip}  ofs-delta\n`),
      ScopedGit.packet(`have ${other} \n`),
      ScopedGit.packet("é\n")
    ]
    lines.splice(rng.int(0, lines.length), 0, rng.pick(extra))
  }
  const bytes = encoder.encode(lines.join(""))
  if (rng.chance(6) && bytes.length > 0) {
    // One raw byte flipped: a bad header digit, an uppercase hex digit, or a byte that is not UTF-8.
    bytes[rng.int(0, bytes.length - 1)] = rng.pick([0x41, 0x46, 0x67, 0x20, 0x00, 0xff, 0x80, 0x30, 0x0a])
  }
  return rng.chance(10) ? bytes.subarray(0, rng.int(0, bytes.length)) : bytes
}

// P: pkt-line streams -------------------------------------------------------------------------

const packetStream = (rng: Rng): Uint8Array => {
  const parts: Array<Uint8Array> = []
  const count = rng.int(0, 6)
  for (let i = 0; i < count; i++) {
    const kind = rng.int(0, 9)
    if (kind === 0) parts.push(encoder.encode("0000"))
    else if (kind === 1) {
      parts.push(encoder.encode(rng.pick(["0001", "0002", "0003", "0004", "000A", "00g0", "ffff", "0 04"])))
    } else {
      const payload = Uint8Array.from({ length: rng.pick([0, 1, 2, 11, 12, 60, 300]) }, () => rng.int(0, 255))
      const header = encoder.encode((payload.length + 4).toString(16).padStart(4, "0"))
      parts.push(header, payload)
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

const program = Effect.gen(function*() {
  const storage = yield* CodeStorage.CodeStorage
  const rng = makeRng(seed)
  const vectors: Array<Vector> = []
  const hypothesisFailures: Array<string> = []

  for (let i = 0; i < cases; i++) vectors.push(branchVector(rng))

  for (let i = 0; i < cases; i++) {
    const repo = randomUnits(rng, repoTokens, rng.pick([1, 2, 3, 6]))
    const namespace = i % 2 === 0 ? "default" : "ephemeral"
    const exit = yield* Effect.exit(storage.gitRemote(repo, namespace))
    if (Exit.isSuccess(exit)) {
      const path = exit.value.url.slice(gitBase.length + 1)
      const suffix = namespace === "default" ? ".git" : "+ephemeral.git"
      const encoded = path.slice(0, path.length - suffix.length)
      if (!path.endsWith(suffix) || !uriOut.test(encoded) || encoded.includes("+")) {
        hypothesisFailures.push(`remote path outside the encodeURIComponent alphabet: ${JSON.stringify(path)}`)
      }
    }
    vectors.push({
      target: "R",
      query: `R ${hexUnits(repo)}`,
      actual: Exit.isSuccess(exit) ? "1" : "0",
      detail: JSON.stringify(repo)
    })
  }

  // A zero-length payload is a packet, but cannot serve as a negotiation command.
  // Compare both layers on identical bytes and retain an accepted control without the prefix.
  const fixedTip = "a".repeat(40)
  const want = `want ${fixedTip}\n`
  const validBody = encoder.encode(ScopedGit.packet(want) + "0000" + ScopedGit.packet("done\n"))
  const prefixed = Uint8Array.from([...encoder.encode("0004"), ...validBody])
  const readStream = Effect.fnUntraced(function*(bytes: Uint8Array, chunks: Array<Uint8Array>) {
    const packets: Array<string> = []
    const stopped = yield* Bounded.readPackets(
      Stream.fromIterable(chunks),
      bytes.length + 16,
      (payload) => {
        packets.push(payload === null ? "f" : hex2(payload))
        return true
      }
    )
    vectors.push({
      target: "P",
      query: `P ${hex2(bytes)}`,
      actual: stopped.truncated
        ? "truncated under a cap above the stream's length"
        : `${stopped.invalid ? "1" : "0"} ${packets.length === 0 ? "-" : packets.join(",")}`,
      detail: hex2(bytes)
    })
    return { stopped, packets }
  })
  for (let i = 0; i < cases; i++) {
    const bytes = packetStream(rng)
    yield* readStream(bytes, chunked(rng, bytes))
  }
  const framed = yield* readStream(prefixed, [prefixed.slice(0, 3), prefixed.slice(3)])
  const expected = [hex2([]), hex2(encoder.encode(want)), "f", hex2(encoder.encode("done\n"))]
  if (framed.stopped.invalid || framed.packets.join(",") !== expected.join(",")) {
    hypothesisFailures.push("empty data, want, flush and done must all be delivered in order")
  }

  // End the stream at each byte of the final frame, including inside a UTF-8 scalar.
  const payload = encoder.encode("café\n")
  const stream = encoder.encode("0000" + ScopedGit.packet("café\n"))
  for (let end = 4; end <= stream.length; end++) {
    const bytes = stream.slice(0, end)
    const { stopped, packets } = yield* readStream(bytes, Array.from(bytes, (byte) => Uint8Array.of(byte)))
    const delivered = end === stream.length ? `f,${hex2(payload)}` : "f"
    if (stopped.invalid || packets.join(",") !== delivered) {
      hypothesisFailures.push(`unexpected packet delivery at byte ${end}`)
    }
  }

  const negotiate = (tip: string, body: Uint8Array) => {
    const result = ScopedGit.negotiation(body, tip)
    vectors.push({
      target: "N",
      query: `N ${hex2(encoder.encode(tip))} ${hex2(body)}`,
      actual: result === undefined ? "none" : hex2(encoder.encode(result)),
      detail: hex2(body)
    })
    return result
  }
  for (let i = 0; i < cases; i++) {
    const tip = shaOf(rng, rng.pick([40, 40, 40, 64]))
    negotiate(tip, negotiationBody(rng, tip, shaOf(rng, tip.length)))
  }
  const control = negotiate(fixedTip, validBody)
  const withEmptyCommand = negotiate(fixedTip, prefixed)
  if (control === undefined || withEmptyCommand !== undefined) {
    hypothesisFailures.push("the empty command must be what makes the negotiation invalid")
  }

  for (let i = 0; i < cases; i++) {
    const chunks = Array.from(
      { length: rng.int(0, 6) },
      () => Uint8Array.from({ length: rng.pick([0, 1, 2, 3, 7, 40]) }, () => rng.int(0, 255))
    )
    const total = chunks.reduce((size, chunk) => size + chunk.length, 0)
    const cap = rng.chance(3) ? total : rng.int(0, total + 3)
    const read = yield* Bounded.readAtMost(Stream.fromIterable(chunks), cap)
    vectors.push({
      target: "A",
      query: `A ${cap.toString(16).padStart(8, "0")}${chunks.map((chunk) => ` ${hex2(chunk)}`).join("")}`,
      actual: `${read.truncated ? "1" : "0"} ${hex2(read.bytes)}`,
      detail: `cap ${cap}, chunks ${chunks.map((chunk) => chunk.length).join("+")}`
    })
  }

  const upstream = { url: "https://git.example.test/r.git", authorization: Redacted.make("Basic eDp5") }
  for (const status of [0, ...Array.from({ length: 400 }, (_, i) => 200 + i)]) {
    scripted = () => answerWith(status, "{}")
    const sent = yield* Effect.result(storage.deleteRepo("org/repo"))
    const outcome = Result.isSuccess(sent) ? "success" : sent.failure.code === "redirect" ? "redirect" : "failure"
    const head = yield* Effect.result(GitRemote.head(upstream))
    const code = Result.isSuccess(head) ? "ok" : head.failure.code
    const gate = code === "not_found" ? "notFound" : code === "unavailable" ? "unavailable" : "read"
    vectors.push({
      target: "S",
      query: `S ${status.toString(16).padStart(4, "0")}`,
      actual: `${outcome} ${gate}`,
      detail: `status ${status}`
    })
  }

  for (let i = 0; i < cases; i++) {
    const length = rng.pick([0, 1, 2, 5, 12, 63, 64, 65, 80])
    const first = rng.chance(6) ? rng.pick(["0", "_", "A", " "]) : rng.pick(["a", "m", "z"])
    const sent = length === 0
      ? ""
      : first + Array.from(
        { length: length - 1 },
        () => (rng.chance(40) ? codeAlphabet[rng.int(0, codeAlphabet.length - 1)]! : codeAlphabet[rng.int(0, 9)]!)
      ).join("")
    scripted = () => answerWith(400, JSON.stringify({ code: sent }))
    const failed = yield* Effect.result(storage.deleteRepo("org/repo"))
    const accepted = Result.isFailure(failed) && (failed.failure.unknownCode === sent || failed.failure.code === sent)
    vectors.push({
      target: "C",
      query: `C ${hex2(encoder.encode(sent))}`,
      actual: accepted ? "1" : "0",
      detail: JSON.stringify(sent)
    })
  }

  return { vectors, hypothesisFailures }
}).pipe(Effect.provide(layer))

const { vectors, hypothesisFailures } = await Effect.runPromise(program)

const scratch = mkdtempSync(join(tmpdir(), "lean-differential-"))
let answers: Array<string>
try {
  const file = join(scratch, "vectors.txt")
  writeFileSync(file, vectors.map((vector) => vector.query).join("\n") + "\n")
  const ran = spawnSync(oracle, [file], { encoding: "utf8", maxBuffer: 1 << 30 })
  if (ran.error !== undefined || ran.status !== 0) {
    console.error(`lean-differential: the oracle failed (${ran.error?.message ?? `exit ${ran.status}`}): ${oracle}`)
    console.error("build it first: cd formal && lake build oracle")
    process.exit(2)
  }
  answers = ran.stdout.split("\n")
  if (answers[answers.length - 1] === "") answers.pop()
} finally {
  rmSync(scratch, { recursive: true, force: true })
}

if (answers.length !== vectors.length) {
  console.error(`lean-differential: ${vectors.length} queries but ${answers.length} answers`)
  process.exit(2)
}

const perTarget = new Map<string, { total: number; accepted: number; mismatches: number }>()
const mismatches: Array<string> = []
vectors.forEach((vector, index) => {
  const expected = answers[index]!
  const row = perTarget.get(vector.target) ?? { total: 0, accepted: 0, mismatches: 0 }
  row.total++
  // An answer that is not a refusal: both sides must agree on plenty of these, or the run proves little.
  if (!["0", "none", "error"].includes(expected) && !expected.startsWith("1 ") && !expected.startsWith("failure")) {
    row.accepted++
  }
  if (expected !== vector.actual) {
    row.mismatches++
    if (mismatches.length < 20) {
      mismatches.push(
        `${vector.target} ${vector.detail}\n    typescript: ${vector.actual}\n    lean:       ${expected}`
      )
    }
  }
  perTarget.set(vector.target, row)
})

const names: Record<string, string> = {
  B: "validBranch",
  R: "validRepo (gitRemote)",
  P: "readPackets",
  N: "negotiation",
  A: "readAtMost",
  S: "status gates",
  C: "problemCode"
}
console.log(`lean-differential: seed ${seed}, ${vectors.length} vectors against ${oracle}`)
for (const [target, row] of perTarget) {
  console.log(
    `  ${target} ${names[target]!.padEnd(22)} ${String(row.total).padStart(6)} vectors, ` +
      `${String(row.accepted).padStart(6)} accepted or whole, ${row.mismatches} mismatches`
  )
}
for (const failure of hypothesisFailures.slice(0, 20)) console.error(`  HYPOTHESIS FAILED: ${failure}`)
for (const mismatch of mismatches) console.error(`  MISMATCH ${mismatch}`)

const starved = [...perTarget].filter(([, row]) => row.accepted === 0 || row.accepted === row.total)
for (const [target] of starved) console.error(`  ONE-SIDED: every ${names[target]} vector had the same kind of answer`)

const failed = mismatches.length > 0 || hypothesisFailures.length > 0 || starved.length > 0
console.log(
  failed
    ? "lean-differential: FAILED"
    : `lean-differential: ${vectors.length} vectors, 0 mismatches, ${perTarget.size} targets`
)
process.exit(failed ? 1 : 0)
