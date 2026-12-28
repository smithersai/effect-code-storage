import { Effect, Stream } from "effect"
import { expect, test } from "vitest"
import { readAtMost } from "../src/internal/bounded.ts"

// Replay: EFFECT_FUZZ_SEED=<seed> vitest run --no-coverage test/BoundedPartition.fuzz.test.ts
const seed = Number(process.env.EFFECT_FUZZ_SEED ?? "20261224")

/** Every ordered partition of `bytes` into non-empty chunks: bit `i` of `mask` cuts after byte `i`. */
const partition = (bytes: Uint8Array, mask: number): Array<Uint8Array> => {
  const chunks: Array<Uint8Array> = []
  let start = 0
  for (let end = 1; end <= bytes.length; end++) {
    if (end === bytes.length || (mask >> (end - 1)) & 1) {
      chunks.push(bytes.slice(start, end))
      start = end
    }
  }
  return chunks
}

// Exhaustive and smallest-first, so the first failure is already minimal.
test("readAtMost equals a plain prefix for every partition, length and cap up to 7 bytes", async () => {
  for (let length = 0; length <= 7; length++) {
    const bytes = Uint8Array.from({ length }, (_, i) => (seed + i * 37) & 255)
    for (let cap = 0; cap <= length + 1; cap++) {
      for (let mask = 0; mask < 2 ** Math.max(0, length - 1); mask++) {
        const read = await Effect.runPromise(readAtMost(Stream.fromIterable(partition(bytes, mask)), cap))
        expect(read, JSON.stringify({ seed, length, cap, mask })).toEqual({
          bytes: bytes.slice(0, cap),
          truncated: length > cap
        })
      }
    }
  }
})
