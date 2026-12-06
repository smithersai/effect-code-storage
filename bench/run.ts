/**
 * Reproducible microbenchmark suite for `@smthrs/effect-code-storage`.
 *
 * Methodology:
 * - Explicit warmup phase before timing to stabilize V8 TurboFan JIT compilation
 * - Batching inside each timed sample to stay well above timer quantization noise
 * - Percentile latency distribution (min, p50, p95, p99, max, mean) and ops/sec
 * - Anti-DCE sink accumulation across all benchmarked calls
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
  readonly meanUs: number
  readonly minUs: number
  readonly p50Us: number
  readonly p95Us: number
  readonly p99Us: number
  readonly maxUs: number
  readonly mbPerSec?: number
}

const smoke = process.argv.includes("--smoke")
const jsonOut = process.argv.includes("--json")

const percentile = (sorted: ReadonlyArray<number>, p: number): number => {
  if (sorted.length === 0) return 0
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return sorted[index]!
}

let sink = 0

const measureSync = (
  name: string,
  fn: () => number,
  options: {
    readonly warmup: number
    readonly samples: number
    readonly batchSize: number
    readonly bytesPerOp?: number
  }
): BenchResult => {
  for (let i = 0; i < options.warmup; i++) {
    sink ^= fn()
  }
  const perOpUs: Array<number> = []
  for (let s = 0; s < options.samples; s++) {
    const t0 = performance.now()
    let local = 0
    for (let b = 0; b < options.batchSize; b++) {
      local += fn()
    }
    const elapsedUs = (performance.now() - t0) * 1000
    sink ^= local
    perOpUs.push(elapsedUs / options.batchSize)
  }
  perOpUs.sort((a, b) => a - b)
  const meanUs = perOpUs.reduce((acc, v) => acc + v, 0) / perOpUs.length
  const opsPerSec = meanUs > 0 ? 1_000_000 / meanUs : 0
  return {
    name,
    samples: options.samples,
    batchSize: options.batchSize,
    opsPerSec,
    meanUs,
    minUs: perOpUs[0] ?? 0,
    p50Us: percentile(perOpUs, 50),
    p95Us: percentile(perOpUs, 95),
    p99Us: percentile(perOpUs, 99),
    maxUs: perOpUs[perOpUs.length - 1] ?? 0,
    ...(options.bytesPerOp !== undefined
      ? { mbPerSec: (opsPerSec * options.bytesPerOp) / (1024 * 1024) }
      : {})
  }
}

const measureAsync = async (
  name: string,
  fn: () => Promise<number>,
  options: {
    readonly warmup: number
    readonly samples: number
    readonly batchSize: number
    readonly bytesPerOp?: number
  }
): Promise<BenchResult> => {
  for (let i = 0; i < options.warmup; i++) {
    sink ^= await fn()
  }
  const perOpUs: Array<number> = []
  for (let s = 0; s < options.samples; s++) {
    const t0 = performance.now()
    let local = 0
    for (let b = 0; b < options.batchSize; b++) {
      local += await fn()
    }
    const elapsedUs = (performance.now() - t0) * 1000
    sink ^= local
    perOpUs.push(elapsedUs / options.batchSize)
  }
  perOpUs.sort((a, b) => a - b)
  const meanUs = perOpUs.reduce((acc, v) => acc + v, 0) / perOpUs.length
  const opsPerSec = meanUs > 0 ? 1_000_000 / meanUs : 0
  return {
    name,
    samples: options.samples,
    batchSize: options.batchSize,
    opsPerSec,
    meanUs,
    minUs: perOpUs[0] ?? 0,
    p50Us: percentile(perOpUs, 50),
    p95Us: percentile(perOpUs, 95),
    p99Us: percentile(perOpUs, 99),
    maxUs: perOpUs[perOpUs.length - 1] ?? 0,
    ...(options.bytesPerOp !== undefined
      ? { mbPerSec: (opsPerSec * options.bytesPerOp) / (1024 * 1024) }
      : {})
  }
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

  const syncSamples = smoke ? 80 : 400
  const syncWarmup = smoke ? 40 : 200
  const asyncSamples = smoke ? 40 : 200
  const asyncWarmup = smoke ? 20 : 80

  const results: Array<BenchResult> = []

  results.push(
    measureSync(
      "scopedGit.validBranch (4 valid branches)",
      () => {
        let ok = 0
        for (const b of validBranches) {
          if (ScopedGit.validBranch(b)) ok++
        }
        return ok
      },
      { warmup: syncWarmup, samples: syncSamples, batchSize: smoke ? 250 : 1_000 }
    )
  )

  results.push(
    measureSync(
      "scopedGit.validBranch (8 adversarial rejections)",
      () => {
        let rejected = 0
        for (const b of adversarialBranches) {
          if (!ScopedGit.validBranch(b)) rejected++
        }
        return rejected
      },
      { warmup: syncWarmup, samples: syncSamples, batchSize: smoke ? 250 : 1_000 }
    )
  )

  results.push(
    measureSync(
      "GitProxy.classify (4 smart-HTTP routes)",
      () => {
        let admitted = 0
        for (const [method, url] of proxyRequests) {
          if (GitProxy.classify(method, url) !== undefined) admitted++
        }
        return admitted
      },
      { warmup: syncWarmup, samples: syncSamples, batchSize: smoke ? 200 : 800 }
    )
  )

  results.push(
    measureSync(
      "scopedGit.packet + negotiation (want/have strip)",
      () => {
        const framed = ScopedGit.packet(`want ${tipSha} side-band-64k\n`)
        const neg = ScopedGit.negotiation(negotiationBytes, tipSha)
        return framed.length + (neg?.length ?? 0)
      },
      { warmup: syncWarmup, samples: syncSamples, batchSize: smoke ? 200 : 800 }
    )
  )

  const readAtMostProgram = Bounded.readAtMost(Stream.fromIterable(stream32KiB), 64 * 1024)
  results.push(
    await measureAsync(
      "bounded.readAtMost (32 x 1 KiB chunks)",
      async () => {
        const out = await Effect.runPromise(readAtMostProgram)
        return out.bytes.length
      },
      { warmup: asyncWarmup, samples: asyncSamples, batchSize: smoke ? 5 : 20, bytesPerOp: 32 * 1024 }
    )
  )

  const readPacketsProgram = Bounded.readPackets(Stream.fromIterable(packetChunks), 64 * 1024, () => true)
  results.push(
    await measureAsync(
      `bounded.readPackets (256 pkt-lines, ${(packetRaw.length / 1024).toFixed(1)} KiB)`,
      async () => {
        const out = await Effect.runPromise(readPacketsProgram)
        return out.invalid || out.truncated ? 0 : 1
      },
      { warmup: asyncWarmup, samples: asyncSamples, batchSize: smoke ? 5 : 20, bytesPerOp: packetRaw.length }
    )
  )

  if (jsonOut) {
    process.stdout.write(`${JSON.stringify({ mode: smoke ? "smoke" : "full", sink, results }, null, 2)}\n`)
    return
  }

  process.stdout.write(
    `effect-code-storage benchmarks (${smoke ? "smoke" : "full"} mode, node ${process.version})\n`
  )
  process.stdout.write(`${"=".repeat(104)}\n`)
  process.stdout.write(
    `${"Benchmark".padEnd(50)} ${"p50 (us)".padStart(10)} ${"p95 (us)".padStart(10)} ${"p99 (us)".padStart(10)} ${
      "ops/sec".padStart(12)
    } ${"MB/s".padStart(8)}\n`
  )
  process.stdout.write(`${"-".repeat(104)}\n`)
  for (const r of results) {
    const mb = r.mbPerSec !== undefined ? r.mbPerSec.toFixed(1) : "-"
    process.stdout.write(
      `${r.name.padEnd(50)} ${r.p50Us.toFixed(2).padStart(10)} ${r.p95Us.toFixed(2).padStart(10)} ${
        r.p99Us.toFixed(2).padStart(10)
      } ${Math.round(r.opsPerSec).toLocaleString("en-US").padStart(12)} ${mb.padStart(8)}\n`
    )
  }
  process.stdout.write(`${"=".repeat(104)} (sink=${sink})\n`)
}

main().catch((cause: unknown) => {
  process.stderr.write(`bench failed: ${cause instanceof Error ? cause.stack ?? cause.message : String(cause)}\n`)
  process.exitCode = 1
})
