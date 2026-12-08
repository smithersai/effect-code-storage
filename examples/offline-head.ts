// Reads a git remote's HEAD with no network, no account and no signing key.
// The scripted `fetch` below answers the one request `GitRemote.head` sends;
// the `.invalid` host can never resolve, so nothing here can reach a real remote.
import { GitRemote } from "@smthrs/effect-code-storage"
import * as Effect from "effect/Effect"
import { FetchHttpClient } from "effect/http"
import * as Layer from "effect/Layer"

const remote = "https://git.invalid/fixture/repo.git"
const encoder = new TextEncoder()
/** A pkt-line: a 4-hex-digit length that counts itself, then the line. */
const pkt = (line: string) => `${(encoder.encode(line).length + 4).toString(16).padStart(4, "0")}${line}`
const advertisement = [
  pkt("# service=git-upload-pack\n"),
  "0000",
  pkt("d0dd1f61b33d64e29d8bc1372a94ef6a2fee76a9 HEAD\0symref=HEAD:refs/heads/main\n"),
  "0000"
].join("")

const fixture: typeof globalThis.fetch = async (input) => {
  const request = input instanceof Request ? input : new Request(input)
  if (request.method !== "GET" || request.url !== `${remote}/info/refs?service=git-upload-pack`) {
    return new Response(null, { status: 404 })
  }
  return new Response(advertisement, {
    headers: { "content-type": "application/x-git-upload-pack-advertisement" }
  })
}

const offline = Layer.provide(FetchHttpClient.layer, Layer.succeed(FetchHttpClient.Fetch, fixture))
const head = await Effect.runPromise(GitRemote.head(remote).pipe(Effect.provide(offline)))
console.log(JSON.stringify(head))
