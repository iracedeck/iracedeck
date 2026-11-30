import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";
import { beforeAll, describe, expect, it } from "vitest";

import { buildLicenseDataFromSources, LICENSE_DATA_PATH, serializeLicenseData } from "./lib/license-data.mjs";

/**
 * `license.json` is a build artifact, like `changelog.json` (#1386): turbo's root
 * task `//#generate:license-data` builds it from LICENSE and
 * THIRD-PARTY-LICENSES.md before every plugin build (#1815). What can go wrong is
 * the file creeping into the index, or the wiring that makes it exist before a
 * plugin build or watch reads it.
 */
const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const turbo = JSON.parse(readFileSync(path.join(repoRoot, "turbo.json"), "utf-8"));

const ROOT_TASK = "//#generate:license-data";
const PLUGINS = ["iracing-plugin-stream-deck", "iracing-plugin-mirabox", "iracing-plugin-ulanzi"];

const git = (...args) => spawnSync("git", args, { cwd: repoRoot, encoding: "utf-8" });

describe("license.json is a build artifact", () => {
  it("is gitignored", () => {
    const result = git("check-ignore", "--no-index", "--quiet", LICENSE_DATA_PATH);

    expect(result.status, `${LICENSE_DATA_PATH} must be gitignored`).toBe(0);
  });

  it("is not tracked", () => {
    const result = git("ls-files", "--", LICENSE_DATA_PATH);

    expect(result.status).toBe(0);
    expect(result.stdout, `${LICENSE_DATA_PATH} is in the index — \`git rm --cached\` it`).toBe("");
  });
});

describe("wiring", () => {
  const task = turbo.tasks[ROOT_TASK];

  it("declares the root task, running the root script", () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf-8"));

    expect(task).toBeDefined();
    expect(pkg.scripts["generate:license-data"]).toBe("node scripts/generate-license-data.mjs");
  });

  it("hashes both rendered files and every module the generator loads", () => {
    expect(task.inputs).toEqual(
      expect.arrayContaining([
        "LICENSE",
        "THIRD-PARTY-LICENSES.md",
        "scripts/generate-license-data.mjs",
        "scripts/lib/license-*.mjs",
        "scripts/lib/changelog-inline-html.mjs",
        "packages/plugin-build/src/sources.mjs",
        "scripts/lib/dev-local.mjs",
      ]),
    );
  });

  it("caches the artifact as its output", () => {
    expect(task.outputs).toEqual([LICENSE_DATA_PATH]);
  });

  it.each(PLUGINS)("%s#build depends on it", (plugin) => {
    expect(turbo.tasks[`@iracedeck/${plugin}#build`]?.dependsOn).toContain(ROOT_TASK);
  });

  it.each(PLUGINS)("%s's watch script generates it before Rollup starts", (plugin) => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "packages", plugin, "package.json"), "utf-8"));
    const watch = pkg.scripts.watch;
    const generate = watch.indexOf("node ../../scripts/generate-license-data.mjs &&");

    expect(generate, watch).toBeGreaterThanOrEqual(0);
    expect(generate).toBeLessThan(watch.indexOf("rollup"));
  });
});

const GENERATOR_SETUP_TIMEOUT_MS = 60_000;

describe("generate-license-data.mjs", () => {
  let generated;
  let expected;
  let stdout;

  // A generator spawn, done once with its own timeout rather than inside a test (#1818).
  beforeAll(() => {
    const scratch = mkdtempSync(path.join(os.tmpdir(), "generate-license-data-"));
    try {
      const out = path.join(scratch, "license.json");
      stdout = execFileSync(
        process.execPath,
        [path.join(repoRoot, "scripts", "generate-license-data.mjs"), "--out", out],
        {
          cwd: repoRoot,
          encoding: "utf-8",
        },
      );
      generated = readFileSync(out, "utf-8");
      expected = serializeLicenseData(buildLicenseDataFromSources());
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  }, GENERATOR_SETUP_TIMEOUT_MS);

  it("writes the License pane data to --out", () => {
    expect(generated).toBe(expected);
  });

  it("prints a one-line summary", () => {
    expect(stdout.trim().split("\n")).toHaveLength(1);
    expect(stdout).toMatch(
      /^Generated .*license\.json — license: \d+ lines, notices: \d+ heading, \d+ paragraph, \d+ table, \d+ pre/,
    );
  });
});
