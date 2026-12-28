/**
 * Reproducible microbenchmark suite for `@smthrs/effect-code-storage`.
 *
 * Methodology:
 * - A 0-tolerance parity gate runs first: every benchmarked hot path is checked against an independent reference
 *   on a seeded corpus, and one mismatch fails the run before anything is timed. A fast wrong answer is not a result.
 * - Every timed batch returns a checksum that must equal the value the gate established: a benchmark that starts
 *   computing something else mid-run fails too.
 * - The first timed call (`coldUs` in the JSON output) is reported next to the warm distribution. The parity gate has
 *   already run the same code in this process, so it is not a cold start.
 * - Warm samples are interleaved round-robin across benchmarks, so drift (GC, thermal, a noisy neighbour) lands on
 *   all of them, not on whichever ran last.
 * - Batching inside each timed sample stays well above timer quantization noise.
 * - Warm distribution: median (p50), p95, p99, interquartile range, min, max, mean, ops/sec, and MB/s where bytes
 *   move.
 *
 * Usage:
 *   pnpm bench
 *   pnpm bench -- --smoke
 *   pnpm bench -- --json
 */

import * as Effect from "effect/Effect"
import * as Stream from "effect/Stream"
import { performance } from "node:perf_hooks"
import * as GitProxy from "../src/GitProxy.ts"
import * as Bounded from "../src/internal/bounded.ts"
import * as ScopedGit from "../src/internal/scopedGit.ts"

interface BenchResult {
  readonly name: string
  readonly samples: number
  readonly batchSize: number
  readonly opsPerSec: number
  readonly coldUs: number
  readonly meanUs: number
  readonly minUs: number
  readonly p50Us: number
  readonly p95Us: number
  readonly p99Us: number
  readonly iqrUs: number
  readonly maxUs: number
  readonly mbPerSec?: number
}

/** One benchmark: a batch runner whose every call must return `expected`. */
interface Bench {
  readonly name: string
  readonly batchSize: number
  readonly bytesPerOp?: number
  /** The checksum one call returns, established by the parity gate. */
  readonly expected: number
  /** Runs `count` calls and returns the sum of their checksums. Synchronous work must not await inside. */
  readonly run: (count: number) => number | Promise<number>
}

const smoke = process.argv.includes("--smoke")
const jsonOut = process.argv.includes("--json")

const percentile = (sorted: ReadonlyArray<number>, p: number): number => {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]!
}

class ParityError extends Error {}

/** Counts checks; the first mismatch ends the run. */
const parity = { checks: 0 }
const same = (what: string, actual: unknown, expected: unknown): void => {
  parity.checks++
  if (actual !== expected) {
    throw new ParityError(`parity gate: ${what}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`)
  }
}

/** Deterministic xorshift32 for the parity corpus. */
const makeRng = (seed: number) => {
  let state = seed >>> 0 || 0x9e3779b9
  const next = (): number => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return state >>> 0
  }
  return { next, pick: <A>(items: ReadonlyArray<A>): A => items[next() % items.length]! }
}

/** Git's ref-name rules as `validBranch` documents them, written out again one rule at a time. */
const referenceValidBranch = (branch: string): boolean => {
  for (let i = 0; i < branch.length; i++) {
    const unit = branch.charCodeAt(i)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = i + 1 < branch.length ? branch.charCodeAt(i + 1) : 0
      if (low < 0xdc00 || low > 0xdfff) return false
      i++
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false
  }
  if (branch.length === 0 || branch.length > 255 || branch === "@") return false
  for (let i = 0; i < branch.length; i++) {
    const unit = branch.charCodeAt(i)
    if (unit <= 0x20 || unit === 0x7f || "~^:?*[\\".includes(branch[i]!)) return false
  }
  if (branch.includes("..") || branch.includes("@{") || branch[0] === "-") return false
  return branch.split("/").every((part) => part !== "" && part[0] !== "." && !part.endsWith(".lock")) &&
    branch[branch.length - 1] !== "."
}

/** The two requests a fetch makes, decided from the raw URL text without a URL parser. */
const referenceClassify = (method: string, url: string): "info-refs" | "upload-pack" | undefined => {
  const question = url.indexOf("?")
  const path = question < 0 ? url : url.slice(0, question)
  const query = question < 0 ? "" : url.slice(question + 1)
  if (method === "GET" && path.endsWith("/info/refs")) {
    return query === "service=git-upload-pack"
      ? "info-refs"
      : undefined
  }
  if (method === "POST" && path.endsWith("/git-upload-pack") && question < 0) return "upload-pack"
  return undefined
}

const main = async () => {
  const validBranches = [
    "main",
    "feat/scoped-git-proxy",
    "release/2026.12/rc-1",
    "users/alice/experiment_42"
  ]
  const adversarialBranches = [
    "@",
    "feat/..escape",
    "feat/head.lock",
    "bad\x00branch",
    "main@{0}",
    "-upload-pack",
    `surrogate-\ud800-lone`,
    "a//b"
  ]
  const proxyRequests = [
    ["GET", "http://forge.smithers.internal/org/repo/info/refs?service=git-upload-pack"],
    ["POST", "http://forge.smithers.internal/org/repo/git-upload-pack"],
    ["GET", "http://forge.smithers.internal/org/repo/info/refs?service=git-receive-pack"],
    ["POST", "http://forge.smithers.internal/org/repo/git-receive-pack"]
  ] as const

  const tipSha = "0123456789abcdef0123456789abcdef01234567"
  const otherSha = "fedcba9876543210fedcba9876543210fedcba98"
  const encoder = new TextEncoder()
  const negotiationBytes = encoder.encode(
    `${ScopedGit.packet(`want ${tipSha} side-band-64k ofs-delta\n`)}0000` +
      `${ScopedGit.packet(`have ${otherSha}\n`)}${ScopedGit.packet("done\n")}`
  )

  const stream32KiB: ReadonlyArray<Uint8Array> = Array.from(
    { length: 32 },
    (_, i) => new Uint8Array(1024).fill(i & 0xff)
  )
  const packetLines = Array.from(
    { length: 256 },
    (_, i) => ScopedGit.packet(`${tipSha} refs/heads/branch-${String(i).padStart(4, "0")}\n`)
  ).join("") + "0000"
  const packetRaw = encoder.encode(packetLines)
  const packetChunks: Array<Uint8Array> = []
  for (let offset = 0; offset < packetRaw.length; offset += 1024) {
    packetChunks.push(packetRaw.subarray(offset, offset + 1024))
  }

  // -- 0-tolerance parity gate: correctness before speed ---------------------------------------------------------
  const rng = makeRng(20261206)
  const tokens = [
    "main",
    "feat",
    "v1",
    "/",
    "//",
    ".",
    "..",
    ".lock",
    "@",
    "@{",
    "-",
    "~",
    "^",
    ":",
    "?",
    "*",
    "[",
    "\\",
    "\x00",
    " ",
    "\x7f",
    "\ud800",
    "\udc00",
    "\ud83d\ude00",
    "é",
    "x"
  ]
  const corpusSize = smoke ? 500 : 5_000
  for (let i = 0; i < corpusSize; i++) {
    let branch = ""
    const parts = 1 + (rng.next() % 6)
    for (let part = 0; part < parts; part++) branch += rng.pick(tokens)
    same(`validBranch(${JSON.stringify(branch)})`, ScopedGit.validBranch(branch), referenceValidBranch(branch))
  }
  for (const branch of [...validBranches, "a".repeat(255)]) {
    same(`validBranch(${branch})`, ScopedGit.validBranch(branch), true)
  }
  for (const branch of [...adversarialBranches, "a".repeat(256), ""]) {
    same(`validBranch(${JSON.stringify(branch)})`, ScopedGit.validBranch(branch), false)
  }
  for (const method of ["GET", "POST", "PUT", "DELETE", "HEAD"]) {
    for (
      const path of ["/o/n/info/refs", "/o/n/git-upload-pack", "/o/n/git-receive-pack", "/o/n/HEAD", "/info/refs/x"]
    ) {
      for (const query of ["", "?service=git-upload-pack", "?service=git-receive-pack", "?x=1"]) {
        const url = `http://forge.smithers.internal${path}${query}`
        same(`classify(${method}, ${url})`, GitProxy.classify(method, url), referenceClassify(method, url))
      }
    }
  }
  const wantLine = `want ${tipSha} side-band-64k ofs-delta\n`
  same("packet header", ScopedGit.packet(wantLine).slice(0, 4), (wantLine.length + 4).toString(16).padStart(4, "0"))
  same(
    "negotiation strips the have and keeps the tip's want",
    ScopedGit.negotiation(negotiationBytes, tipSha),
    `${(wantLine.length + 4).toString(16).padStart(4, "0")}${wantLine}00000009done\n`
  )
  same("negotiation refuses another commit's want", ScopedGit.negotiation(negotiationBytes, otherSha), undefined)
  const whole32 = new Uint8Array(32 * 1024)
  stream32KiB.forEach((chunk, index) => whole32.set(chunk, index * 1024))
  for (const cap of [0, 1, 1023, 1024, 1025, 32 * 1024 - 1, 32 * 1024, 64 * 1024]) {
    const read = await Effect.runPromise(Bounded.readAtMost(Stream.fromIterable(stream32KiB), cap))
    same(`readAtMost(${cap}).truncated`, read.truncated, cap < whole32.length)
    same(`readAtMost(${cap}).length`, read.bytes.length, Math.min(cap, whole32.length))
    same(`readAtMost(${cap}) bytes`, read.bytes.every((byte, index) => byte === whole32[index]), true)
  }
  const decoder = new TextDecoder()
  for (const chunkBytes of [1, 3, 1024, packetRaw.length]) {
    const chunks: Array<Uint8Array> = []
    for (let offset = 0; offset < packetRaw.length; offset += chunkBytes) {
      chunks.push(packetRaw.subarray(offset, offset + chunkBytes))
    }
    const lines: Array<string | null> = []
    const stopped = await Effect.runPromise(
      Bounded.readPackets(Stream.fromIterable(chunks), 64 * 1024, (payload) => {
        lines.push(payload === null ? null : decoder.decode(payload))
        return true
      })
    )
    same(`readPackets in ${chunkBytes}-byte chunks: invalid`, stopped.invalid, false)
    same(`readPackets in ${chunkBytes}-byte chunks: truncated`, stopped.truncated, false)
    same(`readPackets in ${chunkBytes}-byte chunks: packets`, lines.length, 257)
    same(`readPackets in ${chunkBytes}-byte chunks: flush`, lines[256], null)
    for (let index = 0; index < 256; index++) {
      same(
        `readPackets in ${chunkBytes}-byte chunks: line ${index}`,
        lines[index],
        `${tipSha} refs/heads/branch-${String(index).padStart(4, "0")}\n`
      )
    }
  }

  // -- benchmarks ------------------------------------------------------------------------------------------------
  const readAtMostProgram = Bounded.readAtMost(Stream.fromIterable(stream32KiB), 64 * 1024)
  const readPacketsProgram = Bounded.readPackets(Stream.fromIterable(packetChunks), 64 * 1024, () => true)
  const framedWant = ScopedGit.packet(`want ${tipSha} side-band-64k\n`).length
  const strippedLength = ScopedGit.negotiation(negotiationBytes, tipSha)!.length
  const preview = Bounded.readAtMost(Stream.fromIterable(stream32KiB), 1025)
  let deliveredBytes = 0
  const firstRef = Bounded.readPackets(Stream.fromIterable(packetChunks), 64 * 1024, (payload) => {
    deliveredBytes += payload?.length ?? 0
    return false
  })
  const firstPayload = new TextEncoder().encode(`${tipSha} refs/heads/branch-0000\n`)
  const firstLine = await Effect.runPromise(
    Bounded.readPackets(Stream.fromIterable(packetChunks), 64 * 1024, (payload) => {
      same("first ref", decoder.decode(payload ?? new Uint8Array()), decoder.decode(firstPayload))
      return false
    })
  )
  same("first ref stop", firstLine.invalid || firstLine.truncated, false)
  const unicode = "refs/heads/春/🌿-release\n"
  const framed = (new TextEncoder().encode(unicode).length + 4).toString(16).padStart(4, "0") + unicode
  same("multibyte framing", ScopedGit.packet(unicode), framed)
  const benches: ReadonlyArray<Bench> = [
    {
      name: "bounded.readAtMost (preview cut inside second chunk)",
      batchSize: smoke ? 5 : 20,
      expected: 1026,
      run: async (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) {
          const result = await Effect.runPromise(preview)
          sum += result.bytes.length + Number(result.truncated)
        }
        return sum
      }
    },
    {
      name: "bounded.readPackets (first matching ref, early stop)",
      batchSize: smoke ? 5 : 20,
      expected: firstPayload.length,
      run: async (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) {
          deliveredBytes = 0
          const result = await Effect.runPromise(firstRef)
          sum += result.invalid || result.truncated ? 0 : deliveredBytes
        }
        return sum
      }
    },
    {
      name: "scopedGit.packet (multibyte branch name)",
      batchSize: smoke ? 100 : 500,
      expected: framed.length,
      run: (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) sum += ScopedGit.packet(unicode).length
        return sum
      }
    },
    {
      name: "scopedGit.validBranch (4 valid branches)",
      batchSize: smoke ? 250 : 1_000,
      expected: validBranches.length,
      run: (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) {
          for (const branch of validBranches) if (ScopedGit.validBranch(branch)) sum++
        }
        return sum
      }
    },
    {
      name: "scopedGit.validBranch (8 adversarial rejections)",
      batchSize: smoke ? 250 : 1_000,
      expected: adversarialBranches.length,
      run: (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) {
          for (const branch of adversarialBranches) if (!ScopedGit.validBranch(branch)) sum++
        }
        return sum
      }
    },
    {
      name: "GitProxy.classify (4 smart-HTTP routes)",
      batchSize: smoke ? 200 : 800,
      expected: 2,
      run: (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) {
          for (const [method, url] of proxyRequests) if (GitProxy.classify(method, url) !== undefined) sum++
        }
        return sum
      }
    },
    {
      name: "scopedGit.packet + negotiation (want/have strip)",
      batchSize: smoke ? 200 : 800,
      expected: framedWant + strippedLength,
      run: (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) {
          sum += ScopedGit.packet(`want ${tipSha} side-band-64k\n`).length +
            (ScopedGit.negotiation(negotiationBytes, tipSha)?.length ?? 0)
        }
        return sum
      }
    },
    {
      name: "bounded.readAtMost (32 x 1 KiB chunks)",
      batchSize: smoke ? 5 : 20,
      bytesPerOp: 32 * 1024,
      expected: 32 * 1024,
      run: async (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) sum += (await Effect.runPromise(readAtMostProgram)).bytes.length
        return sum
      }
    },
    {
      name: `bounded.readPackets (256 pkt-lines, ${(packetRaw.length / 1024).toFixed(1)} KiB)`,
      batchSize: smoke ? 5 : 20,
      bytesPerOp: packetRaw.length,
      expected: 1,
      run: async (count) => {
        let sum = 0
        for (let call = 0; call < count; call++) {
          const out = await Effect.runPromise(readPacketsProgram)
          sum += out.invalid || out.truncated ? 0 : 1
        }
        return sum
      }
    }
  ]

  const samples = smoke ? 60 : 300
  const warmup = smoke ? 30 : 150
  const checked = (bench: Bench, count: number, sum: number): void => {
    parity.checks++
    if (sum !== bench.expected * count) {
      throw new ParityError(
        `parity gate: ${bench.name}: checksum ${sum} over ${count} calls, expected ${bench.expected * count}`
      )
    }
  }

  // The first timed call of each. The parity gate has already run this code, so this is not a cold start.
  const coldUs: Array<number> = []
  for (const bench of benches) {
    const t0 = performance.now()
    const sum = await bench.run(1)
    coldUs.push((performance.now() - t0) * 1000)
    checked(bench, 1, sum)
  }
  for (let round = 0; round < warmup; round++) {
    for (const bench of benches) checked(bench, bench.batchSize, await bench.run(bench.batchSize))
  }
  // Warm: one batch of each per round, round-robin.
  const perOpUs: Array<Array<number>> = benches.map(() => [])
  for (let round = 0; round < samples; round++) {
    for (let index = 0; index < benches.length; index++) {
      const bench = benches[index]!
      const t0 = performance.now()
      const pending = bench.run(bench.batchSize)
      const sum = typeof pending === "number" ? pending : await pending
      const elapsedUs = (performance.now() - t0) * 1000
      checked(bench, bench.batchSize, sum)
      perOpUs[index]!.push(elapsedUs / bench.batchSize)
    }
  }

  const results: Array<BenchResult> = benches.map((bench, index) => {
    const sorted = [...perOpUs[index]!].sort((a, b) => a - b)
    const meanUs = sorted.reduce((acc, value) => acc + value, 0) / sorted.length
    const opsPerSec = meanUs > 0 ? 1_000_000 / meanUs : 0
    return {
      name: bench.name,
      samples,
      batchSize: bench.batchSize,
      opsPerSec,
      coldUs: coldUs[index]!,
      meanUs,
      minUs: sorted[0]!,
      p50Us: percentile(sorted, 50),
      p95Us: percentile(sorted, 95),
      p99Us: percentile(sorted, 99),
      iqrUs: percentile(sorted, 75) - percentile(sorted, 25),
      maxUs: sorted[sorted.length - 1]!,
      ...(bench.bytesPerOp !== undefined ? { mbPerSec: (opsPerSec * bench.bytesPerOp) / (1024 * 1024) } : {})
    }
  })

  if (jsonOut) {
    process.stdout.write(
      `${
        JSON.stringify(
          { mode: smoke ? "smoke" : "full", parity: { checks: parity.checks, mismatches: 0 }, results },
          null,
          2
        )
      }\n`
    )
    return
  }

  const width = 118
  process.stdout.write(`effect-code-storage benchmarks (${smoke ? "smoke" : "full"} mode, node ${process.version})\n`)
  process.stdout.write(
    `parity gate: ${parity.checks} checks against independent references, 0 mismatches (0 tolerance)\n`
  )
  process.stdout.write(`${"=".repeat(width)}\n`)
  process.stdout.write(
    `${"Benchmark".padEnd(50)} ${"first (us)".padStart(10)} ${"p50 (us)".padStart(9)} ${"p95 (us)".padStart(9)} ${
      "p99 (us)".padStart(9)
    } ${"IQR (us)".padStart(9)} ${"ops/sec".padStart(11)} ${"MB/s".padStart(7)}\n`
  )
  process.stdout.write(`${"-".repeat(width)}\n`)
  for (const r of results) {
    const mb = r.mbPerSec !== undefined ? r.mbPerSec.toFixed(1) : "-"
    process.stdout.write(
      `${r.name.padEnd(50)} ${r.coldUs.toFixed(1).padStart(10)} ${r.p50Us.toFixed(2).padStart(9)} ${
        r.p95Us.toFixed(2).padStart(9)
      } ${r.p99Us.toFixed(2).padStart(9)} ${r.iqrUs.toFixed(2).padStart(9)} ${
        Math.round(r.opsPerSec).toLocaleString("en-US").padStart(11)
      } ${mb.padStart(7)}\n`
    )
  }
  process.stdout.write(`${"=".repeat(width)}\n`)
  process.stdout.write(`${benches.length} benchmarks, ${samples} interleaved warm samples each\n`)
}

main().catch((cause: unknown) => {
  process.stderr.write(
    cause instanceof ParityError
      ? `${cause.message}\n`
      : `bench failed: ${cause instanceof Error ? cause.stack ?? cause.message : String(cause)}\n`
  )
  process.exitCode = 1
})
