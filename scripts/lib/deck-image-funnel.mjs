/**
 * The scanner behind `scripts/deck-image-funnel.test.mjs` (#1670): every place
 * a non-test source under `packages/*\/src` reaches a deck context's image
 * methods — `setDialCanvas`, `setImage` and `setFeedback` — and whether that
 * place is one of the files allowed to.
 *
 * Every dial frame and key image goes through `BaseAction`'s funnels in
 * `packages/deck-core/src/base-action.ts`, and the deck adapters
 * (`packages/deck-adapter-*\/src/**`) implement the methods and forward them to
 * their hosts; nothing else may call them. Design record:
 * docs/superpowers/specs/2026-11-09-issue-1670-dial-screen-funnel.md, §4.
 *
 * A source is read with TypeScript's parser, syntax only, so a mention in a
 * comment or a string is never a use and an access cannot hide behind
 * formatting. A use is:
 *
 * - a property access by one of the names, called or passed along
 *   (`ctx.action.setDialCanvas(…)`, `register(action.setImage)`,
 *   `super.setImage(…)`, `a?.setFeedback`), and also one assigned to
 *   (`fake.setImage = …`): an assignment can as well wrap or replace the
 *   context's method as implement it, and the guard errs to report;
 * - an element access with one of the names as a string literal
 *   (`action["setImage"]`, ``action[`setImage`]``);
 * - a destructuring binding of one of the names, at any depth and renamed or
 *   not (`const { setDialCanvas } = action`, `const { a: { setImage: s } } = x`,
 *   a destructured parameter), including destructuring assignment
 *   (`({ setImage } = action)`, `for ({ setImage } of actions)`).
 *
 * Not a use, by decision:
 *
 * - a declaration of the name: a class method or property (a mock adapter
 *   implements the methods), an interface or type member, and an object-literal
 *   property that is not a destructuring target (`{ setImage: … }`,
 *   `{ setImage() {} }`, `{ setImage }`). A literal that defines the method is an
 *   implementer, like a class that does — a hand-rolled adapter or double — and
 *   draws nothing itself; whatever its value READS is still scanned, so
 *   `{ setImage: ctx.setImage }` is reported for the access on the right;
 * - a name in a type position (`Ctx["setImage"]`, `typeof ctx.setImage`,
 *   `Pick<Ctx, "setImage">`), or destructured in a parameter of a signature
 *   with no body (`type Draw = ({ setImage }: Ctx) => void`, an interface
 *   method, an overload), which reaches nothing at runtime;
 * - a computed key the parser cannot read (`action[name]`,
 *   `Reflect.get(action, name)`), which no syntax check can follow. A key it
 *   CAN read is a use whatever wraps it: `action["setImage" as const]`, a
 *   computed destructuring key, and a literal second argument to `Reflect.get`,
 *   `Reflect.getOwnPropertyDescriptor` or `Object.getOwnPropertyDescriptor`
 *   (shape `reflection`).
 *
 * Which files are tests is decided by the same `<name>.<kind>.<ext>` shapes
 * `eslint.config.js`'s `tests()` builds; see {@link TEST_KINDS}.
 */
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/** The deck-context methods that put an image on a key or a dial. */
export const IMAGE_METHODS = Object.freeze(["setDialCanvas", "setImage", "setFeedback"]);

const NAMES = new Set(IMAGE_METHODS);

/**
 * The test-file kinds and script extensions of `eslint.config.js`'s `tests()`:
 * `SCRIPT_EXTENSIONS`, and the union of the kinds its call sites pass (`test`,
 * `test-support`, `test-util`). Copied, not imported: the config exports only
 * `SIM_NEUTRAL_PACKAGES` beside its default, and keeps the kinds as arguments
 * at three call sites rather than as one list. The guard reads the config's
 * syntax tree and fails when either drifts from these (`eslintTestShapes`), and
 * a planted file per kind and per extension pins the boundary.
 */
export const TEST_KINDS = Object.freeze(["test", "test-support", "test-util"]);

/** See {@link TEST_KINDS}. The script extensions scanned, and those a test file may have. */
export const SCRIPT_EXTENSIONS = Object.freeze(["ts", "mts", "mjs"]);

const TEST_FILE = new RegExp(`\\.(${TEST_KINDS.join("|")})\\.(${SCRIPT_EXTENSIONS.join("|")})$`);

/** The one deck-core file allowed: `BaseAction`'s key and dial funnels and the flag frames. */
export const FUNNEL_FILE = "packages/deck-core/src/base-action.ts";

const ADAPTER_SOURCE = /^packages\/deck-adapter-[^/]+\/src\//;

/** True when `file` (repo-relative, `/`-separated) is a test file by {@link TEST_KINDS}. */
export function isTestFile(file) {
  return TEST_FILE.test(file);
}

/** True when `file` (repo-relative, `/`-separated) may use the image methods. */
export function isAllowedFile(file) {
  return file === FUNNEL_FILE || ADAPTER_SOURCE.test(file);
}

/**
 * The text of a literal naming a property, or null when it is not one. The
 * wrappers that leave the value unchanged are looked through — parentheses,
 * `as`, `satisfies`, `!` and `<T>` — so `action["setImage" as const]` is read
 * as the literal it is.
 */
function literalName(node) {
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

/**
 * The reflective reads that take a property name as their second argument:
 * `Reflect.get(action, "setImage")`, `Reflect.getOwnPropertyDescriptor(…)` and
 * `Object.getOwnPropertyDescriptor(…)`.
 */
const REFLECTIVE_READS = new Set([
  "Reflect.get",
  "Reflect.getOwnPropertyDescriptor",
  "Object.getOwnPropertyDescriptor",
]);

/** `Reflect.get` for a `Reflect.get(…)` call's callee, or null for any other shape. */
function reflectiveReadName(callee) {
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression)) return null;
  const name = `${callee.expression.text}.${callee.name.text}`;

  return REFLECTIVE_READS.has(name) ? name : null;
}

/** The static name of a property name node (`a`, `"a"`, `["a"]`), or null. */
function propertyNameText(node) {
  if (!node) return null;
  if (ts.isIdentifier(node)) return node.text;
  if (ts.isComputedPropertyName(node)) return literalName(node.expression);

  return literalName(node);
}

/**
 * Whether an object or array literal is the target of a destructuring
 * assignment: the left of `=`, the head of a `for…of` / `for…in`, or an element
 * of such a target (through a property, a spread, or a default `= …`).
 */
function isAssignmentTarget(node) {
  const parent = node.parent;
  if (!parent) return false;
  if (ts.isBinaryExpression(parent)) {
    return parent.operatorToken.kind === ts.SyntaxKind.EqualsToken && parent.left === node;
  }
  if (ts.isForOfStatement(parent) || ts.isForInStatement(parent)) return parent.initializer === node;
  if (ts.isParenthesizedExpression(parent)) return isAssignmentTarget(parent);
  if (ts.isPropertyAssignment(parent)) {
    return parent.initializer === node && isAssignmentTarget(parent.parent);
  }
  if (ts.isSpreadElement(parent) || ts.isSpreadAssignment(parent)) return isAssignmentTarget(parent.parent);
  if (ts.isArrayLiteralExpression(parent)) return isAssignmentTarget(parent);

  return false;
}

/**
 * Whether a binding element sits in a parameter of a signature with no body —
 * a function type, an interface or type-literal method, a call or construct
 * signature, an overload, an abstract or `declare`d function — where the
 * pattern only describes a shape and reaches nothing at runtime.
 */
function inBodilessSignature(node) {
  let current = node.parent;
  while (
    current &&
    (ts.isObjectBindingPattern(current) || ts.isArrayBindingPattern(current) || ts.isBindingElement(current))
  ) {
    current = current.parent;
  }
  if (!current || !ts.isParameter(current)) return false;
  const signature = current.parent;
  if (!signature) return false;
  if (ts.isFunctionLike(signature) && "body" in signature) return signature.body === undefined;

  return ts.isFunctionLike(signature);
}

function scriptKind(fileName) {
  return fileName.endsWith(".mjs") || fileName.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS;
}

/**
 * Every use of an image method in one source, in source order. Pure.
 *
 * @param {string} fileName Used for the script kind (`.mjs` parses as JavaScript) and nothing else.
 * @param {string} text The source.
 * @returns {{ line: number, name: string, shape: "access" | "element-access" | "destructuring" | "reflection" }[]}
 *   `line` is 1-based, at the name itself, so a chain split across lines reports the line that names the method.
 */
export function scanSource(fileName, text) {
  const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKind(fileName));
  const uses = [];
  const record = (at, name, shape) => {
    if (!NAMES.has(name)) return;
    const line = sourceFile.getLineAndCharacterOfPosition(at.getStart(sourceFile)).line + 1;
    uses.push({ line, name, shape });
  };

  const visit = (node) => {
    if (ts.isPropertyAccessExpression(node)) {
      if (ts.isIdentifier(node.name)) record(node.name, node.name.text, "access");
    } else if (ts.isElementAccessExpression(node)) {
      const name = literalName(node.argumentExpression);
      if (name !== null) record(node.argumentExpression, name, "element-access");
    } else if (ts.isCallExpression(node) && reflectiveReadName(node.expression) !== null) {
      const key = node.arguments[1];
      const name = literalName(key);
      if (name !== null) record(key, name, "reflection");
    } else if (
      ts.isBindingElement(node) &&
      ts.isObjectBindingPattern(node.parent) &&
      !node.dotDotDotToken &&
      !inBodilessSignature(node)
    ) {
      // `{ setImage }` names it in `name`; `{ setImage: s }` and `{ "setImage": s }` in `propertyName`.
      // A rest element (`{ ...setImage }`) selects no property; its name is only the variable's.
      const key = node.propertyName ?? node.name;
      const name = propertyNameText(key);
      if (name !== null) record(key, name, "destructuring");
    } else if (ts.isObjectLiteralExpression(node) && isAssignmentTarget(node)) {
      for (const property of node.properties) {
        if (ts.isShorthandPropertyAssignment(property) || ts.isPropertyAssignment(property)) {
          const name = propertyNameText(property.name);
          if (name !== null) record(property.name, name, "destructuring");
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return uses;
}

/**
 * The non-test script sources under `<root>/packages/*\/src`, repo-relative with
 * `/` separators, sorted. Read from the file system rather than from git, so a
 * file not yet tracked is held too, and a planted fixture tree needs no repository.
 *
 * @param {string} root
 * @returns {string[]}
 */
export function scannedSources(root) {
  const patterns = SCRIPT_EXTENSIONS.map((extension) => `packages/*/src/**/*.${extension}`);

  return globSync(patterns, { cwd: root })
    .map((file) => file.split(path.sep).join("/"))
    .filter((file) => !isTestFile(file))
    .sort();
}

/**
 * Every use of an image method under `<root>/packages/*\/src`, split into the
 * ones outside the allowed files (`bypasses`) and the ones inside (`allowed`).
 *
 * @param {string} root
 * @returns {{ scanned: number, bypasses: Use[], allowed: Use[] }}
 *
 * @typedef {{ file: string, line: number, name: string, shape: string }} Use
 */
export function findFunnelUses(root) {
  const files = scannedSources(root);
  const bypasses = [];
  const allowed = [];
  for (const file of files) {
    const uses = scanSource(file, readFileSync(path.join(root, file), "utf-8"));
    const into = isAllowedFile(file) ? allowed : bypasses;
    for (const use of uses) into.push({ file, ...use });
  }

  return { scanned: files.length, bypasses, allowed };
}

/**
 * The uses outside the allowed files, as `file:line name (shape)`.
 *
 * @param {string} root
 * @returns {string[]}
 */
export function findFunnelBypasses(root) {
  return findFunnelUses(root).bypasses.map(formatUse);
}

/** `file:line name (shape)`. */
export function formatUse({ file, line, name, shape }) {
  return `${file}:${line} ${name} (${shape})`;
}

/**
 * The test-file shapes `eslint.config.js` declares, read from its syntax tree:
 * the `SCRIPT_EXTENSIONS` array, and every kind passed to a `tests(stem, kinds)`
 * call. What the guard compares {@link TEST_KINDS} and {@link SCRIPT_EXTENSIONS} to.
 *
 * @param {string} text The config's source.
 * @returns {{ extensions: string[] | null, kinds: string[] }}
 */
export function eslintTestShapes(text) {
  const sourceFile = ts.createSourceFile("eslint.config.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const strings = (node) =>
    node && ts.isArrayLiteralExpression(node) ? node.elements.map(literalName).filter((s) => s !== null) : null;
  let extensions = null;
  const kinds = new Set();
  const visit = (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "SCRIPT_EXTENSIONS" &&
      strings(node.initializer)
    ) {
      extensions = strings(node.initializer);
    }
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "tests") {
      for (const kind of strings(node.arguments[1]) ?? []) kinds.add(kind);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);

  return { extensions, kinds: [...kinds].sort() };
}
