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
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import {
  eslintTestShapes,
  findMemberUses,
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
    expect(shapes.unresolved, "tests() calls whose kinds cannot be read").toEqual([]);
  });

  it("reads a list it cannot resolve as unresolved, never as the literals it holds (#1927)", () => {
    const config = [
      "const EXTRA = ['ts'];",
      "const SCRIPT_EXTENSIONS = ['mts', ...EXTRA];",
      "const tests = (stem, kinds) => kinds;",
      "const extraKinds = ['spec'];",
      "export default [",
      "  tests('src/**/*', ['test', ...extraKinds]),",
      "  tests('lib/*', extraKinds),",
      "  tests('scripts/*', ['test-util']),",
      "];",
      "",
    ].join("\n");
    const shapes = eslintTestShapes(config);
    expect(shapes.extensions).toBeNull();
    expect(shapes.kinds).toEqual(["test-util"]);
    expect(shapes.unresolved).toEqual([
      "tests() at line 6: its kinds are not an inline array of string literals",
      "tests() at line 7: its kinds are not an inline array of string literals",
    ]);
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

describe("member-use-scan — shapes the guards share (#1927)", () => {
  it("reads a parenthesised reflective callee as the plain one", () => {
    const text = ['export const a = (ctx: any) => (Reflect.get)(ctx, "setSettings");', ""].join("\n");

    expect(scanSource("x.ts", text, ["setSettings"])).toEqual([{ line: 1, name: "setSettings", shape: "reflection" }]);
  });

  it("skips a directory named like a source and scans the files inside it", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "member-use-scan-"));
    try {
      mkdirSync(path.join(root, "packages/demo/src/fixtures.ts"), { recursive: true });
      writeFileSync(
        path.join(root, "packages/demo/src/fixtures.ts/inner.ts"),
        "export const f = (c: any) => c.setSettings;\n",
      );
      writeFileSync(path.join(root, "packages/demo/src/a.ts"), "export const a = 1;\n");

      const result = findMemberUses(root, ["setSettings"], () => false);

      expect(result.files).toEqual(["packages/demo/src/a.ts", "packages/demo/src/fixtures.ts/inner.ts"]);
      expect(result.bypasses.map(formatUse)).toEqual(["packages/demo/src/fixtures.ts/inner.ts:1 setSettings (access)"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
