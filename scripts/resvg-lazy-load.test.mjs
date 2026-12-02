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
 * it without loading it). The loader is held to raw text the same way: with
 * its comments stripped and exactly the sanctioned forms removed — an `import
 * type` with a real binding after `type` (`{…}`, `* as X` or `X`, never
 * `import type from`, which is a value import of a default named `type`), the
 * type query `typeof import("@resvg/resvg-js")`, and ONE
 * `createRequire(import.meta.url)("@resvg/resvg-js")` call — any occurrence of
 * the package name left is a violation: a bare import, a module-scope `await
 * import`, a second `createRequire` call. That the one call runs lazily rather
 * than at module scope is not a text property; the rasterizer's own "loads
 * nothing on import" test holds it. A new legitimate mention is a reviewed
 * addition to `ALLOWED` or to the sanctioned forms, never a wider pattern. The
 * positive controls plant each shape in a temporary directory (never under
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

/** The loader file, which may name the package only in the sanctioned forms below. */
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

/**
 * Block and line comments, by raw regex. A `//` in a string hides the rest of
 * its line too: accepted, since this guards against an accident, not evasion.
 */
const COMMENTS = [/\/\*[\s\S]*?\*\//g, /\/\/.*$/gm];

/**
 * An `import type` with a real binding after `type`: `{…}`, `* as X`, or one
 * name that is not `from` and is not followed by a comma. `import type from
 * "…"` and `import type, {…} from "…"` are value imports and do not match.
 */
const SANCTIONED_TYPE_IMPORT =
  /\bimport\s+type\s+(?:\{[^}]*\}|\*\s*as\s+[A-Za-z_$][\w$]*|(?!from\b)[A-Za-z_$][\w$]*)\s+from\s*["']@resvg\/resvg-js["']/g;

/**
 * The type alias `type X = typeof import("@resvg/resvg-js")`, which loads
 * nothing. Anchored to `type X =`: the same words in an expression are a real
 * dynamic import, whose promise `typeof` then inspects.
 */
const SANCTIONED_TYPE_QUERY = /\btype\s+[A-Za-z_$][\w$]*\s*=\s*typeof\s+import\(\s*["']@resvg\/resvg-js["']\s*\)/g;

/** The one lazy load. Not global: only the first is sanctioned, so a second is left to report. */
const SANCTIONED_CREATE_REQUIRE = /\bcreateRequire\(\s*import\.meta\.url\s*\)\(\s*["']@resvg\/resvg-js["']\s*\)/;

/**
 * The loader's text after its comments and the sanctioned forms are removed,
 * as the trimmed lines that still name the package: each one a violation.
 */
function loaderViolations(text) {
  let rest = text;

  for (const comment of COMMENTS) rest = rest.replace(comment, " ");

  rest = rest
    .replace(SANCTIONED_TYPE_IMPORT, " ")
    .replace(SANCTIONED_TYPE_QUERY, " ")
    .replace(SANCTIONED_CREATE_REQUIRE, " ");

  return rest
    .split(/\r?\n/)
    .filter((line) => line.includes(PACKAGE))
    .map((line) => line.trim());
}

/**
 * The violations among `files` (repo-relative), read under `root`: a file that
 * names the package and is not allowed to, and in the loader any naming of it
 * outside the sanctioned forms.
 */
function findResvgLoads(root, files) {
  const violations = [];

  for (const file of files) {
    const text = readFileSync(path.join(root, file), "utf8");

    if (!text.includes(PACKAGE)) continue;

    if (!ALLOWED.has(file)) {
      violations.push(`${file}: names ${PACKAGE}; only the rasterizer's lazy loader may load it`);
    } else if (file === LOADER) {
      for (const line of loaderViolations(text)) {
        violations.push(`${file}: names ${PACKAGE} outside the sanctioned forms: \`${line}\``);
      }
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

  it("finds no source but the loader that loads it, and nothing outside the sanctioned forms in the loader", () => {
    expect(violations).toEqual([]);
  });

  it.each([
    ["named", 'import type { Resvg } from "@resvg/resvg-js";'],
    ["namespace", 'import type * as R from "@resvg/resvg-js";'],
    ["default", 'import type R from "@resvg/resvg-js";'],
  ])("keeps the loader's %s type-only import legal", (_name, text) => {
    expect(loaderViolations(text)).toEqual([]);
  });

  it("ignores the package's name in the loader's comments", () => {
    expect(loaderViolations('/** wraps @resvg/resvg-js */\n// import "@resvg/resvg-js";\n')).toEqual([]);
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

    expect(scan(LOADER, text)).toEqual([
      `${LOADER}: names ${PACKAGE} outside the sanctioned forms: \`import { renderAsync } from "@resvg/resvg-js";\``,
    ]);
  });

  /** The loader's own forms, beside which each planted shape must still be caught. */
  const SANCTIONED =
    'import type { Resvg } from "@resvg/resvg-js";\nexport type M = typeof import("@resvg/resvg-js");\nconst m = () => createRequire(import.meta.url)("@resvg/resvg-js");\n';

  it.each([
    ["a bare import", 'import "@resvg/resvg-js";'],
    ["a module-scope dynamic import", 'const r = await import("@resvg/resvg-js");'],
    ["`import type from`, a value import of a default named type", 'import type from "@resvg/resvg-js";'],
    ["`import type, {…} from`, a value import", 'import type, { Resvg } from "@resvg/resvg-js";'],
    ["`typeof import()` in an expression, a real import", 'const kind = typeof import("@resvg/resvg-js");'],
    ["a second createRequire call", 'const again = createRequire(import.meta.url)("@resvg/resvg-js");'],
    ["a require", 'const r = require("@resvg/resvg-js");'],
  ])("reports %s in the loader, beside its sanctioned forms", (_name, line) => {
    expect(scan(LOADER, `${SANCTIONED}${line}\n`)).toEqual([
      `${LOADER}: names ${PACKAGE} outside the sanctioned forms: \`${line}\``,
    ]);
  });

  it("allows the loader's type import, type query and one createRequire call", () => {
    expect(scan(LOADER, SANCTIONED)).toEqual([]);
  });
});
