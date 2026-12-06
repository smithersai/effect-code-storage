import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const promptCheck = CiJob.make("gardening-prompt", {
  steps: [
    {
      name: "verify-prompt",
      run: "test -s .smithers/prompts/gardening.md && head -n 5 .smithers/prompts/gardening.md"
    }
  ]
})

const checkAndLint = CiJob.make("check-and-lint", {
  steps: [
    { name: "install", run: "pnpm install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "typecheck", run: "pnpm run check", timeoutSeconds: 300 },
    { name: "circular", run: "pnpm run circular" },
    { name: "lint", run: "pnpm run lint", timeoutSeconds: 300 }
  ]
})

const testAndPack = CiJob.make("test-and-pack", {
  needs: ["check-and-lint"],
  steps: [
    { name: "install", run: "pnpm install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "test-100pct-coverage", run: "pnpm run test", timeoutSeconds: 300 },
    { name: "build", run: "pnpm run build", timeoutSeconds: 300 },
    { name: "packed-consumer", run: "node tools/packed-consumer.mjs /tmp/effect-code-storage-packed", timeoutSeconds: 300 }
  ]
})

export default Flow.make("gardening", {
  description: "Daily effect-code-storage gardening: verify prompt, typecheck, circular check, lint, 100% coverage tests, build, and packed-consumer.",
  capabilities: ["sandbox:job"],
  modelInvocable: true,
  payload: {
    run: Schema.String,
    repo: Schema.String,
    sha: Schema.String,
    ref: Schema.String,
    event: Schema.String
  },
  success: Schema.Struct({
    promptCheck: CiJob.Result,
    checkAndLint: CiJob.Result,
    testAndPack: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      promptCheck: promptCheck.call(run),
      checkAndLint: checkAndLint.call(run),
      testAndPack: testAndPack.call(run)
    })
})
