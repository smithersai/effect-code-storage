import { Flow } from "@smthrs/flow"
import { Node } from "@smthrs/plan"
import { CiJob } from "@smthrs/sandbox"
import { Schema } from "effect"

const effectDriftCheck = CiJob.make("effect-drift-check", {
  steps: [
    {
      name: "check-effect-and-toolchain-drift",
      run: "node -e 'const fs = process.getBuiltinModule(\"node:fs\"); const pkg = JSON.parse(fs.readFileSync(\"package.json\", \"utf8\")); console.log(\"Pinned effect:\", pkg.peerDependencies?.effect, \"vibelang:\", pkg.devDependencies?.vibelang, \"@smthrs/targets:\", pkg.devDependencies?.[\"@smthrs/targets\"]);' && npm view effect dist-tags --json || true"
    }
  ]
})

const verifyAndPack = CiJob.make("verify-and-pack", {
  needs: ["effect-drift-check"],
  steps: [
    { name: "install", run: "pnpm install --frozen-lockfile", timeoutSeconds: 300 },
    { name: "check", run: "pnpm run check", timeoutSeconds: 300 },
    { name: "circular", run: "pnpm run circular" },
    { name: "lint", run: "pnpm run lint", timeoutSeconds: 300 },
    { name: "test-100pct-coverage", run: "pnpm run test", timeoutSeconds: 300 },
    { name: "build", run: "pnpm run build", timeoutSeconds: 300 },
    { name: "packed-consumer", run: "node tools/packed-consumer.mjs /tmp/effect-code-storage-packed", timeoutSeconds: 300 }
  ]
})

export default Flow.make("deps-rebuild", {
  description: "Check effect dependency drift, run 100% coverage test suite, lint, build, and verify packed-consumer tarball smoke.",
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
    effectDriftCheck: CiJob.Result,
    verifyAndPack: CiJob.Result
  }),
  body: (run) =>
    Node.all({
      effectDriftCheck: effectDriftCheck.call(run),
      verifyAndPack: verifyAndPack.call(run)
    })
})
