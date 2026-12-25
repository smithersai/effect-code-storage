/**
 * Exhaustive finite-state conformance of `negotiation` with an explicit
 * automaton: every token word up to `DEPTH`, not a sample. It is a bounded
 * check over this alphabet, not a proof for longer words or other bytes.
 */
import { describe, expect, it } from "vitest"
import { negotiation, packet } from "../src/internal/scopedGit.ts"

const DEPTH = 6
const tip = "a".repeat(40)
const tokens = {
  wantCaps: packet(`want ${tip} side-band-64k ofs-delta\n`),
  want: packet(`want ${tip}\n`),
  wantOther: packet(`want ${"b".repeat(40)}\n`),
  have: packet(`have ${"c".repeat(40)}\n`),
  flush: "0000",
  done: packet("done\n"),
  malformed: "0003"
}
type Token = keyof typeof tokens
type State = "start" | "wants" | "haves" | "end"
type Model = Record<State, Partial<Record<Token, State>>>

const model: Model = {
  start: { wantCaps: "wants", want: "wants" },
  wants: { want: "wants", flush: "haves" },
  haves: { have: "haves", flush: "end", done: "end" },
  end: {}
}
const alphabet = Object.keys(tokens) as Array<Token>
const encoder = new TextEncoder()

const expected = (machine: Model, word: ReadonlyArray<Token>): string | undefined => {
  let state: State = "start"
  let output = ""
  for (const token of word) {
    const next: State | undefined = machine[state][token]
    if (next === undefined) return undefined
    state = next
    if (token !== "have") output += tokens[token]
  }
  return state === "end" ? output : undefined
}

/** Checks words shortest first; returns how many agreed and the first that did not. */
const explore = (machine: Model) => {
  let layer: Array<ReadonlyArray<Token>> = [[]]
  let checked = 0
  let accepted = 0
  for (let depth = 0; depth <= DEPTH; depth++) {
    for (const word of layer) {
      const actual = negotiation(encoder.encode(word.map((token) => tokens[token]).join("")), tip)
      if (actual !== expected(machine, word)) return { checked, accepted, counterexample: word }
      checked++
      if (actual !== undefined) accepted++
    }
    if (depth < DEPTH) layer = layer.flatMap((word) => alphabet.map((token) => [...word, token]))
  }
  return { checked, accepted, counterexample: undefined }
}

describe("negotiation state machine, exhaustively to a bounded depth", () => {
  it("accepts exactly the automaton's words and forwards everything but haves", () => {
    // 1 + 7 + ... + 7^6 words; 2 openers * 2 closers * (1 + 2 + 3 + 4) accepted.
    expect(explore(model)).toEqual({ checked: 137_257, accepted: 40, counterexample: undefined })
  }, 60_000)

  it("refutes a model with an invalid want transition after the first flush", () => {
    const invalid: Model = { ...model, haves: { ...model.haves, want: "haves" } }
    expect(explore(invalid).counterexample).toEqual(["wantCaps", "flush", "want", "flush"])
  }, 60_000)
})
