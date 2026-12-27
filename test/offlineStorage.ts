import { Effect, Layer, Redacted, Stream } from "effect"
import { beforeAll } from "vitest"
import { CodeStorage } from "../src/index.ts"
import { httpClient, keyPair } from "./fixtures.ts"

// Use the same ephemeral in-memory signing fixture as the other client tests.
let pem: string
beforeAll(async () => {
  ;({ pem } = await keyPair())
})

export const utf8 = (text: string) => new TextEncoder().encode(text)
export const tree = { ref: "main", paths: [], entries: [], has_more: false }
export const repo = "team/project"
export const entry = { path: "src/run", mode: "100755", type: "blob" }
export const commit = {
  sha: "abc",
  parent_shas: [],
  message: "initial",
  author_name: "Ada",
  author_email: "ada@example.invalid",
  date: "2026-01-02T03:04:05Z"
}
export const branch = { name: "feature/docs", head_sha: "def", created_at: commit.date }
export const tag = { name: "v1", sha: "abc" }
export const chunks = (...parts: Array<Uint8Array>) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    }
  })

export const offline = (...answers: Array<Response | ((request: Request) => Response | Promise<Response>)>) => {
  const seen: Array<Request> = []
  const layer = CodeStorage.CodeStorage.layer({
    org: "offline",
    key: Redacted.make(pem),
    apiUrl: "https://store.invalid/v1///",
    gitUrl: "https://git.invalid/work///"
  }).pipe(
    Layer.provide(httpClient(async (input, init) => {
      const request = new Request(input, init)
      seen.push(request)
      const answer = answers.shift()
      if (!answer) throw new Error("unexpected request")
      return typeof answer === "function" ? answer(request) : answer
    }))
  )
  const run = <A, E>(call: (client: CodeStorage.Client) => Effect.Effect<A, E>) =>
    Effect.runPromise(CodeStorage.CodeStorage.use(call).pipe(Effect.provide(layer)))
  const fail = <A>(call: (client: CodeStorage.Client) => Effect.Effect<A, CodeStorage.CodeStorageError>) =>
    Effect.runPromise(CodeStorage.CodeStorage.use(call).pipe(Effect.flip, Effect.provide(layer)))
  const url = (index = 0) => new URL(seen[index]!.url)
  return { run, fail, seen, url, query: (index = 0) => Object.fromEntries(url(index).searchParams) }
}
export const collect = async (stream: Stream.Stream<Uint8Array, CodeStorage.CodeStorageError>) => {
  const parts = await Effect.runPromise(Stream.runCollect(stream))
  return Uint8Array.from(Array.from(parts).flatMap((part) => Array.from(part)))
}
