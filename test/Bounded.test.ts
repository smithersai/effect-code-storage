import { Effect, Exit, Stream } from "effect"
import { expect, test } from "vitest"
import { readAtMost, readPackets } from "../src/internal/bounded.ts"

test.each([NaN, Infinity, -Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
  "invalid cap %s never pulls either reader",
  async (cap) => {
    let pulls = 0
    const stream = Stream.fromEffect(Effect.sync(() => {
      pulls++
      return new Uint8Array([0])
    }))
    for (const read of [Effect.asVoid(readAtMost(stream, cap)), Effect.asVoid(readPackets(stream, cap, () => true))]) {
      expect(Exit.isFailure(await Effect.runPromiseExit(read))).toBe(true)
    }
    expect(pulls).toBe(0)
  }
)

test("zero and exact caps preserve bounded bytes", async () => {
  expect(await Effect.runPromise(readAtMost(Stream.make(new Uint8Array([1])), 0))).toEqual({
    bytes: new Uint8Array(),
    truncated: true
  })
  expect(await Effect.runPromise(readAtMost(Stream.make(new Uint8Array([1])), 1))).toEqual({
    bytes: new Uint8Array([1]),
    truncated: false
  })
})

test("delivers a packet ending at the cap before reporting extra bytes as truncated", async () => {
  const packets: Array<Uint8Array | null> = []
  const result = await Effect.runPromise(readPackets(
    Stream.make(new Uint8Array([0x30, 0x30, 0x30, 0x35, 0x61, 0x30, 0x30, 0x30, 0x34])),
    5,
    (packet) => {
      packets.push(packet)
      return true
    }
  ))

  expect(packets).toEqual([new Uint8Array([0x61])])
  expect(result).toEqual({ truncated: true, invalid: false })
})

test.each([1, 2, 3, 4])(
  "readPackets stops at the first decisive chunk for every cap and three-way split (callback limit %i)",
  async (stopAfter) => {
    // Known wire offsets give an oracle independent of the header decoder. The final flush
    // would be deliverable if the reader incorrectly continued past the short header.
    const encode = (s: string) => new TextEncoder().encode(s)
    const wire = encode("0006π" + "0000" + "0004" + "0003" + "0000")
    const frames = [
      { end: 6, payload: encode("π") },
      { end: 10, payload: null },
      { end: 14, payload: new Uint8Array() }
    ]
    const invalidAt = 18
    const stopAt = frames[stopAfter - 1]?.end ?? Infinity

    for (let cap = 0; cap <= wire.length + 1; cap++) {
      const expected = frames.filter(({ end }) => end <= Math.min(cap, stopAt)).map(({ payload }) => payload)
      // Overflow is observable only if a pulled chunk contains byte cap + 1. It may
      // coincide with a callback stop or a bad header in that very same chunk.
      const decisiveByte = Math.min(cap + 1, stopAt, invalidAt)
      for (let a = 0; a <= wire.length; a++) {
        for (let b = a; b <= wire.length; b++) {
          const ends = [a, b, wire.length]
          const last = ends.findIndex((end) => end >= decisiveByte)
          let pulls = 0
          function* chunks() {
            let start = 0
            for (const end of ends) {
              pulls++
              yield wire.subarray(start, end)
              start = end
            }
          }
          const seen: Array<Uint8Array | null> = []
          const result = await Effect.runPromise(
            readPackets(Stream.fromIterable(chunks(), { chunkSize: 1 }), cap, (p) => {
              seen.push(p)
              return seen.length < stopAfter
            })
          )
          expect({ seen, pulls, ...result }, JSON.stringify({ cap, a, b, stopAfter })).toEqual({
            seen: expected,
            pulls: last + 1,
            truncated: ends[last]! > cap,
            invalid: invalidAt <= cap && invalidAt < stopAt
          })
        }
      }
    }
  }
)
