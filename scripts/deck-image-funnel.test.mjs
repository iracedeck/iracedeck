/**
 * Every dial frame and key image goes through `BaseAction`'s funnels (#1670).
 *
 * `packages/deck-core/src/base-action.ts` holds the two dial funnels
 * (`setDialImage`, `setDialNameCard`), the key funnel and the flag frames; the
 * deck adapters (`packages/deck-adapter-*\/src/**`) implement the context's
 * image methods and forward them to their hosts. Any other non-test source that
 * reaches `setDialCanvas`, `setImage` or `setFeedback` on a context draws past
 * the funnel, where the disconnected look (#1671) and the per-profile name-card
 * decision cannot reach it. This fails naming file and line for each such use.
 * `setImage` is held too: a name-card push is a `setImage`, and on a Mirabox
 * knob `setImage` draws the live screen. Design record:
 * docs/superpowers/specs/2026-11-09-issue-1670-dial-screen-funnel.md, §4.
 *
 * What a use is, what is a declaration instead, and which files are tests are
 * decided in `scripts/lib/deck-image-funnel.mjs`, whose pure `scanSource` other
 * guards reuse. The positive controls plant sources in a temporary directory
 * (never under `packages/`, which is the pnpm workspace), as
 * `deck-adapter-order-contract.test.mjs` does: one per bypass shape, reported
 * exactly once; the same shapes at an allowed path, in a test file of each kind
 * and extension, and as declarations, not reported; and a `.support.ts` file,
 * not a test kind, reported — so the test-file exemption is no wider than
 * `eslint.config.js`'s `tests()`.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  eslintTestShapes,
  findFunnelBypasses,
  findFunnelUses,
  formatUse,
  FUNNEL_FILE,
  isTestFile,
  scanSource,
  SCRIPT_EXTENSIONS,
  TEST_KINDS,
} from "./lib/deck-image-funnel.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

/**
 * One planted source per bypass shape, each with exactly one use: its name, its
 * shape and the line it is on (line 1 is a comment, so a scanner that reports
 * the start of the file or of the statement is caught).
 */
const BYPASSES = {
  "call.ts": {
    text: "// a call\nexport function draw(ctx: any) {\n  return ctx.action\n    .setDialCanvas({ svg: '' });\n}\n",
    use: { line: 4, name: "setDialCanvas", shape: "access" },
  },
  "reference.ts": {
    text: "// passed along\ndeclare function later(f: unknown): void;\nexport const go = (action: any) => later(action.setImage);\n",
    use: { line: 3, name: "setImage", shape: "access" },
  },
  "optional-call.mts": {
    text: "// optional chaining\nexport const go = (action: any) => action?.setFeedback?.({});\n",
    use: { line: 2, name: "setFeedback", shape: "access" },
  },
  "element-access.ts": {
    text: '// an element access\nexport const go = (action: any) => action["setFeedback"]({});\n',
    use: { line: 2, name: "setFeedback", shape: "element-access" },
  },
  "element-access-template.mjs": {
    text: "// a template literal key\nexport const go = (action) => action[`setImage`]('');\n",
    use: { line: 2, name: "setImage", shape: "element-access" },
  },
  "element-access-as-const.ts": {
    text: '// a literal key behind `as const`\nexport const go = (action: any) => action[("setDialCanvas" as const)]("");\n',
    use: { line: 2, name: "setDialCanvas", shape: "element-access" },
  },
  "element-access-satisfies.ts": {
    text: '// a literal key behind `satisfies` and `!`\nexport const go = (action: any) => action[("setImage" satisfies string)!]("");\n',
    use: { line: 2, name: "setImage", shape: "element-access" },
  },
  "destructuring-computed.ts": {
    text: '// a computed destructuring key\nexport function go(action: any) {\n  const { ["setFeedback" as const]: f } = action;\n  return f;\n}\n',
    use: { line: 3, name: "setFeedback", shape: "destructuring" },
  },
  "reflect-get.mjs": {
    text: '// a reflective read\nexport const go = (action) =>\n  Reflect.get(action, "setDialCanvas").call(action, "");\n',
    use: { line: 3, name: "setDialCanvas", shape: "reflection" },
  },
  "descriptor.ts": {
    text: "// a property descriptor\nexport const go = (proto: object) => Object.getOwnPropertyDescriptor(proto, `setImage`);\n",
    use: { line: 2, name: "setImage", shape: "reflection" },
  },
  "destructuring.ts": {
    text: "// a destructuring\nexport function go(action: any) {\n  const { setDialCanvas } = action;\n  return setDialCanvas;\n}\n",
    use: { line: 3, name: "setDialCanvas", shape: "destructuring" },
  },
  "destructuring-nested-renamed.ts": {
    text: "// nested and renamed\nexport function go(ev: any) {\n  const {\n    action: { setImage: s },\n  } = ev;\n  return s;\n}\n",
    use: { line: 4, name: "setImage", shape: "destructuring" },
  },
  "destructuring-quoted.ts": {
    text: '// a quoted key\nexport function go(action: any) {\n  const { "setFeedback": f } = action;\n  return f;\n}\n',
    use: { line: 3, name: "setFeedback", shape: "destructuring" },
  },
  "destructuring-parameter.ts": {
    text: "// a destructured parameter\nexport const go = ({ setDialCanvas }: any) =>\n  setDialCanvas;\n",
    use: { line: 2, name: "setDialCanvas", shape: "destructuring" },
  },
  "destructuring-assignment.mjs": {
    text: "// a destructuring assignment\nlet setImage;\nexport function go(action) {\n  ({ setImage } = action);\n  return setImage;\n}\n",
    use: { line: 4, name: "setImage", shape: "destructuring" },
  },
  "destructuring-assignment-nested.ts": {
    text: "// nested, with a default\nlet f: unknown;\nexport function go(ev: any) {\n  ({ action: { setFeedback: f } = {} } = ev);\n  return f;\n}\n",
    use: { line: 4, name: "setFeedback", shape: "destructuring" },
  },
  "destructuring-for-of.ts": {
    text: "// a for…of head\nlet setImage: unknown;\nexport function go(actions: any[]) {\n  for ({ setImage } of actions) void setImage;\n}\n",
    use: { line: 4, name: "setImage", shape: "destructuring" },
  },
};

/** The four shapes §4 names, as one source: a call, a reference passed along, an element access, a destructuring. */
const ALL_SHAPES = [
  "declare function later(f: unknown): void;",
  "export function go(action: any) {",
  "  action.setDialCanvas({});",
  "  later(action.setImage);",
  '  action["setFeedback"]({});',
  "  const { setImage } = action;",
  "  return setImage;",
  "}",
  "",
].join("\n");
const ALL_SHAPES_MJS = ALL_SHAPES.replace(
  "declare function later(f: unknown): void;",
  "const later = () => {};",
).replace("action: any", "action");

/** Declarations and non-uses: none of this is reported. */
const DECLARATIONS = `// setDialCanvas in a comment is not a use: action.setImage(x)
export interface DeckContext {
  setDialCanvas(canvas: unknown): Promise<void>;
  setImage: (image: string) => Promise<void>;
  readonly setFeedback?: unknown;
}
export class MockAdapter {
  setDialCanvas = (): void => {};
  async setImage(_image: string): Promise<void> {}
  get setFeedback(): unknown { return null; }
}
export const double = {
  setImage: (): void => {},
  setFeedback() {},
  "setDialCanvas": 1,
};
const setDialCanvas = 0;
export const shorthand = { setDialCanvas };
export type Image = DeckContext["setImage"];
export type Picked = Pick<DeckContext, "setDialCanvas" | "setFeedback">;
declare const ctx: DeckContext;
export type Of = typeof ctx.setImage;
export const label = "setImage";
export const other = (a: any, name: string) => a[name] ?? a.setImageLater ?? a["setimage"];
export const dynamic = (a: any, name: string) => Reflect.get(a, name) ?? Reflect.get(a, "setImageLater");
export function rest(source: object) {
  const { ...setImage } = source;
  let setFeedback: object;
  ({ ...setFeedback } = source);
  return [setImage, setFeedback];
}
export type Draw = ({ setImage }: DeckContext) => void;
export interface Painter {
  paint({ setDialCanvas }: DeckContext): void;
  new ({ setFeedback: f }: DeckContext): Painter;
}
export declare function overload({ setImage }: DeckContext): void;
export abstract class AbstractPainter {
  abstract paint({ setImage }: DeckContext): void;
}
`;

/** A test file of each kind, one per extension: exempt. */
const TEST_FILES = ["shapes.test-support.ts", "shapes.test-util.mts", "shapes.test.mjs"];

let fixtureRoot;

function plant(relative, text) {
  const file = path.join(fixtureRoot, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function byFile(uses) {
  const grouped = new Map();
  for (const { file, ...use } of uses) {
    if (!grouped.has(file)) grouped.set(file, []);
    grouped.get(file).push(use);
  }

  return grouped;
}

beforeAll(() => {
  fixtureRoot = mkdtempSync(path.join(tmpdir(), "deck-image-funnel-"));
  for (const [name, { text }] of Object.entries(BYPASSES)) plant(`packages/demo/src/bypass/${name}`, text);
  plant("packages/demo/src/declarations.ts", DECLARATIONS);
  plant("packages/demo/src/shapes.support.ts", ALL_SHAPES);
  plant("packages/demo/src/shapes.astro", `---\n${ALL_SHAPES}---\n`);
  plant("packages/demo/test/outside-src.ts", ALL_SHAPES);
  for (const name of TEST_FILES) {
    plant(`packages/demo/src/${name}`, name.endsWith(".mjs") ? ALL_SHAPES_MJS : ALL_SHAPES);
  }
  plant(FUNNEL_FILE, ALL_SHAPES);
  plant("packages/deck-core/src/dial-canvas.ts", ALL_SHAPES);
  plant("packages/deck-adapter-demo/src/nested/adapter.ts", ALL_SHAPES);
  plant("packages/deck-adapter-demo/src/client.mjs", ALL_SHAPES_MJS);
});

afterAll(() => {
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
});

describe("deck image funnel guard — positive controls (planted sources)", () => {
  it("reports each bypass shape exactly once, at the line that names the method", () => {
    const uses = byFile(findFunnelUses(fixtureRoot).bypasses);
    for (const [name, { use }] of Object.entries(BYPASSES)) {
      expect(uses.get(`packages/demo/src/bypass/${name}`), name).toEqual([use]);
    }
  });

  it("reports the four shapes in a .support.ts file, which is not a test kind", () => {
    const uses = byFile(findFunnelUses(fixtureRoot).bypasses);
    expect(uses.get("packages/demo/src/shapes.support.ts")).toEqual([
      { line: 3, name: "setDialCanvas", shape: "access" },
      { line: 4, name: "setImage", shape: "access" },
      { line: 5, name: "setFeedback", shape: "element-access" },
      { line: 6, name: "setImage", shape: "destructuring" },
    ]);
  });

  it("holds the allowance to the funnel file, not to deck-core", () => {
    const uses = byFile(findFunnelUses(fixtureRoot).bypasses);
    expect(uses.get("packages/deck-core/src/dial-canvas.ts")).toHaveLength(4);
  });

  it("does not report the same shapes in the funnel file or a deck adapter's sources", () => {
    const { bypasses, allowed } = findFunnelUses(fixtureRoot);
    const allowedFiles = [
      FUNNEL_FILE,
      "packages/deck-adapter-demo/src/nested/adapter.ts",
      "packages/deck-adapter-demo/src/client.mjs",
    ];
    for (const file of allowedFiles) {
      expect(
        bypasses.filter((use) => use.file === file),
        file,
      ).toEqual([]);
      expect(
        allowed.filter((use) => use.file === file),
        file,
      ).toHaveLength(4);
    }
  });

  it("does not scan a test file of any kind or extension", () => {
    expect(TEST_FILES.map((name) => `packages/demo/src/${name}`).every(isTestFile)).toBe(true);
    const files = new Set(
      [...findFunnelUses(fixtureRoot).bypasses, ...findFunnelUses(fixtureRoot).allowed].map((u) => u.file),
    );
    for (const name of TEST_FILES) expect(files.has(`packages/demo/src/${name}`), name).toBe(false);
    // A test file is skipped by name, not because the scanner misses its shapes.
    for (const name of TEST_FILES) {
      expect(scanSource(name, name.endsWith(".mjs") ? ALL_SHAPES_MJS : ALL_SHAPES), name).toHaveLength(4);
    }
  });

  it("covers every test kind and every extension with a planted file", () => {
    const planted = TEST_FILES.map((name) => name.match(/\.([a-z-]+)\.([a-z]+)$/).slice(1));
    expect(new Set(planted.map(([kind]) => kind))).toEqual(new Set(TEST_KINDS));
    expect(new Set(planted.map(([, extension]) => extension))).toEqual(new Set(SCRIPT_EXTENSIONS));
  });

  it("does not report declarations, type positions, comments, strings or other names", () => {
    expect(
      findFunnelUses(fixtureRoot).bypasses.filter((use) => use.file === "packages/demo/src/declarations.ts"),
    ).toEqual([]);
    // ...yet reports an access in a declaration's value.
    expect(scanSource("x.ts", "export const host = (ctx: any) => ({ setImage: ctx.setImage });\n")).toEqual([
      { line: 1, name: "setImage", shape: "access" },
    ]);
  });

  it("reports a destructured parameter of a function with a body, and an assignment to the method", () => {
    const text = [
      "export const draw = ({ setImage }: any) => setImage;",
      "export function paint({ setDialCanvas }: any) { return setDialCanvas; }",
      "export const wrap = (fake: any) => { fake.setFeedback = () => {}; };",
      "",
    ].join("\n");
    expect(scanSource("x.ts", text)).toEqual([
      { line: 1, name: "setImage", shape: "destructuring" },
      { line: 2, name: "setDialCanvas", shape: "destructuring" },
      { line: 3, name: "setFeedback", shape: "access" },
    ]);
  });

  it("reads only script sources under packages/*/src", () => {
    const files = new Set(findFunnelUses(fixtureRoot).bypasses.map((use) => use.file));
    expect(files.has("packages/demo/src/shapes.astro")).toBe(false);
    expect(files.has("packages/demo/test/outside-src.ts")).toBe(false);
  });

  it("formats a bypass as file:line name (shape)", () => {
    expect(findFunnelBypasses(fixtureRoot)).toContain("packages/demo/src/bypass/call.ts:4 setDialCanvas (access)");
  });
});

describe("deck image funnel guard — the real tree", () => {
  /**
   * The tree is parsed once for both checks below: a whole-tree parse takes
   * about a second at idle, and inside the full parallel suite it ran past
   * Vitest's 5 s test timeout, so it runs here with a timeout of its own.
   */
  let tree;
  beforeAll(() => {
    tree = findFunnelUses(ROOT);
  }, 60_000);

  it("mirrors the test-file kinds and extensions of eslint.config.js's tests()", () => {
    const shapes = eslintTestShapes(readFileSync(path.join(ROOT, "eslint.config.js"), "utf-8"));
    expect(shapes.extensions, "eslint.config.js's SCRIPT_EXTENSIONS").toEqual([...SCRIPT_EXTENSIONS]);
    expect(shapes.kinds, "the kinds eslint.config.js passes to tests()").toEqual([...TEST_KINDS].sort());
  });

  it("finds the funnel's own uses in base-action.ts, so a scanner that reads nothing fails", () => {
    const { scanned, allowed } = tree;
    expect(scanned).toBeGreaterThan(100);
    expect(allowed.filter((use) => use.file === FUNNEL_FILE).length).toBeGreaterThan(0);
  });

  it("has no use of setDialCanvas, setImage or setFeedback outside the funnel and the deck adapters", () => {
    // Draw a dial frame through the host's setDialImage / setDialNameCard, a key image through its key funnel.
    expect(tree.bypasses.map(formatUse)).toEqual([]);
  });
});
