// The composition root may not reach a simulator package, nor what is written
// for iRacing above one (#2293): what a sim brings arrives in the PluginProduct
// it is handed. The ESLint rule is the guard, and this test proves it fires, in
// a test file too, and in an .mts, .mjs or .astro file as well as a .ts one, so
// deleting or narrowing the rule goes red.
//
// The rule sees import and export declarations only, so the second half reads
// every source of the package, tests included, for the other ways to name one:
// an import(), an `import("…")` type, a require and a `vi.mock` or
// `vi.importActual`.
import { ESLint } from "eslint";
import { existsSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { describe, expect, it } from "vitest";

import { COMPOSITION_ROOT_REFUSED } from "../eslint.config.js";
import { moduleReferences, packageOf, trackedPackageSources } from "./lib/source-imports.mjs";

const RULE = "no-restricted-imports";
const TIMEOUT = 60_000;
const repoRoot = join(import.meta.dirname, "..");
const eslint = new ESLint({ cwd: repoRoot });

const BANNED = [
  "@iracedeck/deck-iracing",
  "@iracedeck/sim-events-iracing",
  "@iracedeck/iracing-sdk",
  "@iracedeck/iracing-native",
  "@iracedeck/replay-engine",
  "@iracedeck/race-engineer-wiring",
  "@iracedeck/iracing-actions",
  "@iracedeck/iracing-runtime",
];

async function lint(code, file) {
  const [result] = await eslint.lintText(code, { filePath: `packages/plugin-runtime/src/${file}` });

  return result.messages.filter((m) => m.ruleId === RULE).map((m) => m.message);
}

const REFUSED = [expect.stringMatching(/PluginProduct.*#2293/)];

describe("plugin-runtime sim boundary", () => {
  it("refuses every package it names here, and every other one that is not sim-neutral", () => {
    expect(COMPOSITION_ROOT_REFUSED).toEqual(
      expect.arrayContaining([...BANNED, "@iracedeck/scenario-harness", "@iracedeck/iracing-plugin-stream-deck"]),
    );
    expect(COMPOSITION_ROOT_REFUSED).not.toContain("@iracedeck/audio-scenarios");
  });

  it.each([...BANNED, ...BANNED.map((pkg) => `${pkg}/dist/index.js`), "@iracedeck/audio-scenarios/pit-crew"])(
    "refuses %s, in a source, in a test's types and in every other source extension",
    async (specifier) => {
      const value = `import { x } from "${specifier}";\nexport const y = x;\n`;

      expect(await lint(value, "phases/planted.ts")).toEqual(REFUSED);
      expect(
        await lint(`import type { X } from "${specifier}";\nexport type Y = X;\n`, "phases/planted.test.ts"),
      ).toEqual(REFUSED);
      expect(await lint(value, "planted.mts")).toEqual(REFUSED);
      expect(await lint(value, "planted.mjs")).toEqual(REFUSED);
      expect(await lint(`---\n${value}---\n\n<p>{y}</p>\n`, "planted.astro")).toEqual(REFUSED);
    },
    TIMEOUT,
  );

  it(
    "allows the scenario engine, whose root loads no sim",
    async () => {
      const code =
        'import { getScenarioEngine } from "@iracedeck/audio-scenarios";\nexport const y = getScenarioEngine;\n';

      expect(await lint(code, "planted.ts")).toEqual([]);
    },
    TIMEOUT,
  );
});

/** The modules `source` names in any form, a Vitest mock's included. */
function named(source) {
  return [
    ...moduleReferences(source).map(({ specifier }) => specifier),
    ...[...source.matchAll(/\bvi\s*\.\s*\w+\s*(?:<[^()]*>)?\(\s*(?:import\(\s*)?["'`]([^"'`]+)["'`]/g)].map(
      ([, name]) => name,
    ),
  ];
}

const isRefused = (specifier) =>
  COMPOSITION_ROOT_REFUSED.includes(packageOf(specifier)) || specifier.startsWith("@iracedeck/audio-scenarios/");

/** Each refused module `file` names, as a failure to print. */
const refusedIn = (file, source) =>
  [...new Set(named(source).filter(isRefused))].map((name) => `${file} names ${name}`);

const SCENARIOS = "packages/audio-scenarios/src/index.ts";
const readSource = (file) => {
  const path = join(repoRoot, file);

  return existsSync(path) ? readFileSync(path, "utf-8") : undefined;
};

/** `entry` and every file it reaches by a relative path, in any form, a type's included. */
function filesBehind(entry, read) {
  const files = [entry];

  // The list grows while it is walked.
  for (const file of files) {
    for (const specifier of named(read(file)).filter((name) => name.startsWith("."))) {
      const target = posix.join(posix.dirname(file), specifier).replace(/\.js$/, ".ts");

      if (read(target) === undefined) throw new Error(`${file} names ${specifier}, which is no file`);

      if (!files.includes(target)) files.push(target);
    }
  }

  return files;
}

describe("plugin-runtime names no sim package in a form lint can't see (#2293)", () => {
  const sources = trackedPackageSources(repoRoot).filter((file) => file.startsWith("packages/plugin-runtime/"));

  it("finds none in any source, tests included", () => {
    expect(sources.length).toBeGreaterThan(60);
    expect(sources).toContain("packages/plugin-runtime/src/start-plugin.test.ts");
    expect(sources.flatMap((file) => refusedIn(file, readFileSync(join(repoRoot, file), "utf-8")))).toEqual([]);
  });

  // plugin-runtime may take types from the scenario engine's root, so neither
  // that root nor a file it takes from, for a type or a value, may name a sim.
  it("finds none behind the root of audio-scenarios, the one package it may import that is not sim-neutral", () => {
    const files = filesBehind(SCENARIOS, readSource);

    expect(files.length).toBeGreaterThan(5);
    expect(files.flatMap((file) => refusedIn(file, readSource(file)))).toEqual([]);
    expect(files.filter((file) => file.includes("pit-crew"))).toEqual([]);
  });

  it("follows a type passed on through a file of the package", () => {
    const planted = {
      "a/index.ts": 'export type { Flags } from "./sdk-types.js";',
      "a/sdk-types.ts": 'export type { Flags } from "@iracedeck/iracing-sdk";',
    };
    const files = filesBehind("a/index.ts", (file) => planted[file]);

    expect(files).toEqual(["a/index.ts", "a/sdk-types.ts"]);
    expect(files.flatMap((file) => refusedIn(file, planted[file]))).toEqual([
      "a/sdk-types.ts names @iracedeck/iracing-sdk",
    ]);
    expect(() => filesBehind("a/index.ts", (file) => (file === "a/index.ts" ? planted[file] : undefined))).toThrow(
      "a/index.ts names ./sdk-types.js, which is no file",
    );
  });

  it.each([
    'const sdk = await import("@iracedeck/iracing-sdk");',
    'type F = import("@iracedeck/iracing-sdk").Flags;',
    'vi.mock("@iracedeck/deck-iracing", () => ({}));',
    'vi.mock(import("@iracedeck/deck-iracing"), () => ({}));',
    'const real = await vi.importActual<Record<string, unknown>>("@iracedeck/iracing-actions");',
    'vi.doMock("@iracedeck/audio-scenarios/pit-crew", () => ({}));',
  ])("finds %s", (source) => {
    expect(refusedIn("planted.test.ts", source)).toHaveLength(1);
  });

  it("passes a mock of the scenario engine and of a sim-neutral package", () => {
    const source = 'vi.mock("@iracedeck/audio-scenarios", f);\nvi.mock("@iracedeck/deck-core", f);\n';

    expect(refusedIn("planted.test.ts", source)).toEqual([]);
  });
});
