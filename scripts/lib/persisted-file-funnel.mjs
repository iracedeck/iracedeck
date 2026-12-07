/**
 * The scanner behind `scripts/persisted-file-funnel.test.mjs` (#1741): every
 * place a consumer of `@iracedeck/persisted-file` reaches the file-moving and
 * file-copying calls of `node:fs` itself instead of through the leaf's
 * primitives. Design record:
 * docs/superpowers/specs/2026-11-29-issue-1741-shared-persisted-file-primitives.md,
 * decision 6.
 *
 * Which packages are held is derived, never hand-kept: every workspace package
 * (`packages/*`, the one glob `pnpm-workspace.yaml` names) whose `package.json`
 * lists the leaf in `dependencies`, `devDependencies` or `peerDependencies`,
 * the leaf itself excepted. Of each, the non-test script sources under its
 * `src/` are read — the extensions and test files of
 * `scripts/lib/member-use-scan.mjs`, which the deck image and settings write
 * funnels scan by (`.ts`, `.mts`, `.mjs`; a test file is `<name>.<kind>.<ext>`
 * by `eslint.config.js`'s `tests()` kinds), so the guards agree on what a test
 * file is and `member-use-scan.test.mjs`'s check against `eslint.config.js`
 * covers them all. The import scanner below is this guard's own.
 *
 * A source is read with TypeScript's parser, syntax only, so a mention in a
 * comment or a string is never a use. Under the specifiers {@link FS_SPECIFIERS}
 * a refused use is:
 *
 * - a named import of one of {@link REFUSED_NAMES}, aliased or not
 *   (`import { rename as mv } from "node:fs/promises"`), unless it is
 *   type-only (`import type { … }`, `import { type … }`);
 * - a namespace or default import (`import * as fs`, `import fs`, and
 *   `import { default as fs }`, shape `default`), which reach every one of
 *   them, unless type-only;
 * - a dynamic `import("node:fs")` or a `require("node:fs")`, and TypeScript's
 *   `import fs = require("node:fs")`;
 * - any other call whose first argument is a held specifier (shape `call`):
 *   `createRequire(import.meta.url)("node:fs")`,
 *   `process.getBuiltinModule("node:fs")`, `module.require("node:fs")`,
 *   `globalThis.require("node:fs")`. This over-approximates on purpose: the
 *   ways to load a module by a call cannot be listed, and no call in a store has
 *   a reason to pass a `fs` specifier;
 * - a re-export of a refused name, of `default`, of everything
 *   (`export * from`) or of the module as a namespace (`export * as fs from`),
 *   which hands a refused call to any file of the package by way of a local
 *   module.
 *
 * Not a use: a side-effect import (`import "node:fs"`), which binds nothing; a
 * type position (`typeof import("node:fs")`); a call whose first argument is
 * another literal (`foo("node:path")`); and a specifier the parser cannot
 * read (`import(name)`), which no syntax check can follow. A literal specifier
 * is read through the wrappers that leave its value unchanged (parentheses,
 * `as`, `satisfies`, `!`), and a template literal without substitutions is one.
 *
 * An exemption names a file and the refused names it may import, each by a
 * plain named import; any other use in that file — another name, a namespace,
 * default or dynamic import, a `require`, another call or a re-export, even one
 * bound to an exempt name — is refused as anywhere else.
 *
 * The guard refuses only moving and copying a file: a consumer that writes its
 * store file in place (`writeFile`, `writeFileSync`, `open`) rather than
 * through the leaf is not caught, because reads and other writes are legitimate
 * and a ban on a name cannot tell them apart.
 */
import { existsSync, globSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

import { isTestFile, SCRIPT_EXTENSIONS } from "./member-use-scan.mjs";

/** The package whose primitives every consumer goes through. */
export const LEAF_PACKAGE = "@iracedeck/persisted-file";

/** The module specifiers the guard holds. */
export const FS_SPECIFIERS = Object.freeze(["node:fs", "node:fs/promises", "fs", "fs/promises"]);

/** The `node:fs` exports that move or copy a file, and `promises`, which reaches the async ones. */
export const REFUSED_NAMES = Object.freeze([
  "rename",
  "renameSync",
  "copyFile",
  "copyFileSync",
  "cp",
  "cpSync",
  "promises",
]);

/** The `package.json` fields an edge to the leaf may sit in. */
export const DEPENDENCY_FIELDS = Object.freeze(["dependencies", "devDependencies", "peerDependencies"]);

/**
 * The files allowed a refused import, repo-relative, each with the names it may
 * import (by a plain named import, nothing else) and the reason. An entry is
 * stale — and fails the guard — once its file no longer exists, is no longer a
 * scanned source, lists no name, or no longer imports one of its names. Adding
 * one, or a name to one, is a decision for the PO, never the fix for a red test.
 *
 * @type {Readonly<Record<string, Exemption>>}
 *
 * @typedef {{ names: readonly string[], reason: string }} Exemption
 */
export const EXEMPTIONS = Object.freeze({
  "packages/voice-packs/src/voice-pack-storage.ts": Object.freeze({
    names: Object.freeze(["rename"]),
    reason:
      "promotes a staged voice-pack directory and moves a superseded one to .trash: it moves installed content between directories rather than replacing a persisted file",
  }),
});

const SPECIFIERS = new Set(FS_SPECIFIERS);
const NAMES = new Set(REFUSED_NAMES);

/** The text of a string literal, looked through value-preserving wrappers, or null. */
function literalText(node) {
  let current = node;
  while (
    current &&
    (ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current))
  ) {
    current = current.expression;
  }
  if (!current) return null;
  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) return current.text;

  return null;
}

/** A held specifier named by `node`, or null. */
function heldSpecifier(node) {
  const text = literalText(node);

  return text !== null && SPECIFIERS.has(text) ? text : null;
}

/** The name an import or export specifier element names in the module (`rename` in `rename as mv`). */
function moduleName(element) {
  const name = element.propertyName ?? element.name;

  return ts.isIdentifier(name) ? name.text : ts.isStringLiteral(name) ? name.text : null;
}

function scriptKind(fileName) {
  return fileName.endsWith(".mjs") ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}

/**
 * The refused uses in one source.
 *
 * @param {string} fileName Used for the script kind (`.mjs` parses as JavaScript) and nothing else.
 * @param {string} text The source.
 * @returns {{ line: number, shape: Shape, name: string, specifier: string }[]}
 *   `line` is 1-based, at the refused name or call, so a multi-line import reports the line of the name.
 *
 * @typedef {"named" | "namespace" | "default" | "dynamic-import" | "require" | "call" | "re-export"} Shape
 */
export function scanSource(fileName, text) {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const uses = [];
  const record = (at, shape, name, specifier) => {
    const line = sourceFile.getLineAndCharacterOfPosition(at.getStart(sourceFile)).line + 1;
    uses.push({ line, shape, name, specifier });
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const specifier = heldSpecifier(node.moduleSpecifier);
      const clause = node.importClause;
      if (specifier !== null && clause && !clause.isTypeOnly) {
        if (clause.name) record(clause.name, "default", clause.name.text, specifier);
        const bindings = clause.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) {
          record(bindings.name, "namespace", bindings.name.text, specifier);
        } else if (bindings && ts.isNamedImports(bindings)) {
          for (const element of bindings.elements) {
            const name = moduleName(element);
            if (element.isTypeOnly || name === null) continue;
            if (name === "default") {
              // `{ default as fs }` binds the whole module, as `import fs from` does.
              record(element.propertyName ?? element.name, "default", element.name.text, specifier);
            } else if (NAMES.has(name)) {
              record(element.propertyName ?? element.name, "named", name, specifier);
            }
          }
        }
      }
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && !node.isTypeOnly) {
      const specifier = heldSpecifier(node.moduleSpecifier);
      if (specifier !== null) {
        const clause = node.exportClause;
        if (!clause) {
          record(node, "re-export", "*", specifier);
        } else if (ts.isNamespaceExport(clause)) {
          record(clause.name, "re-export", "*", specifier);
        } else {
          for (const element of clause.elements) {
            const name = moduleName(element);
            if (!element.isTypeOnly && name !== null && (name === "default" || NAMES.has(name))) {
              record(element.propertyName ?? element.name, "re-export", name, specifier);
            }
          }
        }
      }
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const specifier = heldSpecifier(node.moduleReference.expression);
      if (specifier !== null) record(node.name, "require", node.name.text, specifier);
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const specifier = heldSpecifier(node.arguments[0]);
      if (specifier !== null) {
        if (callee.kind === ts.SyntaxKind.ImportKeyword) {
          record(callee, "dynamic-import", "import()", specifier);
        } else if (ts.isIdentifier(callee) && callee.text === "require") {
          record(callee, "require", "require()", specifier);
        } else {
          // Any other callee: reported at the specifier, named by the callee's text.
          const calleeText = callee.getText(sourceFile).replace(/\s+/g, " ");
          record(node.arguments[0], "call", `${calleeText}()`, specifier);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return uses;
}

/**
 * The workspace packages under `<root>/packages/*`, each with its directory
 * (repo-relative), its name and whether it takes an edge to the leaf.
 *
 * @param {string} root
 * @returns {{ dir: string, name: string, guarded: boolean }[]}
 */
export function workspacePackages(root) {
  return globSync("packages/*/package.json", { cwd: root })
    .map((file) => file.split(path.sep).join("/"))
    .sort()
    .map((file) => {
      const manifest = JSON.parse(readFileSync(path.join(root, file), "utf-8"));
      const dependsOnLeaf = DEPENDENCY_FIELDS.some((field) => Object.hasOwn(manifest[field] ?? {}, LEAF_PACKAGE));

      return {
        dir: path.posix.dirname(file),
        name: manifest.name,
        guarded: manifest.name !== LEAF_PACKAGE && dependsOnLeaf,
      };
    });
}

/**
 * The non-test script sources under `<packageDir>/src`, repo-relative with `/`
 * separators, sorted. Read from the file system rather than from git, so an
 * untracked file is held too and a planted tree needs no repository.
 *
 * @param {string} root
 * @param {string} packageDir Repo-relative.
 * @returns {string[]}
 */
export function packageSources(root, packageDir) {
  const patterns = SCRIPT_EXTENSIONS.map((extension) => `${packageDir}/src/**/*.${extension}`);

  return globSync(patterns, { cwd: root })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => !isTestFile(file))
    .sort();
}

/**
 * Every refused use in the leaf's consumers under `root`.
 *
 * @param {string} root
 * @param {Readonly<Record<string, Exemption>>} [exemptions] File (repo-relative) to exemption; {@link EXEMPTIONS} by default.
 * @returns {{
 *   guarded: string[],
 *   scanned: number,
 *   refused: Use[],
 *   exempted: Use[],
 *   stale: { file: string, why: string }[],
 * }} `guarded` lists the held packages' names; `exempted` the named imports an exemption lists.
 *
 * @typedef {{ file: string, line: number, shape: Shape, name: string, specifier: string }} Use
 */
export function findPersistedFileUses(root, exemptions = EXEMPTIONS) {
  const guardedPackages = workspacePackages(root).filter((pkg) => pkg.guarded);
  const files = guardedPackages.flatMap((pkg) => packageSources(root, pkg.dir));
  const scannedFiles = new Set(files);
  const refused = [];
  const exempted = [];
  for (const file of files) {
    const names = Object.hasOwn(exemptions, file) ? exemptions[file].names : [];
    for (const use of scanSource(file, readFileSync(path.join(root, file), "utf-8"))) {
      const exempt = use.shape === "named" && names.includes(use.name);
      (exempt ? exempted : refused).push({ file, ...use });
    }
  }

  const stale = [];
  for (const file of Object.keys(exemptions).sort()) {
    const { names } = exemptions[file];
    if (!existsSync(path.join(root, file))) {
      stale.push({ file, why: "the file does not exist" });
    } else if (!scannedFiles.has(file)) {
      stale.push({ file, why: "the file is not a scanned source of a package that depends on the leaf" });
    } else if (names.length === 0) {
      stale.push({ file, why: "the entry lists no name" });
    } else {
      for (const name of names) {
        if (!exempted.some((use) => use.file === file && use.name === name)) {
          stale.push({ file, why: `the file makes no named import of ${name}` });
        }
      }
    }
  }

  return { guarded: guardedPackages.map((pkg) => pkg.name), scanned: files.length, refused, exempted, stale };
}

/** `file:line shape name from "specifier"`. */
export function formatUse({ file, line, shape, name, specifier }) {
  return `${file}:${line} ${shape} ${name} from "${specifier}"`;
}

/**
 * The package globs `pnpm-workspace.yaml` names under `packages:`, read
 * line by line (the file's `packages:` list is a plain block sequence).
 *
 * @param {string} text The file's content.
 * @returns {string[]}
 */
export function workspaceGlobs(text) {
  const globs = [];
  let inPackages = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^packages:\s*$/.test(line)) {
      inPackages = true;
      continue;
    }
    if (!inPackages) continue;
    const item = line.match(/^\s+-\s+["']?([^"'#]+?)["']?\s*(#.*)?$/);
    if (item) globs.push(item[1]);
    else if (/^\S/.test(line)) break;
  }

  return globs;
}
