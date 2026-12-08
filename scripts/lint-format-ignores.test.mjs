import { ESLint } from "eslint";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import prettier from "prettier";
import { beforeAll, describe, expect, it } from "vitest";

// scripts/lint-format-ignores.test.mjs lives in scripts/, so the repo root is one up.
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");

// What the prettier CLI reads by default; the API reads nothing unless told.
// node-gyp's output roots are ignored through .gitignore alone.
const PRETTIER_IGNORE_FILES = [join(repoRoot, ".gitignore"), join(repoRoot, ".prettierignore")];

// The `build/` ignores exist for node-gyp's output, and must stay narrow enough
// that source living in a directory named `build/` is still linted and
// formatted. A bare `**/build/**` hid packages/audio-assets/src/build/ and
// packages/pi-components/src/build/ from both gates (#1125) with nothing red.
// Every tracked file is source by definition — the native output is gitignored.
const trackedUnderBuild = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf-8" })
  .split("\0")
  .filter((file) => /(^|\/)build\//.test(file));

// ESLint's isPathIgnored() also answers true for a file no config block's
// `files` matches, so only an extension eslint.config.js lints proves anything
// about the ignores. Prettier's answer depends on the path alone, so it checks
// every tracked file.
const LINTED = /\.(ts|mts|mjs|js|astro)$/;

// Paths node-gyp writes, which must stay ignored. They need not exist, and are
// `.ts` so the ESLint answer cannot come from the extension alone.
const NATIVE_OUTPUT = [
  "build/Release/obj/config.ts",
  "packages/iracing-native/build/Release/obj/iracing_native.ts",
  "packages/audio-native/build/Release/obj/audio_native.ts",
];

// The same kind of path outside a build/ root, which must NOT be ignored: the
// control that makes a `true` for NATIVE_OUTPUT come from the ignore pattern.
const OUTSIDE_BUILD = "packages/iracing-native/src/config.ts";

// Loading eslint.config.js (typescript-eslint, the Astro parser) and Prettier's
// ignore machinery is a one-time cold cost: about 0.7 s and 0.5 s alone, up to
// 2.6 s each inside a full `pnpm test`, and 9.3 s once under load (#1588),
// against vitest's 5 s per test. The walk over every tracked build/ file is
// whole-tree work too, and run inside an `it` it timed out under full-suite load
// (#1892). So each tool loads and answers every path once, in a hook of its own
// block under its own bound (#1818), and its tests only read the stored answers;
// a tool that fails to load fails only its own block.
const TOOL_TIMEOUT_MS = 60_000;

// Asks `isIgnored` about each repo-relative path, one at a time as the tools
// were always asked, and returns the answers keyed by that path.
async function ignoredAnswers(files, isIgnored) {
  const answers = new Map();

  for (const file of files) answers.set(file, await isIgnored(join(repoRoot, file)));

  return answers;
}

// The stored answer for `file`. A path the hook never asked about throws rather
// than reading as "not ignored", which would pass the build/ checks vacuously.
function answerFor(answers, file) {
  if (!answers.has(file)) throw new Error(`no stored answer for ${file}`);

  return answers.get(file);
}

describe("lint and format ignores", () => {
  // A discovery that finds nothing would pass every assertion below vacuously.
  it("finds tracked source under a build/ directory to check", () => {
    expect(trackedUnderBuild.filter((file) => LINTED.test(file)).length).toBeGreaterThan(0);
  });

  describe("ESLint", () => {
    const linted = trackedUnderBuild.filter((file) => LINTED.test(file));
    let answers;

    beforeAll(async () => {
      const eslint = new ESLint({ cwd: repoRoot });

      answers = await ignoredAnswers([OUTSIDE_BUILD, ...linted, ...NATIVE_OUTPUT], (path) =>
        eslint.isPathIgnored(path),
      );
    }, TOOL_TIMEOUT_MS);

    it("does not ignore a .ts path outside a build/ root", () => {
      expect(answerFor(answers, OUTSIDE_BUILD)).toBe(false);
    });

    it("does not ignore tracked source under a build/ directory", () => {
      expect(linted.filter((file) => answerFor(answers, file))).toEqual([]);
    });

    it("still ignores node-gyp's build output", () => {
      for (const file of NATIVE_OUTPUT) expect(answerFor(answers, file), file).toBe(true);
    });
  });

  describe("Prettier", () => {
    let answers;

    beforeAll(async () => {
      answers = await ignoredAnswers(
        [OUTSIDE_BUILD, ...trackedUnderBuild, ...NATIVE_OUTPUT],
        async (path) => (await prettier.getFileInfo(path, { ignorePath: PRETTIER_IGNORE_FILES })).ignored,
      );
    }, TOOL_TIMEOUT_MS);

    it("does not ignore a .ts path outside a build/ root", () => {
      expect(answerFor(answers, OUTSIDE_BUILD)).toBe(false);
    });

    it("does not ignore tracked source under a build/ directory", () => {
      expect(trackedUnderBuild.filter((file) => answerFor(answers, file))).toEqual([]);
    });

    it("still ignores node-gyp's build output", () => {
      for (const file of NATIVE_OUTPUT) expect(answerFor(answers, file), file).toBe(true);
    });
  });
});
