/**
 * Every consumer of `@iracedeck/persisted-file` moves and copies files through
 * its primitives, never through `node:fs` itself (#1741).
 *
 * A store that renames or copies a file itself is a copy of the leaf's
 * discipline that can drift from it — the shape #1741 removed from the
 * settings, replay and track stores. So every non-test source of every
 * workspace package that lists the leaf in `dependencies`, `devDependencies` or
 * `peerDependencies` (the leaf itself excepted) is read, and a named import of
 * `rename`, `renameSync`, `copyFile`, `copyFileSync`, `cp`, `cpSync` or
 * `promises`, a namespace or default import (`{ default as fs }` included), a
 * dynamic `import()`, a `require` or any other call (`createRequire(…)(…)`,
 * `process.getBuiltinModule(…)`) given `node:fs`, `node:fs/promises`, `fs` or
 * `fs/promises`, or a re-export of any of them, fails,
 * naming file and line. The held set is derived from the manifests, so a new
 * store is held the day it takes the edge. Design record:
 * docs/superpowers/specs/2026-11-29-issue-1741-shared-persisted-file-primitives.md,
 * decision 6.
 *
 * The scanner, the one exemption (a file, the names it may import, and why) are in
 * `scripts/lib/persisted-file-funnel.mjs`. The positive controls plant packages
 * in a temporary directory with their own `package.json` files (never under
 * `packages/`, which is the pnpm workspace), as `deck-image-funnel.test.mjs`
 * does: one source per refused shape under each specifier, reported exactly
 * once; the same shapes in a test file of each kind, in a package that does not
 * depend on the leaf, in the leaf itself and outside `src/`, not reported; the
 * allowed and type-only forms, not reported; an exempt file's other names and
 * shapes, reported; and stale exemption entries, failing.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  EXEMPTIONS,
  findPersistedFileUses,
  formatUse,
  FS_SPECIFIERS,
  LEAF_PACKAGE,
  REFUSED_NAMES,
  scanSource,
  workspaceGlobs,
} from "./lib/persisted-file-funnel.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

const CONSUMER = "packages/consumer-deps";

/** A directory-safe slug per specifier: `node:fs/promises` → `node-fs-promises`. */
const slug = (specifier) => specifier.replace(/[:/]/g, "-");

/**
 * One planted source per refused shape and specifier, each with exactly one
 * use, its expected report and the line it is on (line 1 is a comment, so a
 * scanner reporting the start of the file or the statement is caught).
 */
function refusedShapes(specifier) {
  const shapes = {};
  for (const name of REFUSED_NAMES) {
    shapes[`named-${name}.ts`] = {
      text: `// a named import\nimport {\n  readFileSync,\n  ${name},\n} from "${specifier}";\nvoid readFileSync;\n`,
      use: { line: 4, shape: "named", name, specifier },
    };
    shapes[`aliased-${name}.mts`] = {
      text: `// an aliased import\nimport { ${name} as moved } from "${specifier}";\nvoid moved;\n`,
      use: { line: 2, shape: "named", name, specifier },
    };
    shapes[`re-export-${name}.ts`] = {
      text: `// a re-export\nexport { ${name} as moved } from "${specifier}";\n`,
      use: { line: 2, shape: "re-export", name, specifier },
    };
  }
  Object.assign(shapes, {
    "namespace.ts": {
      text: `// a namespace import\nimport * as fs from "${specifier}";\nvoid fs;\n`,
      use: { line: 2, shape: "namespace", name: "fs", specifier },
    },
    "default.mjs": {
      text: `// a default import\nimport fs from "${specifier}";\nvoid fs;\n`,
      use: { line: 2, shape: "default", name: "fs", specifier },
    },
    "dynamic-import.mjs": {
      text: `// a dynamic import\nexport async function load() {\n  return import("${specifier}");\n}\n`,
      use: { line: 3, shape: "dynamic-import", name: "import()", specifier },
    },
    "dynamic-import-wrapped.ts": {
      text: `// a literal behind \`as const\`\nexport const load = () =>\n  import(("${specifier}" as const));\n`,
      use: { line: 3, shape: "dynamic-import", name: "import()", specifier },
    },
    "require.ts": {
      text: `// a require\ndeclare const require: (id: string) => unknown;\nexport const fs = require(\`${specifier}\`);\n`,
      use: { line: 3, shape: "require", name: "require()", specifier },
    },
    "import-equals.ts": {
      text: `// TypeScript's import-require\nimport fs = require("${specifier}");\nvoid fs;\n`,
      use: { line: 2, shape: "require", name: "fs", specifier },
    },
    "re-export-star.ts": {
      text: `// a re-export of everything\nexport * from "${specifier}";\n`,
      use: { line: 2, shape: "re-export", name: "*", specifier },
    },
    "re-export-namespace.mjs": {
      text: `// a re-export as a namespace\nexport * as fs from "${specifier}";\n`,
      use: { line: 2, shape: "re-export", name: "*", specifier },
    },
    "default-named.ts": {
      text: `// default by name binds the whole module\nimport { default as fs } from "${specifier}";\nvoid fs;\n`,
      use: { line: 2, shape: "default", name: "fs", specifier },
    },
    "re-export-default.mjs": {
      text: `// a re-export of default\nexport { default as fs } from "${specifier}";\n`,
      use: { line: 2, shape: "re-export", name: "default", specifier },
    },
    "create-require.mjs": {
      text: `// createRequire\nimport { createRequire } from "node:module";\nexport const fs = createRequire(import.meta.url)(\n  "${specifier}",\n);\n`,
      use: { line: 4, shape: "call", name: "createRequire(import.meta.url)()", specifier },
    },
    "get-builtin-module.ts": {
      text: `// process.getBuiltinModule\nexport const fs = process.getBuiltinModule("${specifier}");\n`,
      use: { line: 2, shape: "call", name: "process.getBuiltinModule()", specifier },
    },
    "module-require.ts": {
      text: `// module.require\ndeclare const module: { require(id: string): unknown };\nexport const fs = module.require("${specifier}");\n`,
      use: { line: 3, shape: "call", name: "module.require()", specifier },
    },
    "global-require.mjs": {
      text: `// globalThis.require\nexport const fs = globalThis.require(("${specifier}"));\n`,
      use: { line: 2, shape: "call", name: "globalThis.require()", specifier },
    },
  });

  return shapes;
}

/** Several refused shapes in one TypeScript source. */
const ALL_SHAPES = [
  "// every shape at once",
  'import fsDefault, { rename as mv } from "node:fs/promises";',
  'import * as fsNs from "fs";',
  'import legacy = require("fs/promises");',
  'export { copyFile } from "node:fs";',
  "export async function go() {",
  '  await import("fs");',
  '  return [fsDefault, mv, fsNs, legacy, require("node:fs")];',
  "}",
  "",
].join("\n");
const ALL_SHAPES_COUNT = 7;

/** The same without the TypeScript-only import-require, for a `.mjs` file. */
const ALL_SHAPES_MJS = ALL_SHAPES.replace('import legacy = require("fs/promises");\n', "").replace("legacy, ", "");
const ALL_SHAPES_MJS_COUNT = 6;

/** Allowed names, type-only forms, mentions and other modules: none of this is reported. */
const ALLOWED = `// rename, require("node:fs") and import("fs") in a comment
import { readFileSync, type Stats } from "node:fs";
import type * as fsTypes from "node:fs";
import type fsDefault from "node:fs/promises";
import { type rename, type copyFile as cf } from "node:fs/promises";
import type { cpSync } from "fs";
import "node:fs";
import { rename as viaLocal } from "./local-fs";
import { copyFile } from "node:path";
import { promises } from "fs-extra";
export type { promises as p } from "fs";
export { readFile } from "node:fs/promises";
export type Fs = typeof import("node:fs");
export type Mixed = Stats | typeof fsTypes | typeof fsDefault | rename | cf | cpSync;
export const label = 'require("node:fs")';
export const load = (name: string) => import(name);
export const req = (name: string) => require(name);
export const other = () => require("fs-extra");
declare function foo(id: string, other?: string): unknown;
export const path = foo("node:path");
export const second = foo("node:path", "node:fs");
export const used = [readFileSync, viaLocal, copyFile, promises];
`;

/** A test file of each kind and extension: not scanned. */
const TEST_FILES = ["shapes.test.ts", "shapes.test-support.ts", "shapes.test-util.mts", "shapes.test.mjs"];

/** An exempt file: its named import of rename is exempt, its copyFile and its re-export of rename are not. */
const EXEMPT = `// only the named import of rename is exempt
import { rename, copyFile } from "node:fs/promises";
export { rename as moved } from "node:fs/promises";
export const used = [rename, copyFile];
`;

/** Shapes that bind an exempt name without a named import of it (parsed, never compiled). */
const EXEMPT_BOUND = `// none of these is a named import of rename
import rename from "fs";
import * as rename from "node:fs";
import rename = require("fs/promises");
export * as rename from "node:fs";
import { copyFile as rename } from "node:fs/promises";
import { default as rename } from "node:fs";
export { default as rename } from "fs";
export const viaCall = process.getBuiltinModule("node:fs").rename;
`;

/** The exemption map the planted runs use: one valid entry and every kind of stale one. */
const PLANTED_EXEMPTIONS = {
  [`${CONSUMER}/src/exempt.ts`]: { names: ["rename"], reason: "a planted exemption" },
  [`${CONSUMER}/src/exempt-name-gone.ts`]: {
    names: ["rename", "copyFileSync"],
    reason: "one listed name the file no longer imports",
  },
  [`${CONSUMER}/src/exempt-bound.ts`]: { names: ["rename"], reason: "the name bound by other shapes" },
  [`${CONSUMER}/src/exempt-empty.ts`]: { names: [], reason: "an entry that lists no name" },
  [`${CONSUMER}/src/missing.ts`]: { names: ["rename"], reason: "a file that does not exist" },
  [`${CONSUMER}/src/clean.ts`]: { names: ["rename"], reason: "a file that makes no refused import" },
  [`${CONSUMER}/src/shapes.test.ts`]: { names: ["rename"], reason: "a test file, which is not scanned" },
  "packages/bystander/src/shapes.ts": {
    names: ["rename"],
    reason: "a file of a package that does not depend on the leaf",
  },
};

let fixtureRoot;
let planted;

function plant(relative, text) {
  const file = path.join(fixtureRoot, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function plantManifest(dir, manifest) {
  plant(`${dir}/package.json`, `${JSON.stringify(manifest, null, 2)}\n`);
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
  fixtureRoot = mkdtempSync(path.join(tmpdir(), "persisted-file-funnel-"));
  const leafEdge = { [LEAF_PACKAGE]: "workspace:*" };

  plantManifest(CONSUMER, { name: "@demo/consumer-deps", dependencies: leafEdge });
  for (const specifier of FS_SPECIFIERS) {
    for (const [name, { text }] of Object.entries(refusedShapes(specifier))) {
      plant(`${CONSUMER}/src/${slug(specifier)}/${name}`, text);
    }
  }
  plant(`${CONSUMER}/src/allowed.ts`, ALLOWED);
  plant(`${CONSUMER}/src/exempt.ts`, EXEMPT);
  plant(
    `${CONSUMER}/src/exempt-name-gone.ts`,
    '// copyFileSync was dropped\nimport { rename } from "node:fs/promises";\nvoid rename;\n',
  );
  plant(`${CONSUMER}/src/exempt-bound.ts`, EXEMPT_BOUND);
  plant(
    `${CONSUMER}/src/exempt-empty.ts`,
    '// an entry with no name\nimport { rename } from "node:fs";\nvoid rename;\n',
  );
  plant(`${CONSUMER}/src/clean.ts`, 'import { readFileSync } from "node:fs";\nvoid readFileSync;\n');
  plant(`${CONSUMER}/src/shapes.support.ts`, ALL_SHAPES);
  for (const name of TEST_FILES) plant(`${CONSUMER}/src/${name}`, name.endsWith(".mjs") ? ALL_SHAPES_MJS : ALL_SHAPES);
  plant(`${CONSUMER}/src/shapes.js`, ALL_SHAPES_MJS);
  plant(`${CONSUMER}/scripts/outside-src.mjs`, ALL_SHAPES_MJS);

  plantManifest("packages/consumer-dev", { name: "@demo/consumer-dev", devDependencies: leafEdge });
  plant("packages/consumer-dev/src/shapes.ts", ALL_SHAPES);
  plantManifest("packages/consumer-peer", { name: "@demo/consumer-peer", peerDependencies: leafEdge });
  plant("packages/consumer-peer/src/nested/shapes.mjs", ALL_SHAPES_MJS);

  // The leaf names an edge to itself, so its exception, not a missing edge, is what keeps it out.
  plantManifest("packages/persisted-file", { name: LEAF_PACKAGE, devDependencies: leafEdge });
  plant("packages/persisted-file/src/shapes.ts", ALL_SHAPES);
  // A near name, the leaf's name outside the three fields: not an edge.
  plantManifest("packages/bystander", {
    name: "@demo/bystander",
    description: LEAF_PACKAGE,
    dependencies: { [`${LEAF_PACKAGE}-utils`]: "1.0.0" },
    scripts: { build: LEAF_PACKAGE },
  });
  plant("packages/bystander/src/shapes.ts", ALL_SHAPES);
  // Not a workspace package: outside `packages/*`.
  plantManifest("tools/consumer", { name: "@demo/tools", dependencies: leafEdge });
  plant("tools/consumer/src/shapes.ts", ALL_SHAPES);

  planted = findPersistedFileUses(fixtureRoot, PLANTED_EXEMPTIONS);
});

afterAll(() => {
  if (fixtureRoot) rmSync(fixtureRoot, { recursive: true, force: true });
});

describe("persisted-file funnel guard — positive controls (planted packages)", () => {
  it("reports each refused shape under each specifier exactly once, at the line that names it", () => {
    const uses = byFile(planted.refused);
    let checked = 0;
    for (const specifier of FS_SPECIFIERS) {
      for (const [name, { use }] of Object.entries(refusedShapes(specifier))) {
        const file = `${CONSUMER}/src/${slug(specifier)}/${name}`;
        expect(uses.get(file), file).toEqual([use]);
        checked += 1;
      }
    }
    // 7 names × (named, aliased, re-export) + 14 other shapes, under each of the 4 specifiers.
    expect(checked).toBe((REFUSED_NAMES.length * 3 + 14) * FS_SPECIFIERS.length);
  });

  it("holds every package with the edge in dependencies, devDependencies or peerDependencies", () => {
    expect(planted.guarded.sort()).toEqual(["@demo/consumer-deps", "@demo/consumer-dev", "@demo/consumer-peer"]);
    const uses = byFile(planted.refused);
    expect(uses.get("packages/consumer-dev/src/shapes.ts")).toHaveLength(ALL_SHAPES_COUNT);
    expect(uses.get("packages/consumer-peer/src/nested/shapes.mjs")).toHaveLength(ALL_SHAPES_MJS_COUNT);
  });

  it("reports the shapes in a .support.ts file, which is not a test kind", () => {
    expect(byFile(planted.refused).get(`${CONSUMER}/src/shapes.support.ts`)).toHaveLength(ALL_SHAPES_COUNT);
  });

  it("does not scan a test file of any kind or extension", () => {
    const files = new Set([...planted.refused, ...planted.exempted].map((use) => use.file));
    for (const name of TEST_FILES) {
      expect(files.has(`${CONSUMER}/src/${name}`), name).toBe(false);
      // Skipped by name, not because the scanner misses its shapes.
      const text = name.endsWith(".mjs") ? ALL_SHAPES_MJS : ALL_SHAPES;
      expect(scanSource(name, text), name).toHaveLength(
        name.endsWith(".mjs") ? ALL_SHAPES_MJS_COUNT : ALL_SHAPES_COUNT,
      );
    }
  });

  it("does not scan the leaf, a package without the edge, a package outside packages/*, or a source outside src/", () => {
    const files = new Set([...planted.refused, ...planted.exempted].map((use) => use.file));
    for (const file of [
      "packages/persisted-file/src/shapes.ts",
      "packages/bystander/src/shapes.ts",
      "tools/consumer/src/shapes.ts",
      `${CONSUMER}/scripts/outside-src.mjs`,
      `${CONSUMER}/src/shapes.js`,
    ]) {
      expect(files.has(file), file).toBe(false);
    }
    expect(planted.guarded).not.toContain(LEAF_PACKAGE);
    expect(planted.guarded).not.toContain("@demo/bystander");
    expect(planted.guarded).not.toContain("@demo/tools");
  });

  it("does not report allowed names, type-only forms, mentions or other modules", () => {
    expect(scanSource("allowed.ts", ALLOWED)).toEqual([]);
    expect(planted.refused.filter((use) => use.file === `${CONSUMER}/src/allowed.ts`)).toEqual([]);
  });

  it("exempts only the named imports an entry lists, and reports the rest of the file", () => {
    const refused = byFile(planted.refused);
    const exempted = byFile(planted.exempted);
    const specifier = "node:fs/promises";
    expect(exempted.get(`${CONSUMER}/src/exempt.ts`)).toEqual([{ line: 2, shape: "named", name: "rename", specifier }]);
    expect(refused.get(`${CONSUMER}/src/exempt.ts`)).toEqual([
      { line: 2, shape: "named", name: "copyFile", specifier },
      { line: 3, shape: "re-export", name: "rename", specifier },
    ]);
    expect(exempted.get(`${CONSUMER}/src/exempt-name-gone.ts`)).toEqual([
      { line: 2, shape: "named", name: "rename", specifier },
    ]);
    expect(refused.get(`${CONSUMER}/src/exempt-name-gone.ts`)).toBeUndefined();
  });

  it("reports a shape that binds an exempt name without a named import of it", () => {
    expect(byFile(planted.exempted).get(`${CONSUMER}/src/exempt-bound.ts`)).toBeUndefined();
    expect(byFile(planted.refused).get(`${CONSUMER}/src/exempt-bound.ts`)).toEqual([
      { line: 2, shape: "default", name: "rename", specifier: "fs" },
      { line: 3, shape: "namespace", name: "rename", specifier: "node:fs" },
      { line: 4, shape: "require", name: "rename", specifier: "fs/promises" },
      { line: 5, shape: "re-export", name: "*", specifier: "node:fs" },
      { line: 6, shape: "named", name: "copyFile", specifier: "node:fs/promises" },
      { line: 7, shape: "default", name: "rename", specifier: "node:fs" },
      { line: 8, shape: "re-export", name: "default", specifier: "fs" },
      { line: 9, shape: "call", name: "process.getBuiltinModule()", specifier: "node:fs" },
    ]);
  });

  it("exempts nothing for an entry that lists no name", () => {
    expect(byFile(planted.refused).get(`${CONSUMER}/src/exempt-empty.ts`)).toEqual([
      { line: 2, shape: "named", name: "rename", specifier: "node:fs" },
    ]);
  });

  it("fails on every stale exemption entry, naming why", () => {
    expect(planted.stale).toEqual([
      {
        file: "packages/bystander/src/shapes.ts",
        why: "the file is not a scanned source of a package that depends on the leaf",
      },
      { file: `${CONSUMER}/src/clean.ts`, why: "the file makes no named import of rename" },
      { file: `${CONSUMER}/src/exempt-bound.ts`, why: "the file makes no named import of rename" },
      { file: `${CONSUMER}/src/exempt-empty.ts`, why: "the entry lists no name" },
      { file: `${CONSUMER}/src/exempt-name-gone.ts`, why: "the file makes no named import of copyFileSync" },
      { file: `${CONSUMER}/src/missing.ts`, why: "the file does not exist" },
      {
        file: `${CONSUMER}/src/shapes.test.ts`,
        why: "the file is not a scanned source of a package that depends on the leaf",
      },
    ]);
  });

  it("finds the repo's own exemption stale in a tree that lacks its file", () => {
    expect(findPersistedFileUses(fixtureRoot).stale).toEqual(
      Object.keys(EXEMPTIONS).map((file) => ({ file, why: "the file does not exist" })),
    );
  });

  it("formats a use as file:line shape name from specifier", () => {
    expect(planted.refused.map(formatUse)).toContain(
      `${CONSUMER}/src/node-fs-promises/named-rename.ts:4 named rename from "node:fs/promises"`,
    );
  });
});

describe("persisted-file funnel guard — the real tree", () => {
  /** The workspace is read and parsed once, with a timeout of its own (#1818). */
  let tree;
  beforeAll(() => {
    tree = findPersistedFileUses(ROOT);
  }, 60_000);

  it("derives the workspace the way pnpm-workspace.yaml declares it", () => {
    expect(workspaceGlobs(readFileSync(path.join(ROOT, "pnpm-workspace.yaml"), "utf-8"))).toEqual(["packages/*"]);
  });

  it("holds the leaf's consumers, so a scanner that reads nothing fails", () => {
    expect(tree.guarded).toEqual(
      expect.arrayContaining([
        "@iracedeck/replay-store",
        "@iracedeck/settings",
        "@iracedeck/track-store",
        "@iracedeck/voice-packs",
      ]),
    );
    expect(tree.guarded).not.toContain(LEAF_PACKAGE);
    expect(tree.scanned).toBeGreaterThan(10);
  });

  it("gives every exemption a reason and refused names only, and none is stale", () => {
    for (const [file, { names, reason }] of Object.entries(EXEMPTIONS)) {
      expect(reason.trim(), file).not.toBe("");
      expect(REFUSED_NAMES, file).toEqual(expect.arrayContaining([...names]));
    }
    expect(EXEMPTIONS["packages/voice-packs/src/voice-pack-storage.ts"].names).toEqual(["rename"]);
    expect(tree.stale).toEqual([]);
  });

  it("has no consumer that moves or copies a file through node:fs itself", () => {
    // Replace or move a persisted file through @iracedeck/persisted-file's primitives instead.
    expect(tree.refused.map(formatUse)).toEqual([]);
  });
});
