#!/usr/bin/env node
/**
 * Run the unit tests: every src/**\/*.test.ts, bundled by esbuild (JSON data
 * and the dynamic translation imports included) into a temporary directory,
 * then run with Node's built-in test runner. Plain modules only: a test that
 * imports a route or a .tsx page needs the text loaders and island plugin
 * from build-server.mjs added here first.
 */

import { build } from "esbuild"
import { spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"

const entryPoints = fs
  .readdirSync("src", { recursive: true })
  .filter((f) => f.endsWith(".test.ts"))
  .map((f) => path.join("src", f))

if (!entryPoints.length) {
  console.error("no src/**/*.test.ts files found")
  process.exit(1)
}

const outdir = fs.mkdtempSync(path.join(os.tmpdir(), "ethglossary-test-"))
try {
  await build({
    entryPoints,
    outdir,
    outbase: "src",
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    outExtension: { ".js": ".mjs" },
    logLevel: "warning",
  })
  const files = entryPoints.map((f) => path.join(outdir, f.replace(/^src[\\/]/, "").replace(/\.ts$/, ".mjs")))
  const { status } = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" })
  process.exitCode = status ?? 1
} finally {
  fs.rmSync(outdir, { recursive: true, force: true })
}
