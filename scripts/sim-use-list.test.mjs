/**
 * Every file of the shared action and callout packages that uses iRacing
 * directly is listed by name (#2077), so a new one is a decision someone
 * wrote down rather than a habit. The lists and what counts as using iRacing
 * are in `scripts/lib/sim-use-list.mjs`.
 *
 * The planted cases run on sources held in memory, never on files under
 * `packages/`.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import {
  ADDED,
  EXISTING,
  HELD_PACKAGES,
  heldSources,
  IRACING_PACKAGES,
  LEFT,
  listProblems,
} from "./lib/sim-use-list.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("the files that use iRacing directly", () => {
  let sources;

  beforeAll(() => {
    sources = heldSources(ROOT);
  }, 60_000);

  it("reads sources in every held package", () => {
    for (const name of HELD_PACKAGES)
      expect(
        [...sources.keys()].some((file) => file.startsWith(`packages/${name}/src/`)),
        name,
      ).toBe(true);
  });

  it("are all listed, and every entry still holds", () => {
    expect(listProblems(sources, { existing: EXISTING, added: ADDED })).toEqual([]);
  });

  // Never update this hash: a new file goes in ADDED, with its reason, and one that leaves EXISTING goes in LEFT.
  // A hash and not a count, which one file could enter as another leaves, and which two PRs would both lower by one.
  it("only ever leave the list as it was made", () => {
    const made = [...Object.keys(EXISTING), ...LEFT].sort().join("\n");
    expect(createHash("sha256").update(made).digest("hex")).toBe(
      "06b251b4c229a951fffc345bd588bd5c3e4751f9b793c519ba4c9b5b085ee01b",
    );
  });
});

describe("the check itself", () => {
  const FILE = "packages/iracing-actions/src/actions/planted/planted.ts";
  const NONE = { existing: {}, added: {} };
  const problems = (text, lists = NONE, file = FILE) => listProblems(new Map([[file, text]]), lists);

  it("fails a new file that imports any of iRacing's packages, however it does", () => {
    for (const name of IRACING_PACKAGES)
      for (const text of [
        `import { x } from "${name}";`,
        `import type { X } from "${name}";`,
        `import { type X } from "${name}/sub";`,
        `export * from "${name}";`,
        `export * as sdk from "${name}";`,
        `const tick = /\`/;\nconst x = await import("${name}");`,
        `const x = await import("${name}");`,
        `let x: import("${name}").X;`,
      ])
        expect(problems(text), text).toEqual([expect.stringMatching(/planted\.ts uses iRacing directly and is not/)]);
  });

  it("leaves a sim-neutral file, a mention in a comment and a similar name alone", () => {
    for (const text of [
      `import { x } from "@iracedeck/track-data";`,
      `// import { x } from "@iracedeck/iracing-sdk";`,
      `import { x } from "@iracedeck/iracing-sdk-extras";`,
    ])
      expect(problems(text), text).toEqual([]);
  });

  it("does not read a test or its support", () => {
    for (const file of [FILE.replace(".ts", ".test.ts"), FILE.replace("planted.ts", "test-support/x.ts")])
      expect(problems(`import "@iracedeck/iracing-sdk";`, NONE, file), file).toEqual([]);
  });

  it("passes a file listed in either list, but not in both or without a reason", () => {
    const text = `import "@iracedeck/iracing-sdk";`;
    expect(problems(text, { existing: { [FILE]: "x" }, added: {} })).toEqual([]);
    expect(problems(text, { existing: {}, added: { [FILE]: "Black boxes are iRacing's own." } })).toEqual([]);
    expect(problems(text, { existing: {}, added: { [FILE]: " " } })).toEqual([
      expect.stringMatching(/in ADDED without a reason/),
    ]);
    expect(problems(text, { existing: { [FILE]: "" }, added: {} })).toEqual([
      expect.stringMatching(/in EXISTING without a reason/),
    ]);
    expect(problems(text, { existing: { [FILE]: "x" }, added: { [FILE]: "x" } })).toEqual([
      expect.stringMatching(/in both/),
    ]);
  });

  it("fails an entry whose file is gone or no longer uses iRacing", () => {
    for (const lists of [
      { existing: { [FILE]: "x" }, added: {} },
      { existing: {}, added: { [FILE]: "x" } },
    ]) {
      expect(problems("export {};", lists)).toEqual([expect.stringMatching(/no longer uses iRacing directly/)]);
      expect(listProblems(new Map(), lists)).toEqual([expect.stringMatching(/does not exist/)]);
    }
  });
});
