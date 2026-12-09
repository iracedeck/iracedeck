/**
 * Every plugin-side settings write goes through the per-context record (#1794).
 *
 * `ContextSettings` (`packages/deck-core/src/context-settings.ts`) applies every
 * write onto the newest settings, so a write can neither revert a newer change
 * nor drop the `addedWithVersion` stamp; the deck adapters
 * (`packages/deck-adapter-*\/src/**`) implement `setSettings` and forward it to
 * their hosts. Any other non-test source that reaches a context's
 * `setSettings` — a call, an element access, a destructuring, or a "second
 * record" of its own that calls it — writes past the funnel, and this fails
 * naming file and line. `packages/pi-components` is scanned with no exemption.
 * Design record:
 * docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md,
 * §5. A second `ContextSettings` built from `@iracedeck/deck-core/testing` in
 * production code is refused by `testing-entries-test-only.test.mjs` instead.
 *
 * The guard landed (#1927, Work Item 1 of epic #1794) before the writers moved,
 * with a pending list of the writers still outside the funnel. WI 2 (#1928,
 * the lifecycle writers) and WI 3 (#1929, the dial gesture writers) moved
 * them all, and the list is gone: any use outside the allowed files fails.
 *
 * What a use is, what is a declaration instead, and which files are tests are
 * decided in `scripts/lib/member-use-scan.mjs`; the names, the allow-list and
 * the bypass report are in `scripts/lib/settings-write-funnel.mjs`. The
 * positive controls plant sources in a temporary directory (never under
 * `packages/`, which is the pnpm workspace), as `deck-image-funnel.test.mjs`
 * does, and feed the pure bypass report synthetic uses.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { formatUse, isTestFile, scanSource, SCRIPT_EXTENSIONS, TEST_KINDS } from "./lib/member-use-scan.mjs";
import {
  bypassProblems,
  findSettingsWriteBypasses,
  findSettingsWriteUses,
  FUNNEL_FILE,
  SETTINGS_WRITE_METHODS,
} from "./lib/settings-write-funnel.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

/**
 * One planted source per bypass shape, each with exactly one use: its shape
 * and the line it is on (line 1 is a comment, so a scanner that reports the
 * start of the file or of the statement is caught).
 */
const BYPASSES = {
  "call.ts": {
    text: "// a call\nexport async function write(ev: any) {\n  await ev.action\n    .setSettings({ ...ev.payload.settings });\n}\n",
    use: { line: 4, shape: "access" },
  },
  "element-access.ts": {
    text: '// an element access\nexport const write = (ev: any) => ev.action["setSettings"]({});\n',
    use: { line: 2, shape: "element-access" },
  },
  "element-access-template.mjs": {
    text: "// a template literal key\nexport const write = (action) => action[`setSettings`]({});\n",
    use: { line: 2, shape: "element-access" },
  },
  "destructuring.ts": {
    text: "// a destructuring\nexport function write(ev: any) {\n  const { setSettings } = ev.action;\n  return setSettings({});\n}\n",
    use: { line: 3, shape: "destructuring" },
  },
  "destructuring-parameter.ts": {
    text: "// a destructured parameter\nexport const write = ({ setSettings }: any) =>\n  setSettings({});\n",
    use: { line: 2, shape: "destructuring" },
  },
  "reflection.mjs": {
    text: '// a reflective read\nexport const write = (action) =>\n  Reflect.get(action, "setSettings").call(action, {});\n',
    use: { line: 3, shape: "reflection" },
  },
  "assignment.ts": {
    text: "// a wrapped method\nexport const wrap = (action: any) => {\n  action.setSettings = () => Promise.resolve();\n};\n",
    use: { line: 3, shape: "access" },
  },
  "second-record.ts": {
    text: [
      "// a second record of its own, writing past ContextSettings",
      "export class MyRecord {",
      "  private readonly latest = new Map<string, Record<string, unknown>>();",
      "  async write(action: { id: string; setSettings(s: object): Promise<void> }, patch: object) {",
      "    const next = { ...this.latest.get(action.id), ...patch };",
      "    this.latest.set(action.id, next);",
      "    await action.setSettings(next);",
      "  }",
      "}",
      "",
    ].join("\n"),
    use: { line: 7, shape: "access" },
  },
};

/** The four shapes §5 names, as one source: a call, an element access, a destructuring, a second record. */
const ALL_SHAPES = [
  "export async function go(ev: any) {",
  "  await ev.action.setSettings({});",
  '  await ev.action["setSettings"]({});',
  "  const { setSettings } = ev.action;",
  "  return setSettings;",
  "}",
  "export class Record2 {",
  "  write(action: any) { return action.setSettings({}); }",
  "}",
  "",
].join("\n");
const ALL_SHAPES_MJS = ALL_SHAPES.replace("ev: any", "ev").replace("action: any", "action");
const SHAPE_COUNT = 4;

/** Declarations and non-uses: none of this is reported. */
const DECLARATIONS = `// action.setSettings(x) in a comment is not a use
export interface IDeckActionContext {
  setSettings(settings: Record<string, unknown>): Promise<void>;
  readonly setSettingsLater?: unknown;
}
export type Writer = { setSettings: (s: object) => Promise<void> };
export class FakeContext {
  async setSettings(_settings: Record<string, unknown>): Promise<void> {}
}
export class FieldContext {
  setSettings = async (): Promise<void> => {};
}
export const double = {
  setSettings: async (): Promise<void> => {},
};
export const methodDouble = { async setSettings() {} };
const setSettings = 0;
export const shorthand = { setSettings };
export type SetFn = IDeckActionContext["setSettings"];
export type Picked = Pick<IDeckActionContext, "setSettings">;
declare const ctx: IDeckActionContext;
export type Of = typeof ctx.setSettings;
export const label = "setSettings";
export const frame = (cmd: string) => (cmd === "setSettings" ? { cmd: "setSettings" } : null);
export const dynamic = (a: any, name: string) => a[name] ?? Reflect.get(a, name);
export type Persist = ({ setSettings }: IDeckActionContext) => Promise<void>;
export function persist(action: { setSettings(settings: Record<string, unknown>): Promise<void> }): void {
  void action;
}
`;

/** A test file of each kind, one per extension: never scanned. */
const TEST_FILES = ["shapes.test.ts", "shapes.test-support.mts", "shapes.test-util.mjs"];

let fixtureRoot;

function plant(relative, text) {
  const file = path.join(fixtureRoot, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function usesIn(uses, file) {
  return uses.filter((use) => use.file === file).map(({ line, shape }) => ({ line, shape }));
}

const use = (file, line, shape = "access") => ({ file, line, name: "setSettings", shape });

beforeAll(() => {
  fixtureRoot = mkdtempSync(path.join(tmpdir(), "settings-write-funnel-"));
  for (const [name, { text }] of Object.entries(BYPASSES)) plant(`packages/demo/src/bypass/${name}`, text);
  plant("packages/demo/src/declarations.ts", DECLARATIONS);
  plant("packages/demo/src/shapes.support.ts", ALL_SHAPES);
  for (const name of TEST_FILES) {
    plant(`packages/demo/src/${name}`, name.endsWith(".mjs") ? ALL_SHAPES_MJS : ALL_SHAPES);
  }
  plant(FUNNEL_FILE, ALL_SHAPES);
  plant("packages/deck-core/src/base-action.ts", ALL_SHAPES);
  plant("packages/deck-adapter-demo/src/nested/adapter.ts", ALL_SHAPES);
  plant("packages/deck-adapter-demo/src/client.mjs", ALL_SHAPES_MJS);
  plant("packages/pi-components/src/components/form.ts", ALL_SHAPES);
  plant("packages/demo/test/outside-src.ts", ALL_SHAPES);
});

afterAll(() => {
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
});

describe("settings write funnel guard — positive controls (planted sources)", () => {
  it("reports each bypass shape exactly once, at the line that names the method", () => {
    const { bypasses } = findSettingsWriteUses(fixtureRoot);
    for (const [name, { use: expected }] of Object.entries(BYPASSES)) {
      expect(usesIn(bypasses, `packages/demo/src/bypass/${name}`), name).toEqual([expected]);
    }
  });

  it("reports a call, an element access, a destructuring and a second record in one file", () => {
    const { bypasses } = findSettingsWriteUses(fixtureRoot);
    expect(usesIn(bypasses, "packages/demo/src/shapes.support.ts")).toEqual([
      { line: 2, shape: "access" },
      { line: 3, shape: "element-access" },
      { line: 4, shape: "destructuring" },
      { line: 8, shape: "access" },
    ]);
  });

  it("scans pi-components with no exemption", () => {
    const { bypasses } = findSettingsWriteUses(fixtureRoot);
    expect(usesIn(bypasses, "packages/pi-components/src/components/form.ts")).toHaveLength(SHAPE_COUNT);
  });

  it("holds the allowance to context-settings.ts, not to deck-core", () => {
    const { bypasses } = findSettingsWriteUses(fixtureRoot);
    expect(usesIn(bypasses, "packages/deck-core/src/base-action.ts")).toHaveLength(SHAPE_COUNT);
  });

  it("does not report the same shapes in the funnel file or a deck adapter's sources", () => {
    const { bypasses, allowed } = findSettingsWriteUses(fixtureRoot);
    for (const file of [
      FUNNEL_FILE,
      "packages/deck-adapter-demo/src/nested/adapter.ts",
      "packages/deck-adapter-demo/src/client.mjs",
    ]) {
      expect(usesIn(bypasses, file), file).toEqual([]);
      expect(usesIn(allowed, file), file).toHaveLength(SHAPE_COUNT);
    }
  });

  it("does not scan a test file of any kind or extension", () => {
    const { files } = findSettingsWriteUses(fixtureRoot);
    for (const name of TEST_FILES) {
      expect(isTestFile(`packages/demo/src/${name}`), name).toBe(true);
      expect(files, name).not.toContain(`packages/demo/src/${name}`);
      // Skipped by name, not because the scanner misses its shapes.
      const text = name.endsWith(".mjs") ? ALL_SHAPES_MJS : ALL_SHAPES;
      expect(scanSource(name, text, SETTINGS_WRITE_METHODS), name).toHaveLength(SHAPE_COUNT);
    }
  });

  it("covers every test kind and every extension with a planted file", () => {
    const planted = TEST_FILES.map((name) => name.match(/\.([a-z-]+)\.([a-z]+)$/).slice(1));
    expect(new Set(planted.map(([kind]) => kind))).toEqual(new Set(TEST_KINDS));
    expect(new Set(planted.map(([, extension]) => extension))).toEqual(new Set(SCRIPT_EXTENSIONS));
  });

  it("does not report declarations: a class method or field, an interface member, an object-literal property", () => {
    const { bypasses, files } = findSettingsWriteUses(fixtureRoot);
    expect(files).toContain("packages/demo/src/declarations.ts");
    expect(usesIn(bypasses, "packages/demo/src/declarations.ts")).toEqual([]);
    // ...yet reports an access in a declaration's value.
    expect(
      scanSource("x.ts", "export const host = (ctx: any) => ({ setSettings: ctx.setSettings });\n", [
        ...SETTINGS_WRITE_METHODS,
      ]),
    ).toEqual([{ line: 1, name: "setSettings", shape: "access" }]);
  });

  it("reads only script sources under packages/*/src", () => {
    expect(findSettingsWriteUses(fixtureRoot).files).not.toContain("packages/demo/test/outside-src.ts");
  });

  it("formats a bypass as file:line name (shape)", () => {
    expect(findSettingsWriteBypasses(fixtureRoot)).toContain("packages/demo/src/bypass/call.ts:4 setSettings (access)");
  });

  it("fails the real tree's check on a tree with a planted writer (positive control)", () => {
    const problems = bypassProblems(findSettingsWriteUses(fixtureRoot).bypasses);
    expect(problems).toContainEqual(
      expect.stringContaining("packages/demo/src/bypass/call.ts: setSettings outside the funnel at line 4"),
    );
  });
});

describe("settings write funnel guard — the bypass report (synthetic uses)", () => {
  const A = "packages/iracing-actions/src/actions/a/a.ts";
  const B = "packages/iracing-actions/src/shared/b.ts";

  it("reports nothing when there is no bypass", () => {
    expect(bypassProblems([])).toEqual([]);
  });

  it("fails a use, naming the file, the line and what to do", () => {
    const problems = bypassProblems([use(A, 42)]);
    expect(problems).toEqual([expect.stringContaining(`${A}: setSettings outside the funnel at line 42 (access)`)]);
    expect(problems[0]).toContain("updateSettings, seedSettings or migrationUpdate");
    expect(problems[0]).toContain("SettingsWriter");
  });

  it("reports one line per file, sorted by file, with every line of it", () => {
    const problems = bypassProblems([use(B, 9), use(A, 10), use(B, 5, "destructuring")]);
    expect(problems.map((problem) => problem.split(":")[0])).toEqual([A, B]);
    expect(problems[1]).toContain("lines 9 (access), 5 (destructuring)");
  });
});

describe("settings write funnel guard — the real tree", () => {
  /** The tree is parsed once for every check below, with a timeout of its own (#1818). */
  let tree;
  beforeAll(() => {
    tree = findSettingsWriteUses(ROOT);
  }, 60_000);

  it("reads the tree, pi-components included, and finds the funnel's own write", () => {
    expect(tree.scanned).toBeGreaterThan(500);
    const packages = new Set(tree.files.map((file) => file.split("/")[1]));
    for (const name of ["pi-components", "deck-core", "iracing-actions", "deck-adapter-elgato"]) {
      expect(packages, name).toContain(name);
    }
    expect(tree.allowed.filter((found) => found.file === FUNNEL_FILE).length).toBeGreaterThan(0);
  });

  it("finds no setSettings in pi-components", () => {
    expect(tree.bypasses.filter((found) => found.file.startsWith("packages/pi-components/")).map(formatUse)).toEqual(
      [],
    );
  });

  it("has no setSettings outside the funnel and the deck adapters", () => {
    // Write through BaseAction's updateSettings / seedSettings / migrationUpdate, or a dial surface's SettingsWriter.
    expect(bypassProblems(tree.bypasses)).toEqual([]);
  });
});
