/**
 * Nothing loads `@resvg/resvg-js` at module scope (#1694, spec Decision 5).
 *
 * resvg's `js-binding.js` rethrows a failed `.node` load at its own module
 * scope, so any value import of it — in any package the plugin bundles — makes
 * a blocked binary (Windows Smart App Control, an application control policy)
 * throw while the plugin's import graph evaluates, before the plugin can log
 * or raise a banner. The one sanctioned load is the lazy `createRequire` in
 * `packages/rasterizer/src/index.ts`, which reports a failure as a status.
 *
 * The scan over-approximates on raw text: a non-test workspace source that so
 * much as names the package fails, unless it is one of the two files allowed
 * to (the rasterizer's loader, and plugin-build's externals list, which names
 * it without loading it). In the rasterizer's file, the only `from
 * "@resvg/resvg-js"` it may hold is `import type`. A new legitimate mention is
 * a reviewed addition to `ALLOWED`, never a wider pattern. The positive
 * controls plant each import shape in a temporary directory (never under
 * `packages/`, the pnpm workspace) and see it reported.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "..");
const PACKAGE = "@resvg/resvg-js";
const SOURCE_EXTENSIONS = new Set([".ts", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
const SKIPPED_DIRS = new Set(["node_modules", "dist", "build", ".turbo"]);

/** The files allowed to name the package, relative to the repo root with forward slashes. */
const ALLOWED = new Set(["packages/rasterizer/src/index.ts", "packages/plugin-build/src/externals.mjs"]);

/** The loader file, which may hold a type-only import and nothing else of the `from` shape. */
const LOADER = "packages/rasterizer/src/index.ts";

/** A test file by name: `*.test.*` or `*.spec.*`, which vitest runs and the plugin never bundles. */
function isTestFile(file) {
  return /\.(test|spec)\.[cm]?[jt]s$/.test(file);
}

/** Every non-test source file under `dir/src`, recursively. */
function sourceFiles(dir) {
  const out = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) walk(path.join(current, entry.name));
      } else if (SOURCE_EXTENSIONS.has(path.extname(entry.name)) && !isTestFile(entry.name)) {
        out.push(path.join(current, entry.name));
      }
    }
  };

  walk(dir);

  return out;
}

/** Every `packages/<name>/src` source file, as repo-relative forward-slash paths. */
function workspaceSources(root) {
  const packagesDir = path.join(root, "packages");

  return readdirSync(packagesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const src = path.join(packagesDir, entry.name, "src");

      try {
        return sourceFiles(src);
      } catch {
        return [];
      }
    })
    .map((file) => path.relative(root, file).split(path.sep).join("/"));
}

/** `from "@resvg/resvg-js"` statements that are not `import type`, in one file's text. */
function valueFromStatements(text) {
  const statements = [...text.matchAll(/\b(import|export)\b([^;]*?)\bfrom\s*["']@resvg\/resvg-js["']/g)];

  return statements.filter(([, , clause]) => !/^\s*type\b/.test(clause)).map(([statement]) => statement);
}

/**
 * The violations among `files` (repo-relative), read under `root`: a file that
 * names the package and is not allowed to, and in the loader any value `from`.
 */
function findResvgLoads(root, files) {
  const violations = [];

  for (const file of files) {
    const text = readFileSync(path.join(root, file), "utf8");

    if (!text.includes(PACKAGE)) continue;

    if (!ALLOWED.has(file)) {
      violations.push(`${file}: names ${PACKAGE}; only the rasterizer's lazy loader may load it`);
    } else if (file === LOADER) {
      for (const statement of valueFromStatements(text)) violations.push(`${file}: value import \`${statement}\``);
    }
  }

  return violations;
}

describe("no module-scope load of @resvg/resvg-js (#1694)", () => {
  let files = [];
  let violations = [];

  beforeAll(() => {
    files = workspaceSources(ROOT);
    violations = findResvgLoads(ROOT, files);
  }, 60_000);

  it("scans the workspace, the loader and plugin-build's externals included", () => {
    expect(files).toContain(LOADER);
    expect(files).toContain("packages/plugin-build/src/externals.mjs");
    expect(files.length).toBeGreaterThan(100);
  });

  it("finds no source but the loader that loads it, and no value import in the loader", () => {
    expect(violations).toEqual([]);
  });

  it("keeps the loader's type-only import legal", () => {
    expect(valueFromStatements('import type { Resvg } from "@resvg/resvg-js";')).toEqual([]);
  });
});

describe("the scan's positive controls", () => {
  let root = "";

  beforeAll(() => {
    root = mkdtempSync(path.join(tmpdir(), "resvg-lazy-load-"));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  /** Plant `text` at `relative` under the temporary root and scan just that file. */
  function scan(relative, text) {
    const full = path.join(root, relative);

    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);

    return findResvgLoads(root, [relative]);
  }

  it.each([
    ["a named import", 'import { renderAsync } from "@resvg/resvg-js";'],
    ["a namespace import", "import * as resvg from '@resvg/resvg-js';"],
    ["a bare import", 'import "@resvg/resvg-js";'],
    ["a re-export", 'export { Resvg } from "@resvg/resvg-js";'],
    ["a require", 'const r = require("@resvg/resvg-js");'],
    ["a dynamic import", 'const r = await import("@resvg/resvg-js");'],
  ])("reports %s in any other package", (_name, text) => {
    expect(scan("packages/deck-core/src/probe.ts", text)).toHaveLength(1);
  });

  it("reports a value import in the loader itself, beside a type import", () => {
    const text = 'import type { Resvg } from "@resvg/resvg-js";\nimport { renderAsync } from "@resvg/resvg-js";\n';

    expect(scan(LOADER, text)).toEqual([`${LOADER}: value import \`import { renderAsync } from "@resvg/resvg-js"\``]);
  });

  it("allows the loader's type import and createRequire call", () => {
    const text =
      'export type M = typeof import("@resvg/resvg-js");\nconst m = createRequire(import.meta.url)("@resvg/resvg-js");\n';

    expect(scan(LOADER, text)).toEqual([]);
  });
});
