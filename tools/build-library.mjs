import { execFileSync } from "node:child_process"
import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { dirname, join } from "node:path"

/** Emit complete ESM and CommonJS trees with the same relative module paths. */
export async function buildLibrary(root) {
  const require = createRequire(join(root, "package.json"))
  const esm = join(root, "dist", "esm")
  const cjs = join(root, "dist", "cjs")
  await rm(join(root, "dist"), { recursive: true, force: true })
  execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "-p", "tsconfig.json"], {
    cwd: root,
    stdio: "inherit"
  })
  const files = await readdir(esm, { recursive: true })
  await require("esbuild").build({
    entryPoints: files.filter((p) => p.endsWith(".js")).map((p) => join(esm, p)),
    outbase: esm,
    outdir: cjs,
    platform: "neutral",
    format: "cjs",
    target: "es2022",
    sourcemap: true
  })
  for (const file of files.filter((p) => /\.d\.ts(?:\.map)?$/.test(p))) {
    const target = join(cjs, file)
    await mkdir(dirname(target), { recursive: true })
    await cp(join(esm, file), target)
  }
  await writeFile(join(cjs, "package.json"), '{"type":"commonjs"}\n')
}
