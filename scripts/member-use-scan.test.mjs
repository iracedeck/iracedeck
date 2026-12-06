/**
 * The scanner the source guards share (`scripts/lib/member-use-scan.mjs`,
 * #1794): the drift test holding its test-file shapes to `eslint.config.js`'s
 * `tests()`, moved here from `deck-image-funnel.test.mjs`, and what the guards
 * cannot see from their own names — that `scanSource` reports only the names it
 * is given, refuses to scan for none, and that the shapes the image funnel pins
 * hold for any member name. Each guard's planted trees stay with the guard:
 * `deck-image-funnel.test.mjs`, `persisted-file-funnel.test.mjs` and
 * `settings-write-funnel.test.mjs`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  eslintTestShapes,
  formatUse,
  isTestFile,
  scanSource,
  SCRIPT_EXTENSIONS,
  TEST_KINDS,
} from "./lib/member-use-scan.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

describe("member-use-scan — the test-file shapes", () => {
  it("mirrors the test-file kinds and extensions of eslint.config.js's tests()", () => {
    const shapes = eslintTestShapes(readFileSync(path.join(ROOT, "eslint.config.js"), "utf-8"));
    expect(shapes.extensions, "eslint.config.js's SCRIPT_EXTENSIONS").toEqual([...SCRIPT_EXTENSIONS]);
    expect(shapes.kinds, "the kinds eslint.config.js passes to tests()").toEqual([...TEST_KINDS].sort());
  });

  it("reads a drifted config as drifted, so the mirror check can fail", () => {
    const config = [
      "const SCRIPT_EXTENSIONS = ['ts', 'mts', 'mjs', 'cts'];",
      "const tests = (stem, kinds) => kinds;",
      "export default [tests('src/**/*', ['test', 'spec']), tests('scripts/*', ['test-util'])];",
      "",
    ].join("\n");
    const shapes = eslintTestShapes(config);
    expect(shapes.extensions).toEqual(["ts", "mts", "mjs", "cts"]);
    expect(shapes.kinds).toEqual(["spec", "test", "test-util"]);
    expect(shapes.extensions).not.toEqual([...SCRIPT_EXTENSIONS]);
    expect(shapes.kinds).not.toEqual([...TEST_KINDS].sort());
  });

  it("classes exactly <name>.<kind>.<ext> as a test file", () => {
    for (const kind of TEST_KINDS) {
      for (const extension of SCRIPT_EXTENSIONS) {
        expect(isTestFile(`packages/demo/src/a.${kind}.${extension}`), `${kind}.${extension}`).toBe(true);
      }
    }
    for (const file of [
      "packages/demo/src/a.ts",
      "packages/demo/src/a.support.ts",
      "packages/demo/src/a.test.js",
      "packages/demo/src/a.test.tsx",
      "packages/demo/src/a.testing.ts",
      "packages/demo/src/test.ts",
      "packages/demo/src/a.test-support.d.ts.map",
    ]) {
      expect(isTestFile(file), file).toBe(false);
    }
  });
});

describe("member-use-scan — scanSource's names", () => {
  const text = [
    "export function go(ctx: any) {",
    "  ctx.setSettings({});",
    '  ctx["setTitle"]("");',
    "  const { setImage } = ctx;",
    "  return setImage;",
    "}",
    "",
  ].join("\n");

  it("reports only the names it is given, in source order", () => {
    expect(scanSource("x.ts", text, ["setSettings"])).toEqual([{ line: 2, name: "setSettings", shape: "access" }]);
    expect(scanSource("x.ts", text, new Set(["setImage", "setTitle"]))).toEqual([
      { line: 3, name: "setTitle", shape: "element-access" },
      { line: 4, name: "setImage", shape: "destructuring" },
    ]);
    expect(scanSource("x.ts", text, ["setFeedback"])).toEqual([]);
  });

  it("refuses to scan for no names, so a guard cannot pass by scanning for nothing", () => {
    expect(() => scanSource("x.ts", text)).toThrow(TypeError);
    expect(() => scanSource("x.ts", text, [])).toThrow(/empty/);
    expect(() => scanSource("x.ts", text, new Set())).toThrow(/empty/);
    expect(() => scanSource("x.ts", text, "setSettings")).toThrow(TypeError);
    expect(() => scanSource("x.ts", text, [""])).toThrow(/non-empty string/);
    expect(() => scanSource("x.ts", text, [42])).toThrow(/non-empty string/);
  });

  it("formats a use as file:line name (shape)", () => {
    expect(formatUse({ file: "packages/a/src/b.ts", line: 7, name: "setSettings", shape: "access" })).toBe(
      "packages/a/src/b.ts:7 setSettings (access)",
    );
  });
});
