import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { resolveOutputPath } from "../packages/iracing-sdk/src/cli/output-path.ts";
import { spawnSyncShim } from "./lib/spawn-shim.mjs";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPTS = ["telemetry-watch", "telemetry-snapshot"];

// The root scripts run for real through pnpm, in a workspace holding a stand-in
// for @iracedeck/iracing-sdk that records what pnpm hands the CLI. The real CLI
// needs a build and a running sim, and would write into the checkout.
describe("the root telemetry scripts (#1870)", () => {
  let workspace;
  const received = new Map();

  beforeAll(() => {
    // realpath: macOS's tmpdir is a symlink, and pnpm reports the real path.
    workspace = realpathSync.native(mkdtempSync(join(tmpdir(), "iracedeck-capture-folder-")));
    const packageDir = join(workspace, "packages", "iracing-sdk");
    mkdirSync(packageDir, { recursive: true });

    const { scripts } = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    const writeJson = (path, value) => writeFileSync(path, JSON.stringify(value));

    writeFileSync(join(workspace, "pnpm-workspace.yaml"), 'packages: ["packages/*"]\n');
    writeJson(join(workspace, "package.json"), {
      name: "capture-folder-fixture",
      private: true,
      scripts: Object.fromEntries(SCRIPTS.map((name) => [name, scripts[name]])),
    });
    writeJson(join(packageDir, "package.json"), {
      name: "@iracedeck/iracing-sdk",
      scripts: Object.fromEntries(SCRIPTS.map((name) => [name, `node record.cjs ${name}`])),
    });
    writeFileSync(
      join(packageDir, "record.cjs"),
      `const [name, ...args] = process.argv.slice(2);
require("node:fs").writeFileSync(name + ".json", JSON.stringify({ args, initCwd: process.env.INIT_CWD, cwd: process.cwd() }));
`,
    );

    for (const name of SCRIPTS) {
      const result = spawnSyncShim("pnpm", ["run", name], { cwd: workspace, encoding: "utf8", timeout: 50_000 });

      if (result.status !== 0) throw new Error(`pnpm run ${name} failed:\n${result.stdout}\n${result.stderr}`);

      received.set(name, JSON.parse(readFileSync(join(packageDir, `${name}.json`), "utf8")));
    }
  }, 120_000);

  afterAll(() => {
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  });

  it.each(SCRIPTS)("%s writes under the root local/", (name) => {
    const { args, initCwd, cwd } = received.get(name);
    const outputDir = args.find((arg) => arg.startsWith("--output-dir="))?.slice("--output-dir=".length);

    // The CLI runs in the package folder, so only INIT_CWD leads back to the root.
    expect(cwd).toBe(join(workspace, "packages", "iracing-sdk"));
    expect(outputDir).toBeTruthy();
    expect(resolveOutputPath(outputDir, initCwd, cwd)).toBe(join(workspace, "local"));
  });
});

describe("capture folders are gitignored (#1870)", () => {
  it.each(["local/capture.jsonl", "packages/iracing-sdk/local/capture.jsonl"])("%s", (path) => {
    const result = spawnSync("git", ["check-ignore", "--no-index", "-q", path], { cwd: repoRoot });

    expect(result.status).toBe(0);
  });
});
