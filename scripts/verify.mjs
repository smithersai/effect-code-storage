import { spawnSync } from "node:child_process"
const result = spawnSync("pnpm", ["test"], { stdio: "inherit" })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
