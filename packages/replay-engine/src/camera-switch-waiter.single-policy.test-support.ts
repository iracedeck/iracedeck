/**
 * The scanner behind `camera-switch-waiter.single-policy.test.ts` (#1502):
 * where `iracing-actions` sends a camera switch, and whether each send runs
 * only inside a callback handed to the engine's camera-switch waiter
 * (`requestCameraSwitch`). It reads the sources with the TypeScript compiler,
 * so a comment, a string or a nested scope's binding of the same name is never
 * mistaken for one: one program over the files and TypeScript's own lib, their
 * imports of each other resolved (a package's stay unresolved), whose checker
 * resolves names everywhere and types only where the key taint below asks.
 *
 * **What counts as a camera send:**
 * - a method call on the camera command surface — `getCommands().camera`,
 *   `getSDK().commands.camera`, a `const` bound to either or to
 *   `getCommands()`, or `camera` destructured out of them — other than the
 *   state methods the caller names (flags on the camera, not a switch). The
 *   root call is `getCommands()` / `getSDK()` with no arguments, called bare
 *   under whatever name it is imported by, or as a member of anything: a
 *   namespace import (`di.getCommands()`) or any other object;
 * - a tap or hold of one of iRacing's camera key bindings (`tapBinding`,
 *   `holdBinding` or whatever names the caller passes), whose key is one of
 *   the camera binding names the caller passes, a `const` or a function's
 *   return worked out from one, or a parameter some caller of that function
 *   passes one in. Each call is followed to the functions the checker says it
 *   can run, not to every function of its name (#1846): an import, or a
 *   namespace import's member (`keys.nextKey()`), to the module it names,
 *   `x.f(…)` to the `f` of `x`'s type. Where that `f` is a class member that
 *   is not private, or a lib member (`Map.get`), the call also runs every
 *   scanned member of the name — a method, or the function a field or
 *   property holds by its name (`key = cameraKey`) — whose class or object
 *   literal can stand behind `x`'s type, by assignability: a subclass, a
 *   class that implements it or is merely shaped like it, a literal typed by
 *   it, a class extending `Map` behind a `Map` (so a plain `Map`'s `get` runs
 *   none), and, fail-safe, one in a class over a package's base the scan
 *   cannot see, or under type parameters. On a `this` a class member binds
 *   (a method, accessor, constructor, field initializer or static block, an
 *   arrow taking the `this` around it) it is the class's own and its
 *   subclasses' members on that side, static or instance, only: `this` is an
 *   instance of the class, or the class. A method or accessor whose name a
 *   file reads as a value (`Base.prototype.press`, `{ press: this.press }`,
 *   `const { press } = x`) may be borrowed by any object, so its `this` takes
 *   every function of the name. A `this` an explicit `this`
 *   parameter binds, or any other, is judged by its type like any receiver.
 *   On `super` it is the base's alone. Where the checker cannot say — a
 *   receiver typed `any`, an interface or type literal's signature (any
 *   object of the shape can stand behind it), an import from outside the
 *   files — it takes every function of the name, so that blind spot errs
 *   towards a send. A keystroke send names the chain its key came through
 *   ({@link CameraSend.source}). A tap inside a function
 *   itself named like a key sender (the dial's `tapBinding: (key) =>
 *   host.tapBinding(key)`) is that sender's plumbing, not a send of its own:
 *   the call that reaches it is the send;
 * - any other use of the camera surface, or of the commands or the SDK on the
 *   way to it, than a member read or a binding the scanner follows (passed as
 *   an argument, assigned, returned, destructured into its methods): an
 *   **escape**, always reported, since what happens to it next is out of
 *   sight.
 *
 * **What "through the waiter" means** — a send runs inside a waiter callback
 * when it is lexically inside one, or inside a named function every use of
 * which is, recursively:
 * - a waiter callback is the first argument of a call of the engine's
 *   waiter — a callee that resolves, by symbol, to `requestCameraSwitch`
 *   imported from `@iracedeck/replay-engine` (under any alias), or that name
 *   on a namespace import of it; a local function, a method or an import from
 *   anywhere else of the same name is not the waiter — or the argument a
 *   **wrapper** forwards to it: a named function one of
 *   whose parameters is passed straight to the waiter (Camera Controls'
 *   `requestSwitch(ask, what, send)`, Replay Control's
 *   `requestKeyCameraSwitch`), found to any depth of wrapping;
 * - a named function is a `function` declaration or a `const` holding an
 *   arrow or function expression (a binding, resolved by symbol, and for an
 *   exported one also every import of its name in another file), or a method,
 *   class field or object-literal property holding a function (a **member**,
 *   resolved by name across every file, since `io.switchToCarNumber(…)` names
 *   no declaration the binder can see). A member name shared with an
 *   unrelated member counts that member's uses too, so a collision makes the
 *   scan stricter, never laxer;
 * - a use is any reference to the function: a call, or the function passed
 *   or stored as a value. A use in a callback that is not a waiter callback
 *   (`.then(…)`, `setTimeout(…)`) counts where that callback is written. A use
 *   at module top level, in a constructor or in a class field's initializer
 *   is outside any waiter, and a function nothing uses is never through one.
 *   A function counts as inside only when a chain of uses reaches it from a
 *   waiter callback (the smallest fixpoint), so one used only from itself or
 *   from a cycle of its own (a self-recursive helper, a hook that calls its
 *   `super` hook) is outside.
 *
 * **The tap note (#1656).** Given a `tapNote`, it also holds every camera
 * key tap to calling that note with the same key before it on every path
 * through the same function body: iRacing's Next / Previous Car
 * bindings pick the car past the SDK's camera commands, so the director focus
 * those record must hear of each tap. The note is the function the caller
 * names, exported by the file it names, called bare under its own name or a
 * named import's alias, never a member or another function of the name. "Every
 * path" is read conservatively: the note is a statement of its own in a
 * statement list and the tap is in a later statement of the same list, so an
 * early return before the note passes and a note under a condition fails. A
 * loop that repeats the tap must repeat the note: one made once before the
 * loop fails (#1805). "The same key" is the same binding, not the same text
 * (#1805): a name is its declaration (a nested scope's own `const` of the
 * name is another key, a `const` holding a name is that name, an import's two
 * names are one), a member its object's binding and the member's name
 * (`KEYS.next`, `KEYS["next"]`, `KEYS[direction]`). A name assigned again
 * anywhere, an import from outside the scanned files nothing shows to be a
 * `const`, a member the same function body writes, and a key that is
 * neither (a call's result, a conditional, a member read off `this`) fail:
 * the scan cannot say the note and the tap read the same key, so a key held
 * on the action itself is read into a `const` first. A member written by another function
 * called in between, or read through a getter, is out of its sight.
 * Which call is the tap, and how a dial io is followed to its plumbing, is
 * in {@link CameraScan.keyTaps}.
 *
 * **What it cannot see**, by design: a key that flows through an anonymous
 * callback's parameter, an object's property or a destructured binding
 * (`const { key } = …`), a method borrowed by a path that never reads its
 * name as a member (`Reflect.apply` on a computed name,
 * `Object.getOwnPropertyDescriptor(Base.prototype, "press")`), whose `this`
 * stays the class's, and a camera surface reached by anything but a call
 * named `getCommands` or `getSDK` (bare, or as a member as above) — a function
 * value of either held under another name (`const get = di.getCommands;
 * get()`), or a computed member name. Every
 * other blind spot errs towards reporting a send, so the test goes red rather
 * than green.
 */
import { readFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import ts from "typescript";

import {
  createSourceFileCache,
  createVirtualProgram,
  hasModifier,
  isFunctionValue,
  lineOf,
  outermost,
  readProductionSources as readSources,
  unwrap,
} from "./ts-source-scan.test-support.js";

/** The engine's camera-switch waiter, as `iracing-actions` imports it. */
export const WAITER = "requestCameraSwitch";

/** The module the waiter is imported from: a call counts as the waiter only on an import of it from here. */
export const WAITER_MODULE = "@iracedeck/replay-engine";

/** What kind of camera send a {@link CameraSend} is. */
export type CameraSendKind = "command" | "keystroke" | "escape";

/** One camera send the scan found. */
export interface CameraSend {
  /** The file, relative to the scanned root, with `/` separators. */
  readonly file: string;
  readonly line: number;
  readonly kind: CameraSendKind;
  /** The camera method called, the key-sending call's text, or what the surface escapes into. */
  readonly detail: string;
  /** The nearest named function around the send, or `(top level)`; with the file, an exception's key. */
  readonly context: string;
  /** Whether the send runs only inside a waiter callback. */
  readonly inWaiter: boolean;
  /** For a send outside the waiter, the first use that kept it out. */
  readonly why?: string;
  /**
   * For a keystroke send, where its key became a camera key: the chain from
   * the camera key binding to the key sent, each step `<what> (<file>:<line>)`.
   */
  readonly source?: string;
}

/** What the scanner is told about the camera surface. */
export interface CameraScanOptions {
  /** The camera methods that set flags on the camera rather than switch it. */
  readonly stateMethods: ReadonlySet<string>;
  /** The calls that send a key binding (`tapBinding`, `holdBinding`). */
  readonly keySenders: ReadonlySet<string>;
  /** The names a camera key binding is reached by (`CAR_CYCLE_BINDING_KEYS`, `carCycleBindingKey`, …). */
  readonly cameraKeys: ReadonlySet<string>;
  /**
   * The call every camera key tap must make first, with the same key
   * (`noteCameraKeyTap`, #1656): its name and the scanned file that exports
   * it as a function (`shared/car-cycle-focus.ts`), or none to check nothing.
   * A call counts as the note only when it resolves to that export. See
   * {@link CameraScan.keyTaps} for the rule.
   */
  readonly tapNote?: { readonly name: string; readonly file: string };
  /**
   * The tsconfig the scanned sources compile with (`iracing-actions`'s): the
   * key-taint pass reads them against its lib, so it can tell a lib method
   * (`Map.get`, `Array.find`) from a scanned function of the same name, and
   * the lib cannot drift from the one they build against.
   */
  readonly libTsconfig: string;
}

/**
 * One tap of a camera key binding where the key leaves the scanned sources
 * for the action's own key sender, judged against {@link CameraScanOptions.tapNote}.
 */
export interface CameraKeyTap {
  readonly file: string;
  readonly line: number;
  /** The key-sending call's text. */
  readonly detail: string;
  /** The nearest named function around the tap, or `(top level)`. */
  readonly context: string;
  /** Whether the note, with the same key by its binding, runs before the tap on every path through the same function body. */
  readonly noted: boolean;
  /** For a tap not noted, why. */
  readonly why?: string;
  /**
   * For a tap a send on another object reaches through plumbing: the send,
   * then each plumbing call on the way, as `<file>:<line>` joined by ` → `.
   */
  readonly source?: string;
}

/** What one scan saw. */
export interface CameraScan {
  /** Every file scanned. */
  readonly files: readonly string[];
  /** How many calls of the engine's `requestCameraSwitch` the files make. */
  readonly waiterCalls: number;
  /** Every wrapper found, as `<name>(<parameter index>)`. */
  readonly wrappers: readonly string[];
  /** Every camera send, in file and line order. */
  readonly sends: readonly CameraSend[];
  /** How many state-method calls (not switches) the files make. */
  readonly stateCalls: number;
  /**
   * With a {@link CameraScanOptions.tapNote}, every place a camera key is
   * tapped into the action's own key sender, in file and line order; empty
   * without one. A camera keystroke send made on `this` (or bare) is such a
   * tap itself. One made on another object (the dial's `io.tapBinding(key)`)
   * reaches the action's sender through plumbing, and is followed there
   * (#1805): to each function that can stand behind the object — what the
   * checker resolves the call to, and for an io typed by an interface every
   * function of the name whose class or object literal is assignable to that
   * type, in whatever folder — and through every key-sending call in it: one
   * on `this` (or bare) is the tap, one on another object is followed in
   * turn, as is one on a `this` that is the io itself (an object literal's
   * method). A plumbing call nothing scanned stands behind, and a function
   * behind one that makes no key-sending call, are reported whatever the
   * other routes reach. Another action's io, of another shape, is not judged; one the scan
   * cannot tell apart is, and so is one whose object literal is only a part
   * of the io where it is written (spread, retyped by an assertion, handed
   * to `Object.assign`), or reaches such a use from elsewhere: returned by
   * the function whose result is spread, passed in as the parameter that
   * is, stored in the field that is. An io put together out of that sight
   * (through an anonymous callback's parameter, a destructuring or a
   * container) is followed only as far as its type says.
   * A send that reaches no tap is reported, never passed. Each tap must call the note with the same key, by its binding,
   * before it on every path through the same function body.
   */
  readonly keyTaps: readonly CameraKeyTap[];
}

/** `<file>:<context>`, the key an exception is written under. */
export function sendKey(send: Pick<CameraSend, "file" | "context">): string {
  return `${send.file}:${send.context}`;
}

/** Every production `.ts` file under `dir`, recursively, by its path relative to `dir`: no tests, test support or declarations. */
export function readProductionSources(dir: string): Map<string, string> {
  return readSources(dir, true);
}

/** The public methods of the class `className` in `source` (the SDK's `CameraCommand`). */
export function publicMethodsOf(source: string, className: string): string[] {
  const file = ts.createSourceFile("class.ts", source, ts.ScriptTarget.ESNext, true);
  const methods: string[] = [];

  for (const statement of file.statements) {
    if (!ts.isClassDeclaration(statement) || statement.name?.text !== className) continue;

    for (const member of statement.members) {
      if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name)) continue;

      const hidden = (ts.getModifiers(member) ?? []).some(
        (modifier) =>
          modifier.kind === ts.SyntaxKind.PrivateKeyword || modifier.kind === ts.SyntaxKind.ProtectedKeyword,
      );

      if (!hidden) methods.push(member.name.text);
    }
  }

  return methods;
}

/** Every `.camera()` call, and every `camera` destructured out of `engineEnv()`, in the engine's sources: who reaches the injected camera. */
export function engineCameraReaches(sources: ReadonlyMap<string, string>): { file: string; line: number }[] {
  const found: { file: string; line: number }[] = [];

  for (const [name, text] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
    const file = ts.createSourceFile(name, text, ts.ScriptTarget.ESNext, true);
    const visit = (node: ts.Node): void => {
      const isCameraCall =
        ts.isCallExpression(node) &&
        node.arguments.length === 0 &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "camera";
      const isDestructured =
        ts.isVariableDeclaration(node) &&
        ts.isObjectBindingPattern(node.name) &&
        node.initializer !== undefined &&
        ts.isCallExpression(unwrap(node.initializer)) &&
        ts.isIdentifier((unwrap(node.initializer) as ts.CallExpression).expression) &&
        ((unwrap(node.initializer) as ts.CallExpression).expression as ts.Identifier).text === "engineEnv" &&
        node.name.elements.some((element) => (element.propertyName ?? element.name).getText(file) === "camera");

      if (isCameraCall || isDestructured) found.push({ file: name, line: lineOf(file, node) });

      ts.forEachChild(node, visit);
    };

    visit(file);
  }

  return found;
}

/**
 * What is wrong with an exception list against a scan: a send outside the
 * waiter that no entry names, an entry that names no send outside it (stale),
 * and an entry with no reason.
 */
export function exceptionProblems(
  exceptions: Readonly<Record<string, string>>,
  sends: readonly CameraSend[],
): string[] {
  const problems: string[] = [];
  const outside = sends.filter((send) => !send.inWaiter);
  const named = new Set(outside.map(sendKey));

  for (const send of outside) {
    if (exceptions[sendKey(send)] === undefined) {
      const source = send.source === undefined ? "" : `; the key comes from ${send.source}`;

      problems.push(
        `${send.file}:${send.line} ${send.kind} ${send.detail} in ${send.context} is not sent through ${WAITER}: ${send.why ?? "outside any waiter callback"}${source}`,
      );
    }
  }

  for (const [key, reason] of Object.entries(exceptions)) {
    if (!named.has(key))
      problems.push(`stale exception ${key}: the scan finds no camera send outside the waiter there`);

    if (reason.trim() === "") problems.push(`exception ${key} has no reason`);
  }

  return problems;
}

const VIRTUAL_ROOT = "/camera-switch-scan/";

/**
 * Every scan's parsed files, so a scan of the same tree with one file
 * planted parses and binds only that file: the real scan and each positive
 * control on the real sources share the other 150-odd.
 */
const sourceFiles = createSourceFileCache();

/** The lib files a tsconfig resolves to, through its `extends` chain (`lib.es2024.d.ts`, …). */
function libFilesOf(tsconfig: string): string[] {
  const read = ts.readConfigFile(tsconfig, (path) => ts.sys.readFile(path));

  if (read.error !== undefined) throw new Error(ts.flattenDiagnosticMessageText(read.error.messageText, "\n"));

  // Only the options are wanted: no directory is walked for the files it includes.
  const host: ts.ParseConfigHost = { ...ts.sys, readDirectory: () => [] };
  const parsed = ts.parseJsonConfigFileContent(read.config, host, dirname(tsconfig), undefined, tsconfig);
  const NO_INPUTS = 18003;
  const errors = parsed.errors.filter((error) => error.code !== NO_INPUTS);

  if (errors.length > 0) {
    throw new Error(errors.map((error) => ts.flattenDiagnosticMessageText(error.messageText, "\n")).join("\n"));
  }

  const lib = parsed.options.lib ?? [];

  if (lib.length === 0) throw new Error(`camera scan: ${tsconfig} resolves to no lib`);

  return lib.map((file) => posix.basename(file.replaceAll("\\", "/")));
}

/** Each tsconfig's lib sources, read once per process. */
const libSourcesByConfig = new Map<string, ReadonlyMap<string, string>>();

/** The file a `lib` name is (`esnext.iterator` → `lib.es2025.iterator.d.ts`), as the `lib` compiler option maps it. */
function libFileOf(lib: string): string {
  const { options, errors } = ts.convertCompilerOptionsFromJson({ lib: [lib] }, "");
  const file = options.lib?.[0];

  if (errors.length > 0 || file === undefined) throw new Error(`camera scan: TypeScript knows no lib ${lib}`);

  return file;
}

/**
 * The text of the lib `tsconfig` resolves to and every lib those reference,
 * by file name (`lib.es2015.collection.d.ts`), read from the installed
 * `typescript`: the pinned compiler's own lib, never the machine's.
 */
function libSources(tsconfig: string): ReadonlyMap<string, string> {
  const cached = libSourcesByConfig.get(tsconfig);

  if (cached !== undefined) return cached;

  const dir = dirname(ts.getDefaultLibFilePath({}));
  const found = new Map<string, string>();
  const pending = libFilesOf(tsconfig);

  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (found.has(name)) continue;

    const text = readFileSync(join(dir, name), "utf8");

    found.set(name, text);

    for (const reference of text.matchAll(/^\/\/\/\s*<reference\s+lib="([^"]+)"/gm)) {
      pending.push(libFileOf(reference[1]));
    }
  }

  libSourcesByConfig.set(tsconfig, found);

  return found;
}

/** Where the camera surface is reached from: the SDK bundle, its commands, or the camera itself. */
type Level = "sdk" | "commands" | "camera";

/** A named function: a binding (resolved by symbol) or a member (resolved by name). */
interface Def {
  /**
   * What the waiter passes merge it under: a binding's own key
   * (`<file>#<name>@<pos>`), or `.<name>` for a member, shared by every
   * member of the name.
   */
  readonly key: string;
  /** The function itself, unique to it: a binding's key, or `<file>#<owner>.<name>@<pos>` for a member. */
  readonly id: string;
  readonly name: string;
  /** True for an exported binding, whose imports elsewhere count as uses. */
  readonly exported: boolean;
}

/**
 * One step of the way a key became a camera key, for the report: the camera
 * key binding named, a const or function it flowed into, or the parameter a
 * caller passed it to; `from` is the step before.
 */
interface TaintStep {
  readonly what: string;
  /** `<file>:<line>`. */
  readonly at: string;
  readonly from?: TaintStep;
}

/** The chain that ends at `step`, from the camera key binding on: `<what> (<file>:<line>) → …`. */
function describeTaint(step: TaintStep): string {
  const steps: string[] = [];

  for (let current: TaintStep | undefined = step; current !== undefined; current = current.from) {
    steps.push(`${current.what} (${current.at})`);
  }

  return steps.reverse().join(" → ");
}

/** Where a node runs: inside a waiter callback, inside a named function, or neither. */
type Context = { readonly kind: "root" } | { readonly kind: "def"; readonly key: string } | { readonly kind: "none" };

function propertyNameText(name: ts.PropertyName | ts.BindingName | undefined): string | undefined {
  if (name === undefined) return undefined;

  if (ts.isIdentifier(name) || ts.isPrivateIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }

  return undefined;
}

/**
 * What `inType` and `isReference` answered, by node. Both read only the
 * node's ancestors, which never change, so an answer holds for the node's
 * life and across scans that share a parsed file (`sourceFiles` below); a
 * scan asks both of the same identifier from several passes.
 */
const inTypeCache = new WeakMap<ts.Node, boolean>();
const referenceCache = new WeakMap<ts.Identifier, boolean>();

/** Whether `node` sits in a type: a type annotation, an interface, a type alias, `typeof x`. */
function inType(node: ts.Node): boolean {
  const cached = inTypeCache.get(node);

  if (cached !== undefined) return cached;

  let found = false;

  for (let current: ts.Node | undefined = node.parent; current !== undefined; current = current.parent) {
    if (ts.isTypeNode(current) || ts.isInterfaceDeclaration(current) || ts.isTypeAliasDeclaration(current)) {
      found = true;
      break;
    }

    if (ts.isStatement(current) || ts.isClassElement(current) || ts.isSourceFile(current)) break;
  }

  inTypeCache.set(node, found);

  return found;
}

/** Whether `id` is a reference to a value, not a declaration's name, a member name or an import / export specifier. */
function isReference(id: ts.Identifier): boolean {
  const cached = referenceCache.get(id);

  if (cached !== undefined) return cached;

  const reference = isReferenceUncached(id);

  referenceCache.set(id, reference);

  return reference;
}

/** {@link isReference}, worked out. */
function isReferenceUncached(id: ts.Identifier): boolean {
  const parent = id.parent;

  if (ts.isPropertyAccessExpression(parent) && parent.name === id) return false;

  if (ts.isQualifiedName(parent)) return false;

  if (ts.isBindingElement(parent) && parent.propertyName === id) return false;

  if (ts.isShorthandPropertyAssignment(parent)) return true;

  if (ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent) || ts.isImportClause(parent)) return false;

  if (ts.isNamespaceImport(parent) || ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) {
    return false;
  }

  // Any other node whose `name` is the identifier declares it: a variable, a
  // parameter, a function, a class member, an object-literal property.
  if ((parent as { readonly name?: ts.Node }).name === id) return false;

  return !inType(id);
}

/**
 * Adds `value` to the list under `key`, in place: copying the list on every
 * add made the lists of a common member name (`.get`, `.push`) quadratic.
 */
function append<K, V>(lists: Map<K, V[]>, key: K, value: V): void {
  const list = lists.get(key);

  if (list === undefined) lists.set(key, [value]);
  else list.push(value);
}

/** What the scan's first pass reads of a file's syntax, each list in walk order. */
interface FileSyntax {
  /** Named and namespace imports. */
  readonly imports: readonly (ts.ImportSpecifier | ts.NamespaceImport)[];
  readonly calls: readonly ts.CallExpression[];
  readonly identifiers: readonly ts.Identifier[];
  /** Member reads, `x.name` and `x["name"]`, and members destructured by name. */
  readonly memberUses: readonly { readonly name: string; readonly node: ts.Node }[];
  readonly variableDeclarations: readonly ts.VariableDeclaration[];
  /**
   * What may be a named function: a `function` declaration with a name and a
   * body, an arrow or function expression, and a method or accessor with a
   * body. Which of them is one, and under what key, the scan works out with
   * the checker.
   */
  readonly functions: readonly ts.SignatureDeclaration[];
  /**
   * The expressions that can reach the camera surface: a value (not a name
   * being declared) that is, under any wrapping, a call with no arguments, a
   * member read or an identifier. Any other expression has no level.
   */
  readonly surfaceCandidates: readonly ts.Expression[];
  /**
   * What can give a function a second name for a member call: a property
   * holding a name or a member (`{ g: f }`, `{ f }`, `{ g: this.f }`, a class
   * field `g = f`) and an export (`export { f as g }`, as `ns.g()`; or a
   * barrel's `export { h }` of `import { f as h }`, whose name is the
   * import's).
   */
  readonly renames: readonly (
    ts.PropertyAssignment | ts.ShorthandPropertyAssignment | ts.PropertyDeclaration | ts.ExportSpecifier
  )[];
  /** Every class, declared or as an expression. */
  readonly classes: readonly ts.ClassLikeDeclaration[];
}

/** Whether `node` is an expression the scan's camera-surface pass can find a level for: see {@link FileSyntax.surfaceCandidates}. */
function isSurfaceCandidate(node: ts.Node): node is ts.Expression {
  if (!ts.isExpression(node) || (ts.isIdentifier(node) && !isReference(node))) return false;

  const value = unwrap(node);

  return (
    (ts.isCallExpression(value) && value.arguments.length === 0) ||
    ts.isPropertyAccessExpression(value) ||
    ts.isElementAccessExpression(value) ||
    ts.isIdentifier(value)
  );
}

/**
 * Each parsed file's {@link FileSyntax}, collected once: syntax alone, so it
 * holds across the scans that share the file (`sourceFiles`). Classifying
 * every node of the tree was most of a scan's first pass (#1190).
 */
const fileSyntaxCache = new WeakMap<ts.SourceFile, FileSyntax>();

function fileSyntaxOf(file: ts.SourceFile): FileSyntax {
  const cached = fileSyntaxCache.get(file);

  if (cached !== undefined) return cached;

  const imports: (ts.ImportSpecifier | ts.NamespaceImport)[] = [];
  const calls: ts.CallExpression[] = [];
  const identifiers: ts.Identifier[] = [];
  const memberUses: { name: string; node: ts.Node }[] = [];
  const variableDeclarations: ts.VariableDeclaration[] = [];
  const functions: ts.SignatureDeclaration[] = [];
  const surfaceCandidates: ts.Expression[] = [];
  const renames: FileSyntax["renames"][number][] = [];
  const classes: ts.ClassLikeDeclaration[] = [];
  const visit = (node: ts.Node): void => {
    if (isSurfaceCandidate(node)) surfaceCandidates.push(node);

    if (ts.isClassLike(node)) classes.push(node);

    if (
      ts.isShorthandPropertyAssignment(node) ||
      ts.isExportSpecifier(node) ||
      ((ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
        node.initializer !== undefined &&
        (ts.isIdentifier(unwrap(node.initializer)) || ts.isPropertyAccessExpression(unwrap(node.initializer))))
    ) {
      renames.push(node);
    }

    if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) {
      imports.push(node);
    } else if (ts.isCallExpression(node)) {
      calls.push(node);
    } else if (ts.isIdentifier(node)) {
      identifiers.push(node);
    } else if (ts.isPropertyAccessExpression(node)) {
      memberUses.push({ name: node.name.text, node });
    } else if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) {
      memberUses.push({ name: node.argumentExpression.text, node });
    } else if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      const member = propertyNameText(node.propertyName ?? node.name);

      if (member !== undefined) memberUses.push({ name: member, node });
    }

    if (ts.isVariableDeclaration(node)) variableDeclarations.push(node);

    if (ts.isFunctionDeclaration(node) && node.name !== undefined && node.body !== undefined) {
      functions.push(node);
    } else if (isFunctionValue(node)) {
      functions.push(node);
    } else if (
      (ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) &&
      node.body !== undefined
    ) {
      functions.push(node);
    }

    ts.forEachChild(node, visit);
  };

  visit(file);

  const syntax = {
    imports,
    calls,
    identifiers,
    memberUses,
    variableDeclarations,
    functions,
    surfaceCandidates,
    renames,
    classes,
  };

  fileSyntaxCache.set(file, syntax);

  return syntax;
}

/** The identifiers and calls under a node, itself included, in no particular order. */
interface TaintCandidates {
  readonly identifiers: readonly ts.Identifier[];
  readonly calls: readonly ts.CallExpression[];
}

/**
 * What the key-taint fixpoint judges under each node it asks about, and the
 * returned expressions of each function, collected once by node. Both are
 * syntax alone, so they hold across scans that share a parsed file; the
 * fixpoint asks about every initializer and every function's returns in each
 * of its rounds, and walking those subtrees afresh each round was the
 * largest part of a scan (#1190).
 */
const taintCandidatesCache = new WeakMap<ts.Node, TaintCandidates>();
const returnsCache = new WeakMap<ts.Node, readonly ts.Node[]>();

function taintCandidatesOf(root: ts.Node): TaintCandidates {
  const cached = taintCandidatesCache.get(root);

  if (cached !== undefined) return cached;

  const identifiers: ts.Identifier[] = [];
  const calls: ts.CallExpression[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) identifiers.push(node);
    else if (ts.isCallExpression(node)) calls.push(node);

    ts.forEachChild(node, visit);
  };

  visit(root);

  const candidates = { identifiers, calls };

  taintCandidatesCache.set(root, candidates);

  return candidates;
}

/** The expressions `fn` returns: its expression body, or every `return x` in its block outside nested functions. */
function returnsOf(fn: ts.Node): readonly ts.Node[] {
  const cached = returnsCache.get(fn);

  if (cached !== undefined) return cached;

  const body = (fn as ts.FunctionLikeDeclaration).body;
  const found: ts.Node[] = [];

  if (body !== undefined && !ts.isBlock(body)) found.push(body);
  else if (body !== undefined) {
    const visit = (node: ts.Node): void => {
      if (node !== body && ts.isFunctionLike(node)) return;

      if (ts.isReturnStatement(node) && node.expression !== undefined) found.push(node.expression);

      ts.forEachChild(node, visit);
    };

    visit(body);
  }

  returnsCache.set(fn, found);

  return found;
}

/** The checker lookups the scan makes. */
type SymbolLookups = Pick<
  ts.TypeChecker,
  | "getSymbolAtLocation"
  | "getShorthandAssignmentValueSymbol"
  | "getExportSpecifierLocalTargetSymbol"
  | "getAliasedSymbol"
>;

/**
 * `checker`'s symbol lookups, each node's answered once. The checker resolves
 * a name afresh, scope by scope, on every call, and a scan asks for the same
 * identifier from several passes (the key-taint fixpoint once per round).
 * Valid for one checker only: a symbol belongs to its program.
 */
function symbolLookupsOnce(checker: ts.TypeChecker): SymbolLookups {
  const memo = <N extends ts.Node>(
    lookup: (node: N) => ts.Symbol | undefined,
  ): ((node: N | undefined) => ts.Symbol | undefined) => {
    const answers = new Map<N, ts.Symbol | undefined>();

    return (node) => {
      if (node === undefined) return undefined;

      if (answers.has(node)) return answers.get(node);

      const symbol = lookup(node);

      answers.set(node, symbol);

      return symbol;
    };
  };

  const aliasTargets = new Map<ts.Symbol, ts.Symbol>();

  return {
    getSymbolAtLocation: memo((node: ts.Node) => checker.getSymbolAtLocation(node)),
    getShorthandAssignmentValueSymbol: memo((node: ts.Node) => checker.getShorthandAssignmentValueSymbol(node)),
    getExportSpecifierLocalTargetSymbol: memo((node: ts.ExportSpecifier | ts.Identifier) =>
      checker.getExportSpecifierLocalTargetSymbol(node),
    ),
    getAliasedSymbol: (symbol) => {
      const cached = aliasTargets.get(symbol);

      if (cached !== undefined) return cached;

      const target = checker.getAliasedSymbol(symbol);

      aliasTargets.set(symbol, target);

      return target;
    },
  };
}

/** The value an identifier refers to: for `{ x }` in an object literal, the binding `x`, not the property. */
function valueSymbolOf(checker: SymbolLookups, id: ts.Identifier): ts.Symbol | undefined {
  return ts.isShorthandPropertyAssignment(id.parent)
    ? checker.getShorthandAssignmentValueSymbol(id.parent)
    : checker.getSymbolAtLocation(id);
}

/**
 * Scans `sources` (path → text) for camera sends and judges each against the
 * waiter. Throws when a source does not load, so a broken glob can never scan
 * as "nothing found, nothing wrong".
 */
export function scanCameraSends(sources: ReadonlyMap<string, string>, options: CameraScanOptions): CameraScan {
  // The lib, and the files' imports of each other resolved, for the key-taint pass's per-function resolution: a
  // symbol keeps its identity either way, so the other passes read the same answers as with each file alone.
  const program = createVirtualProgram(new Map([...libSources(options.libTsconfig), ...sources]), VIRTUAL_ROOT, {
    sourceFiles,
    resolveImports: true,
  });
  const typeChecker = program.getTypeChecker();
  const checker = symbolLookupsOnce(typeChecker);
  const files: { name: string; file: ts.SourceFile }[] = [];

  for (const name of [...sources.keys()].sort()) {
    const file = program.getSourceFile(VIRTUAL_ROOT + name);

    if (file === undefined) throw new Error(`camera scan: ${name} did not load`);

    files.push({ name, file });
  }

  const fileOf = new Map<ts.SourceFile, string>(files.map(({ name, file }) => [file, name]));

  // --- Pass 1: named functions, imports, calls, identifiers.
  const defOf = new Map<ts.Node, Def>();
  const defsByKey = new Map<string, ts.SignatureDeclaration[]>();
  const bindingKeyOf = new Map<ts.Symbol, string>();
  const exportedKeysByName = new Map<string, string[]>();
  const importedNameOf = new Map<ts.Symbol, string>();
  /** The module specifier each named or namespace import comes from. */
  const importedFromOf = new Map<ts.Symbol, string>();
  const namespaceImports = new Set<ts.Symbol>();
  const calls: ts.CallExpression[] = [];
  const identifiers: ts.Identifier[] = [];
  const memberUses: { name: string; node: ts.Node }[] = [];
  const variableDeclarations: ts.VariableDeclaration[] = [];
  const exportedLocals = new Set<ts.Symbol>();

  const addDef = (node: ts.SignatureDeclaration, def: Def): void => {
    defOf.set(node, def);
    append(defsByKey, def.key, node);
  };
  /** A member's def: keyed `.<name>` for the waiter passes, and with its own id, `<file>#<owner>.<name>@<pos>`. */
  const memberDef = (fileName: string, declaration: ts.Node, member: string): Def => {
    const owner = declaration.parent;
    const ownerName =
      (ts.isClassLike(owner) && owner.name?.text) ||
      (ts.isObjectLiteralExpression(owner) &&
        ts.isVariableDeclaration(outermost(owner).parent) &&
        propertyNameText((outermost(owner).parent as ts.VariableDeclaration).name)) ||
      "(anonymous)";

    return {
      key: `.${member}`,
      id: `${fileName}#${ownerName}.${member}@${declaration.pos}`,
      name: member,
      exported: false,
    };
  };

  for (const { name: fileName, file } of files) {
    // Names exported by `export { a, b }`, so their bindings count as exported.
    for (const statement of file.statements) {
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier === undefined && statement.exportClause) {
        if (!ts.isNamedExports(statement.exportClause)) continue;

        for (const element of statement.exportClause.elements) {
          const symbol = checker.getExportSpecifierLocalTargetSymbol(element);

          if (symbol !== undefined) exportedLocals.add(symbol);
        }
      }
    }

    const syntax = fileSyntaxOf(file);

    for (const node of syntax.imports) {
      const symbol = checker.getSymbolAtLocation(node.name);
      const from = ts.isImportSpecifier(node)
        ? node.parent.parent.parent.moduleSpecifier
        : node.parent.parent.moduleSpecifier;

      if (symbol === undefined) continue;

      if (ts.isImportSpecifier(node)) importedNameOf.set(symbol, (node.propertyName ?? node.name).text);
      else namespaceImports.add(symbol);

      if (ts.isStringLiteral(from)) importedFromOf.set(symbol, from.text);
    }

    for (const node of syntax.calls) calls.push(node);

    for (const node of syntax.identifiers) identifiers.push(node);

    for (const use of syntax.memberUses) memberUses.push(use);

    for (const node of syntax.variableDeclarations) variableDeclarations.push(node);

    for (const node of syntax.functions) {
      if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
        const symbol = checker.getSymbolAtLocation(node.name);

        if (symbol !== undefined) {
          const exported = hasModifier(node, ts.SyntaxKind.ExportKeyword) || exportedLocals.has(symbol);
          const key = `${fileName}#${node.name.text}@${node.pos}`;

          bindingKeyOf.set(symbol, key);
          addDef(node, { key, id: key, name: node.name.text, exported });
        }
      } else if (isFunctionValue(node)) {
        const holder = outermost(node).parent;

        if (holder !== undefined && ts.isVariableDeclaration(holder) && ts.isIdentifier(holder.name)) {
          const symbol = checker.getSymbolAtLocation(holder.name);
          const statement = holder.parent.parent;

          if (symbol !== undefined) {
            const exported =
              (ts.isVariableStatement(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) ||
              exportedLocals.has(symbol);
            const key = `${fileName}#${holder.name.text}@${holder.pos}`;

            bindingKeyOf.set(symbol, key);
            addDef(node, { key, id: key, name: holder.name.text, exported });
          }
        } else if (holder !== undefined && (ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder))) {
          const member = propertyNameText(holder.name);

          if (member !== undefined) addDef(node, memberDef(fileName, holder, member));
        }
      } else if (
        ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node)
      ) {
        const member = propertyNameText(node.name);

        if (member !== undefined) addDef(node, memberDef(fileName, node, member));
      }
    }
  }

  for (const def of defOf.values()) {
    if (def.exported) append(exportedKeysByName, def.name, def.key);
  }

  /** The named functions an identifier refers to: its own binding, or every exported one of the name it imports. */
  const keysOfIdentifier = (id: ts.Identifier): string[] => {
    const symbol = valueSymbolOf(checker, id);

    if (symbol === undefined) return [];

    const own = bindingKeyOf.get(symbol);

    if (own !== undefined) return [own];

    const imported = importedNameOf.get(symbol);

    return imported === undefined ? [] : (exportedKeysByName.get(imported) ?? []);
  };

  /** The named functions a call's callee can be. */
  const calleeKeys = (call: ts.CallExpression): string[] => {
    const callee = unwrap(call.expression);

    if (ts.isIdentifier(callee)) return keysOfIdentifier(callee);

    if (ts.isPropertyAccessExpression(callee)) return [`.${callee.name.text}`];

    return [];
  };

  /** The name a call's callee is written with: `f(…)` or `x.f(…)`. */
  const calleeName = (call: ts.CallExpression): string | undefined => {
    const callee = unwrap(call.expression);

    if (ts.isIdentifier(callee)) {
      const symbol = checker.getSymbolAtLocation(callee);
      const imported = symbol === undefined ? undefined : importedNameOf.get(symbol);

      return imported ?? callee.text;
    }

    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;

    return undefined;
  };

  /** The namespace import `id` names, as the module it imports, if it is one. */
  const namespaceModuleOf = (id: ts.Expression): string | undefined => {
    if (!ts.isIdentifier(id)) return undefined;

    const symbol = checker.getSymbolAtLocation(id);

    return symbol !== undefined && namespaceImports.has(symbol) ? importedFromOf.get(symbol) : undefined;
  };

  /**
   * Whether a call is the engine's waiter: its callee resolves, by symbol, to
   * `requestCameraSwitch` imported from the engine — under any alias, or as a
   * member of a namespace import of it. A local function, a method or an
   * import from elsewhere of the same name is not the waiter.
   */
  const isWaiterCall = (call: ts.CallExpression): boolean => {
    const callee = unwrap(call.expression);

    if (ts.isIdentifier(callee)) {
      const symbol = checker.getSymbolAtLocation(callee);

      return (
        symbol !== undefined && importedNameOf.get(symbol) === WAITER && importedFromOf.get(symbol) === WAITER_MODULE
      );
    }

    return (
      ts.isPropertyAccessExpression(callee) &&
      callee.name.text === WAITER &&
      namespaceModuleOf(unwrap(callee.expression)) === WAITER_MODULE
    );
  };

  const waiterCalls = calls.filter(isWaiterCall);

  // --- Pass 2: wrappers and the waiter callbacks, to a fixpoint.
  const wrapperIndexes = new Map<ts.SignatureDeclaration, Set<number>>();
  let rootArgs = new Set<ts.Node>();

  const keyWrapsAt = (key: string, index: number): boolean => {
    const nodes = defsByKey.get(key) ?? [];

    return nodes.length > 0 && nodes.every((node) => wrapperIndexes.get(node)?.has(index) === true);
  };

  for (;;) {
    rootArgs = new Set<ts.Node>();

    for (const call of waiterCalls) {
      if (call.arguments[0] !== undefined) rootArgs.add(call.arguments[0]);
    }

    for (const call of calls) {
      const keys = calleeKeys(call);

      if (keys.length === 0) continue;

      call.arguments.forEach((argument, index) => {
        if (keys.every((key) => keyWrapsAt(key, index))) rootArgs.add(argument);
      });
    }

    let grew = false;

    for (const argument of rootArgs) {
      const value = unwrap(argument as ts.Expression);

      if (!ts.isIdentifier(value)) continue;

      const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration;

      if (declaration === undefined || !ts.isParameter(declaration)) continue;

      const owner = declaration.parent;

      if (!defOf.has(owner)) continue;

      const index = owner.parameters.indexOf(declaration);
      const indexes = wrapperIndexes.get(owner) ?? new Set<number>();

      if (!indexes.has(index)) {
        indexes.add(index);
        wrapperIndexes.set(owner, indexes);
        grew = true;
      }
    }

    if (!grew) break;
  }

  // --- Pass 3: where each node runs, and which named functions run only inside a waiter callback.
  const contextCache = new Map<ts.Node, Context>();
  const contextOf = (node: ts.Node): Context => {
    const cached = contextCache.get(node);

    if (cached !== undefined) return cached;

    let context: Context = { kind: "none" };

    for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
      if (rootArgs.has(current)) {
        context = { kind: "root" };
        break;
      }

      const def = defOf.get(current);

      if (def !== undefined && current !== node) {
        context = { kind: "def", key: def.key };
        break;
      }

      if (ts.isConstructorDeclaration(current) || ts.isClassStaticBlockDeclaration(current)) break;

      if (ts.isPropertyDeclaration(current) && current !== node) break;
    }

    contextCache.set(node, context);

    return context;
  };

  /** The nearest named function around `node`, for the report. */
  const nearestDefName = (node: ts.Node): string => {
    for (let current = node.parent; current !== undefined; current = current.parent) {
      const def = defOf.get(current);

      if (def !== undefined) return def.name;
    }

    return "(top level)";
  };

  const usesByKey = new Map<string, ts.Node[]>();
  const addUse = (key: string, node: ts.Node): void => {
    if (!defsByKey.has(key)) return;

    append(usesByKey, key, node);
  };

  for (const id of identifiers) {
    if (!isReference(id)) continue;

    for (const key of keysOfIdentifier(id)) addUse(key, id);
  }

  for (const { name, node } of memberUses) {
    if (!inType(node)) addUse(`.${name}`, node);
  }

  const describe = (node: ts.Node): string => {
    const file = node.getSourceFile();

    return `${fileOf.get(file) ?? file.fileName}:${lineOf(file, node)} (${node.getText(file).split("\n")[0].slice(0, 60)})`;
  };

  // Two smallest fixpoints. A function is reached when a chain of uses leads to it from a waiter callback. It runs
  // outside when nothing reaches it from one (the host calls it, or nothing does), when nothing uses it, when a use
  // sits outside any function, or when a use sits in a function that runs outside. Only a reached function that does
  // not run outside counts as inside. Starting from "inside" and clearing would keep a group whose uses only loop
  // back to itself (a self-recursive helper, a lifecycle hook calling its `super` hook), which no waiter reaches.
  const usesOf = (key: string): ts.Node[] => usesByKey.get(key) ?? [];
  const reached = new Set<string>();

  for (let changed = true; changed;) {
    changed = false;

    for (const key of defsByKey.keys()) {
      if (reached.has(key)) continue;

      const reaching = usesOf(key).some((use) => {
        const context = contextOf(use);

        return context.kind === "root" || (context.kind === "def" && reached.has(context.key));
      });

      if (reaching) {
        reached.add(key);
        changed = true;
      }
    }
  }

  // Why each function runs outside. One hop only: the chain behind it runs through name-merged members of unrelated
  // files and says more than it helps.
  const blockedBy = new Map<string, string>();

  for (const key of defsByKey.keys()) {
    const uses = usesOf(key);
    const topLevel = uses.find((use) => contextOf(use).kind === "none");

    if (uses.length === 0) blockedBy.set(key, `nothing uses ${key}`);
    else if (topLevel !== undefined) blockedBy.set(key, `${key} is used outside any function at ${describe(topLevel)}`);
    else if (!reached.has(key)) {
      blockedBy.set(
        key,
        `${key} is reached from no waiter callback: its uses are in functions nothing in the waiter runs, at ${describe(uses[0])}`,
      );
    }
  }

  for (let changed = true; changed;) {
    changed = false;

    for (const key of defsByKey.keys()) {
      if (blockedBy.has(key)) continue;

      for (const use of usesOf(key)) {
        const context = contextOf(use);

        if (context.kind !== "def" || !blockedBy.has(context.key)) continue;

        blockedBy.set(key, `${key} is used at ${describe(use)}, in ${context.key}, which runs outside the waiter too`);
        changed = true;
        break;
      }
    }
  }

  const onlyInWaiter = new Map<string, boolean>([...defsByKey.keys()].map((key) => [key, !blockedBy.has(key)]));

  const judge = (node: ts.Node): { inWaiter: boolean; why?: string } => {
    const context = contextOf(node);

    if (context.kind === "root") return { inWaiter: true };

    if (context.kind === "def") {
      return onlyInWaiter.get(context.key) === true
        ? { inWaiter: true }
        : { inWaiter: false, why: blockedBy.get(context.key) ?? "outside the waiter" };
    }

    return { inWaiter: false, why: "at module top level, in a constructor or in a class field" };
  };

  const sends: CameraSend[] = [];
  let stateCalls = 0;
  const record = (node: ts.Node, kind: CameraSendKind, detail: string, source?: TaintStep): void => {
    const file = node.getSourceFile();

    sends.push({
      file: fileOf.get(file) ?? file.fileName,
      line: lineOf(file, node),
      kind,
      detail,
      context: nearestDefName(node),
      ...judge(node),
      ...(source === undefined ? {} : { source: describeTaint(source) }),
    });
  };

  // --- Pass 4: the camera command surface.
  /**
   * The name a root call (`getCommands()`, `getSDK()`) is made by: a bare
   * callee by the name it is imported under (from any module, or the binding's
   * own name), or the member called on anything — a namespace import
   * (`di.getCommands()`) or any other object. The bare form takes the name
   * from wherever it comes, so the member form does too: a root that turns
   * out to be something else can only report a send, never hide one.
   */
  const rootCallName = (call: ts.CallExpression): string | undefined => {
    const callee = unwrap(call.expression);

    if (ts.isIdentifier(callee)) return calleeName(call);

    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;

    if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
      return callee.argumentExpression.text;
    }

    return undefined;
  };
  const levelSymbols = new Map<ts.Symbol, Level>();
  const levelOf = (expression: ts.Expression): Level | undefined => {
    const value = unwrap(expression);

    if (ts.isCallExpression(value) && value.arguments.length === 0) {
      const name = rootCallName(value);

      if (name === "getCommands") return "commands";

      if (name === "getSDK") return "sdk";

      return undefined;
    }

    if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
      const member = ts.isPropertyAccessExpression(value)
        ? value.name.text
        : ts.isStringLiteralLike(value.argumentExpression)
          ? value.argumentExpression.text
          : undefined;
      const from = levelOf(value.expression);

      if (from === "sdk" && member === "commands") return "commands";

      if (from === "commands" && member === "camera") return "camera";

      return undefined;
    }

    if (ts.isIdentifier(value)) {
      const symbol = valueSymbolOf(checker, value);

      return symbol === undefined ? undefined : levelSymbols.get(symbol);
    }

    return undefined;
  };
  const nextLevel = (from: Level, member: string | undefined): Level | undefined => {
    if (from === "sdk" && member === "commands") return "commands";

    if (from === "commands" && member === "camera") return "camera";

    return undefined;
  };
  const bindPattern = (pattern: ts.BindingName, from: Level): boolean => {
    let grew = false;

    if (ts.isIdentifier(pattern)) {
      const symbol = checker.getSymbolAtLocation(pattern);

      if (symbol !== undefined && levelSymbols.get(symbol) !== from) {
        levelSymbols.set(symbol, from);
        grew = true;
      }

      return grew;
    }

    if (!ts.isObjectBindingPattern(pattern)) return false;

    for (const element of pattern.elements) {
      const to = nextLevel(from, propertyNameText(element.propertyName ?? element.name));

      if (to !== undefined && bindPattern(element.name, to)) grew = true;
    }

    return grew;
  };

  for (let grew = true; grew;) {
    grew = false;

    for (const declaration of variableDeclarations) {
      if (declaration.initializer === undefined) continue;

      const level = levelOf(declaration.initializer);

      if (level !== undefined && bindPattern(declaration.name, level)) grew = true;
    }
  }

  const seen = new Set<ts.Node>();
  const judgeSurface = (expression: ts.Expression, level: Level): void => {
    const top = outermost(expression);

    if (seen.has(top)) return;

    seen.add(top);

    const parent = top.parent;

    if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) && parent.expression === top) {
      if (level !== "camera") return;

      const method = ts.isPropertyAccessExpression(parent)
        ? parent.name.text
        : ts.isStringLiteralLike(parent.argumentExpression)
          ? parent.argumentExpression.text
          : "[computed]";
      const call = outermost(parent).parent;

      if (call !== undefined && ts.isCallExpression(call) && outermost(parent) === call.expression) {
        if (options.stateMethods.has(method)) stateCalls++;
        else record(call, "command", method);

        return;
      }

      record(parent, "escape", `camera.${method} read without a call`);

      return;
    }

    if (ts.isVariableDeclaration(parent) && parent.initializer === top) {
      if (ts.isIdentifier(parent.name)) return;

      if (ts.isObjectBindingPattern(parent.name)) {
        if (level === "camera") {
          record(parent, "escape", "the camera's methods destructured");

          return;
        }

        for (const element of parent.name.elements) {
          const to = nextLevel(level, propertyNameText(element.propertyName ?? element.name));

          if (to === "camera" && ts.isObjectBindingPattern(element.name)) {
            record(element, "escape", "the camera's methods destructured");
          }
        }

        return;
      }
    }

    record(
      top,
      "escape",
      `the ${level === "camera" ? "camera" : level === "commands" ? "commands" : "SDK"} ${ts.SyntaxKind[parent.kind]}`,
    );
  };

  for (const { file } of files) {
    for (const node of fileSyntaxOf(file).surfaceCandidates) {
      const level = levelOf(node);

      if (level !== undefined) judgeSurface(node, level);
    }
  }

  // --- Pass 5: camera key bindings tapped or held.
  // Unlike the waiter passes, this one resolves each call to the functions it can run, by the checker: a camera key
  // one class's `parseSettings` returns must not taint another class's (#1846). Where the checker cannot say (a
  // receiver typed `any` or by an interface, an import from outside the scanned files), it falls back to every
  // function of the name, so a blind spot still errs towards reporting a send.
  const isScanned = (node: ts.Node): boolean => fileOf.has(node.getSourceFile());
  const locationOf = (node: ts.Node): string => {
    const file = node.getSourceFile();

    return `${fileOf.get(file) ?? file.fileName}:${lineOf(file, node)}`;
  };

  /** What an import names, followed through re-exports, when that is in a scanned file; else undefined (a package). */
  const importTargetOf = (symbol: ts.Symbol): ts.Symbol | undefined => {
    if ((symbol.flags & ts.SymbolFlags.Alias) === 0) return undefined;

    const target = checker.getAliasedSymbol(symbol);

    return target.declarations?.some(isScanned) === true ? target : undefined;
  };

  /** Every member def of a name: the fallback where the checker cannot resolve a member. */
  const membersNamed = (name: string): readonly ts.SignatureDeclaration[] => defsByKey.get(`.${name}`) ?? [];

  /**
   * Whether a value of `type` can be called: it has call signatures, or one
   * of its union members does, or it is `any` (or a type the checker could
   * not resolve, which reads as `any`). A call through any other type does
   * not compile, so a `const` of one is no function to resolve: every string
   * `const` read off a settings object would otherwise send the resolution
   * through the by-name fallback of its member, across every file.
   */
  const isCallable = (type: ts.Type): boolean =>
    (type.flags & ts.TypeFlags.Any) !== 0 ||
    type.getCallSignatures().length > 0 ||
    (type.isUnion() && type.types.some(isCallable));

  /**
   * How many times a cycle guard has cut a resolution short. A result worked
   * out while it did not move is complete and may be kept; one cut short is
   * not, since the guard's fallback stands in for the part it skipped.
   */
  let cycleHits = 0;

  /**
   * `compute` with its answers kept by key, each only when no cycle guard cut
   * it short ({@link cycleHits}): resolving the same member, `const` or name
   * again from another file then costs nothing, where it once fanned out
   * into every alias of the name at every level.
   */
  const memoComplete = <K, V>(compute: (key: K) => V): ((key: K) => V) => {
    const answers = new Map<K, V>();

    return (key) => {
      if (answers.has(key)) return answers.get(key) as V;

      const before = cycleHits;
      const value = compute(key);

      if (cycleHits === before) answers.set(key, value);

      return value;
    };
  };

  /** The `const`s being resolved, so one that holds itself through others (`const a = b; const b = a`) stops. */
  const constsResolving = new Set<ts.Symbol>();
  /**
   * What calling a scanned `const` that holds a function by its name or as a
   * member runs (`const nextKey = cameraKey`, `= o.f`): the function that
   * name or member resolves to, in the module that declares the `const`. A
   * `const` holding a function value is a binding def of its own.
   */
  const constDefsOf = memoComplete((symbol: ts.Symbol): readonly ts.SignatureDeclaration[] => {
    const declaration = symbol.valueDeclaration;

    if (
      declaration === undefined ||
      !ts.isVariableDeclaration(declaration) ||
      declaration.initializer === undefined ||
      !isScanned(declaration) ||
      !isCallable(typeChecker.getTypeOfSymbol(symbol))
    ) {
      return [];
    }

    if (constsResolving.has(symbol)) {
      cycleHits++;

      return [];
    }

    constsResolving.add(symbol);

    try {
      const value = unwrap(declaration.initializer);

      if (ts.isIdentifier(value)) return identifierCalleeDefs(value);

      if (ts.isPropertyAccessExpression(value)) return memberCalleeDefs(value);

      return [];
    } finally {
      constsResolving.delete(symbol);
    }
  });

  /**
   * The binding def a symbol is: its own, or what its import resolves to, and
   * for a `const` holding a function by name or member, that function
   * ({@link constDefsOf}); every exported one of the name for an import the
   * scan cannot follow.
   */
  const bindingDefsOf = (symbol: ts.Symbol): readonly ts.SignatureDeclaration[] => {
    const own = bindingKeyOf.get(symbol);

    if (own !== undefined) return defsByKey.get(own) ?? [];

    const imported = importedNameOf.get(symbol);

    if (imported === undefined) return constDefsOf(symbol);

    const target = importTargetOf(symbol);

    if (target === undefined)
      return (exportedKeysByName.get(imported) ?? []).flatMap((key) => defsByKey.get(key) ?? []);

    const key = bindingKeyOf.get(target);

    return key === undefined ? constDefsOf(target) : (defsByKey.get(key) ?? []);
  };

  /** The named function an identifier callee refers to. */
  const identifierCalleeDefs = (id: ts.Identifier): readonly ts.SignatureDeclaration[] => {
    const symbol = valueSymbolOf(checker, id);

    return symbol === undefined ? [] : bindingDefsOf(symbol);
  };

  /**
   * The scanned classes a class's `extends` names, or `unknown` when the scan
   * cannot tell (an expression, an import from a relative path it cannot
   * follow into a scanned file). A package's class is none of ours: a package
   * never imports `iracing-actions`, so it never extends one of its classes.
   */
  const basesCache = new Map<ts.ClassLikeDeclaration, readonly ts.ClassLikeDeclaration[] | "unknown">();
  /** The classes that extend a package's class directly, which the scan cannot see into. */
  const packageBased = new Set<ts.ClassLikeDeclaration>();
  const basesOf = (cls: ts.ClassLikeDeclaration): readonly ts.ClassLikeDeclaration[] | "unknown" => {
    const cached = basesCache.get(cls);

    if (cached !== undefined) return cached;

    const clause = cls.heritageClauses?.find((heritage) => heritage.token === ts.SyntaxKind.ExtendsKeyword);
    let bases: readonly ts.ClassLikeDeclaration[] | "unknown" = [];

    if (clause !== undefined && clause.types[0] !== undefined) {
      const expression = unwrap(clause.types[0].expression);
      const root = ts.isPropertyAccessExpression(expression) ? unwrap(expression.expression) : expression;
      const rootSymbol = ts.isIdentifier(root) ? checker.getSymbolAtLocation(root) : undefined;
      const rootModule = rootSymbol === undefined ? undefined : importedFromOf.get(rootSymbol);
      let symbol = ts.isIdentifier(expression)
        ? rootSymbol
        : ts.isPropertyAccessExpression(expression)
          ? checker.getSymbolAtLocation(expression.name)
          : undefined;

      if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = importTargetOf(symbol);

      const declarations = symbol?.declarations ?? [];
      const classes = declarations.filter(
        (declaration): declaration is ts.ClassLikeDeclaration => ts.isClassLike(declaration) && isScanned(declaration),
      );

      if (classes.length > 0) bases = classes;
      // A lib class (`Error`, `Map`).
      else if (declarations.length > 0 && !declarations.some(isScanned)) bases = [];
      // A package's class.
      else if (declarations.length === 0 && rootModule !== undefined && !rootModule.startsWith(".")) {
        bases = [];
        packageBased.add(cls);
      } else bases = "unknown";
    }

    basesCache.set(cls, bases);

    return bases;
  };
  /** Whether `cls` may be `base` or derive from it: when it is, or its chain is not known all the way up. */
  const mayDerive = (cls: ts.ClassLikeDeclaration, base: ts.ClassLikeDeclaration): boolean => {
    const seen = new Set<ts.ClassLikeDeclaration>();
    const pending = [cls];

    for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
      if (current === base) return true;

      if (seen.has(current)) continue;

      seen.add(current);

      const bases = basesOf(current);

      if (bases === "unknown") return true;

      pending.push(...bases);
    }

    return false;
  };
  /** The member accesses being resolved, so a property that holds itself (`{ g: this.g }`) falls back instead of looping. */
  const resolving = new Set<ts.PropertyAccessExpression>();

  /**
   * What one of a member symbol's declarations runs itself (`own`: the
   * function it declares or holds), and whether something else may stand
   * behind it at run time (`open`: a class member nothing keeps from being
   * overridden or implemented; {@link standInsFor} says what); `byName` where
   * the declaration does not say (a signature in an interface or a type
   * literal, a field assigned elsewhere, an ambient declaration).
   */
  const declarationDefs = (
    declaration: ts.Declaration,
    symbol: ts.Symbol,
  ): { readonly own: readonly ts.SignatureDeclaration[]; readonly open: boolean } | "byName" => {
    const owner = ts.isClassLike(declaration.parent) ? declaration.parent : undefined;
    const declaredName = (declaration as { readonly name?: ts.Node }).name;
    const sealed =
      hasModifier(declaration, ts.SyntaxKind.PrivateKeyword) ||
      (declaredName !== undefined && ts.isPrivateIdentifier(declaredName));
    const runs = (
      own: readonly ts.SignatureDeclaration[],
    ): { own: readonly ts.SignatureDeclaration[]; open: boolean } => ({
      own,
      open: owner !== undefined && !sealed,
    });

    if (
      ts.isMethodDeclaration(declaration) ||
      ts.isGetAccessorDeclaration(declaration) ||
      ts.isSetAccessorDeclaration(declaration) ||
      ts.isFunctionDeclaration(declaration)
    ) {
      if (declaration.body !== undefined) return runs(defOf.has(declaration) ? [declaration] : []);

      // An overload signature: the implementation is another declaration of the same symbol.
      const overloaded = (symbol.declarations ?? []).some(
        (other) => other !== declaration && (other as ts.FunctionLikeDeclaration).body !== undefined,
      );

      if (overloaded) return { own: [], open: false };

      // An abstract member runs whatever overrides it.
      if (owner !== undefined && hasModifier(declaration, ts.SyntaxKind.AbstractKeyword)) return runs([]);

      return "byName";
    }

    if (ts.isShorthandPropertyAssignment(declaration))
      return { own: identifierCalleeDefs(declaration.name), open: false };

    // An exported `const` holding a function, called through a namespace import (`keys.nextKey()`): that
    // module's binding, closed to stand-ins as any binding is.
    if (ts.isVariableDeclaration(declaration) && declaration.initializer !== undefined) {
      const value = unwrap(declaration.initializer);

      if (isFunctionValue(value) && defOf.has(value)) return { own: [value], open: false };

      if (ts.isIdentifier(value)) return { own: identifierCalleeDefs(value), open: false };

      if (ts.isPropertyAccessExpression(value)) return { own: memberCalleeDefs(value), open: false };
    }

    if (
      (ts.isPropertyAssignment(declaration) || ts.isPropertyDeclaration(declaration)) &&
      declaration.initializer !== undefined
    ) {
      const value = unwrap(declaration.initializer);

      if (isFunctionValue(value) && defOf.has(value)) return runs([value]);

      if (ts.isIdentifier(value)) return runs(identifierCalleeDefs(value));

      if (ts.isPropertyAccessExpression(value)) return runs(memberCalleeDefs(value));
    }

    if (
      ts.isPropertyDeclaration(declaration) &&
      owner !== undefined &&
      declaration.initializer === undefined &&
      hasModifier(declaration, ts.SyntaxKind.AbstractKeyword)
    ) {
      return runs([]);
    }

    return "byName";
  };

  const opaqueCache = new Map<ts.ClassLikeDeclaration, boolean>();
  /**
   * Whether a class's `extends` chain runs into a class the scan cannot see:
   * a package's, or one it cannot resolve. Such a class may inherit any
   * members, so the checker cannot say it does not stand behind a type.
   */
  const hasOpaqueBase = (cls: ts.ClassLikeDeclaration): boolean => {
    const cached = opaqueCache.get(cls);

    if (cached !== undefined) return cached;

    // A cycle in the chain (a broken source) reads as not opaque while it is being worked out.
    opaqueCache.set(cls, false);

    const bases = basesOf(cls);
    const opaque = bases === "unknown" || packageBased.has(cls) || bases.some(hasOpaqueBase);

    opaqueCache.set(cls, opaque);

    return opaque;
  };

  /**
   * Whether `node` sits under type parameters — its own class's or an
   * enclosing function's — so a type the checker gives it, or reads there,
   * still names them and an assignability check would be judged on the
   * parameter rather than on what it is at run time.
   */
  const inGenericContext = (node: ts.Node): boolean => {
    for (let current: ts.Node | undefined = node; current !== undefined; current = current.parent) {
      if (((current as { readonly typeParameters?: ts.NodeArray<ts.Node> }).typeParameters?.length ?? 0) > 0) {
        return true;
      }
    }

    return false;
  };

  /** The declaration a member def is held by: a method or accessor itself, or the field or property holding it. */
  const holderOf = (node: ts.SignatureDeclaration): ts.Node | undefined =>
    isFunctionValue(node) ? outermost(node).parent : node;

  /**
   * Whether a class's instances (its constructor, for `isStatic`) can stand
   * behind `receiver`: assignable to it, or, where the checker cannot judge
   * exactly, counted (under type parameters, over a base the scan cannot
   * see, an anonymous class).
   */
  const classStandsBehind = (cls: ts.ClassLikeDeclaration, isStatic: boolean, receiver: ts.Type): boolean => {
    if (!ts.isClassDeclaration(cls) || cls.name === undefined || inGenericContext(cls) || hasOpaqueBase(cls)) {
      return true;
    }

    const symbol = checker.getSymbolAtLocation(cls.name);

    if (symbol === undefined) return true;

    const type = isStatic ? typeChecker.getTypeOfSymbol(symbol) : typeChecker.getDeclaredTypeOfSymbol(symbol);

    return typeChecker.isTypeAssignableTo(type, receiver);
  };

  const subclassesCache = new Map<ts.ClassLikeDeclaration, readonly ts.ClassLikeDeclaration[]>();
  /** Every scanned class that may derive from `cls` ({@link mayDerive}), `cls` itself left out. */
  const subclassesOf = (cls: ts.ClassLikeDeclaration): readonly ts.ClassLikeDeclaration[] => {
    const cached = subclassesCache.get(cls);

    if (cached !== undefined) return cached;

    const found = files.flatMap(({ file }) =>
      fileSyntaxOf(file).classes.filter((other) => other !== cls && mayDerive(other, cls)),
    );

    subclassesCache.set(cls, found);

    return found;
  };

  /**
   * Whether the class or object literal a member (`holder`, the method, field
   * or property declaring it) belongs to can stand behind `receiver`: the
   * class or a scanned subclass of it, which inherits the member unless it
   * redeclares it ({@link classStandsBehind}; a subclass that redeclares it
   * counts too, a superset), or the literal, whose type is assignable to it.
   * A holder in neither counts.
   */
  const canStandBehind = (holder: ts.Node | undefined, receiver: ts.Type): boolean => {
    const owner = holder?.parent;

    if (owner !== undefined && ts.isClassLike(owner)) {
      const isStatic = hasModifier(holder as ts.Node, ts.SyntaxKind.StaticKeyword);

      // A subclass that does not redeclare the member runs this one, so it stands behind the receiver for it.
      return (
        classStandsBehind(owner, isStatic, receiver) ||
        subclassesOf(owner).some((cls) => classStandsBehind(cls, isStatic, receiver))
      );
    }

    if (owner === undefined || !ts.isObjectLiteralExpression(owner) || inGenericContext(owner)) return true;

    return typeChecker.isTypeAssignableTo(typeChecker.getTypeAtLocation(owner), receiver);
  };

  /** Fields and properties holding a function by its name ({@link FileSyntax.renames}), by the name they hold it under. */
  let aliasesByName: Map<string, FileSyntax["renames"][number][]> | undefined;
  const aliasesNamed = (name: string): readonly FileSyntax["renames"][number][] => {
    if (aliasesByName === undefined) {
      aliasesByName = new Map();

      for (const { file } of files) {
        for (const rename of fileSyntaxOf(file).renames) {
          const to = ts.isExportSpecifier(rename) ? undefined : propertyNameText(rename.name);

          if (to !== undefined) append(aliasesByName, to, rename);
        }
      }
    }

    return aliasesByName.get(name) ?? [];
  };
  /** The functions an alias field or property holds: the one its name or member resolves to. */
  const aliasDefs = (alias: FileSyntax["renames"][number]): readonly ts.SignatureDeclaration[] => {
    if (ts.isExportSpecifier(alias)) return [];

    if (ts.isShorthandPropertyAssignment(alias)) return identifierCalleeDefs(alias.name);

    const value = unwrap(alias.initializer as ts.Expression);

    if (ts.isIdentifier(value)) return identifierCalleeDefs(value);

    if (ts.isPropertyAccessExpression(value)) return memberCalleeDefs(value);

    return [];
  };

  /** The names {@link byNameDefs} is working out. */
  const namesResolving = new Set<string>();
  /**
   * Every function a member of the name can be, where the checker cannot say
   * which: the member defs of the name, and the functions alias fields and
   * properties of the name hold. A name met again while it is being worked
   * out (an alias holding a `const` whose member falls back to the same name)
   * takes its members only: the outer call collects every alias anyway, so
   * the union is the same, and each alias is resolved once per call rather
   * than once per path through the others.
   */
  const byNameDefs = memoComplete((name: string): readonly ts.SignatureDeclaration[] => {
    if (namesResolving.has(name)) {
      cycleHits++;

      return membersNamed(name);
    }

    namesResolving.add(name);

    try {
      return [...new Set([...membersNamed(name), ...aliasesNamed(name).flatMap(aliasDefs)])];
    } finally {
      namesResolving.delete(name);
    }
  });

  /**
   * What binds `this` at `node`, an arrow function taking the `this` around
   * it: a class member (a method, accessor, constructor, field initializer or
   * static block), whose `this` is an instance of the class or, in a static
   * member, the class itself; an explicit `this` parameter, which declares
   * the type any object of which can be `this`; or anything else (an
   * object-literal method, a function without a `this` parameter, the top
   * level).
   */
  const thisBindingOf = (
    node: ts.Node,
  ):
    | {
        readonly kind: "member";
        readonly cls: ts.ClassLikeDeclaration;
        readonly isStatic: boolean;
        /** The method or accessor that binds it, which another object can borrow; none for the rest. */
        readonly borrowable?: ts.MethodDeclaration | ts.AccessorDeclaration;
      }
    | { readonly kind: "declared" | "other" } => {
    for (let current = node.parent; current !== undefined; current = current.parent) {
      if (ts.isArrowFunction(current)) continue;

      if (ts.isClassStaticBlockDeclaration(current)) return { kind: "member", cls: current.parent, isStatic: true };

      if (ts.isPropertyDeclaration(current) && ts.isClassLike(current.parent)) {
        return { kind: "member", cls: current.parent, isStatic: hasModifier(current, ts.SyntaxKind.StaticKeyword) };
      }

      if (ts.isFunctionLike(current)) {
        const first = (current as ts.SignatureDeclaration).parameters[0];

        if (first !== undefined && ts.isIdentifier(first.name) && first.name.text === "this")
          return { kind: "declared" };

        if (
          (ts.isMethodDeclaration(current) ||
            ts.isGetAccessorDeclaration(current) ||
            ts.isSetAccessorDeclaration(current) ||
            ts.isConstructorDeclaration(current)) &&
          ts.isClassLike(current.parent)
        ) {
          return {
            kind: "member",
            cls: current.parent,
            isStatic: hasModifier(current, ts.SyntaxKind.StaticKeyword),
            ...(ts.isConstructorDeclaration(current) ? {} : { borrowable: current }),
          };
        }

        return { kind: "other" };
      }
    }

    return { kind: "other" };
  };

  /**
   * The member names some scanned file reads as a value, not to call it:
   * `x.press` passed, stored or given `.call`, `x["press"]` the same, or
   * `const { press } = x`. Read from {@link FileSyntax.memberUses}, a type
   * position left out. A method of such a name may be borrowed by any object,
   * which is then its `this`.
   */
  let valueReadNames: Set<string> | undefined;
  const isReadAsValue = (name: string): boolean => {
    if (valueReadNames === undefined) {
      valueReadNames = new Set();

      for (const { file } of files) {
        for (const use of fileSyntaxOf(file).memberUses) {
          if (inType(use.node)) continue;

          const outer = outermost(use.node);
          const called = ts.isCallExpression(outer.parent) && outer.parent.expression === outer;

          if (!called) valueReadNames.add(use.name);
        }
      }
    }

    return valueReadNames.has(name);
  };
  /** Whether a method or accessor that binds a `this` may be borrowed: its name is read as a value somewhere. */
  const isBorrowed = (binder: ts.MethodDeclaration | ts.AccessorDeclaration | undefined): boolean => {
    const name = binder === undefined ? undefined : propertyNameText(binder.name);

    return name !== undefined && isReadAsValue(name);
  };

  /**
   * The member defs of `name` that may run, beside the declaration's own, for
   * a call `x.name(…)` resolved to an open class member or to a lib member:
   * the members of the name, and the functions alias fields and properties of
   * the name hold (`key = cameraKey`, `{ key: this.other }`), whose owner
   * qualifies. On a `this` a class member binds, only the class's own and its
   * subclasses' (mayDerive) on that side, static or instance: `this` is an
   * instance of the class, or the class; unless that member is a method or
   * accessor whose name some file reads as a value ({@link isBorrowed}), when
   * any object may borrow it and every one of the name counts. On `super`,
   * none: it runs the base's member itself. On any other receiver, a `this` an explicit `this`
   * parameter or nothing in particular binds included, each whose class or
   * object literal can stand behind `x`'s type ({@link canStandBehind}): a
   * subclass, a class that implements it or is merely shaped like it, a
   * literal typed by it, a class extending `Map` behind a `Map`; and every one
   * where `x`'s type is read under type parameters. An alias's function is
   * resolved only once its owner qualifies.
   */
  const standInsFor = (access: ts.PropertyAccessExpression, name: string): readonly ts.SignatureDeclaration[] => {
    const candidates = membersNamed(name);
    const aliases = aliasesNamed(name);

    if (candidates.length === 0 && aliases.length === 0) return [];

    const receiverNode = unwrap(access.expression);

    if (receiverNode.kind === ts.SyntaxKind.SuperKeyword) return [];

    let receiver = typeChecker.getTypeAtLocation(receiverNode);

    if ((receiver.flags & ts.TypeFlags.TypeParameter) !== 0) {
      receiver = typeChecker.getBaseConstraintOfType(receiver) ?? receiver;
    }

    let qualifies = (holder: ts.Node | undefined): boolean => canStandBehind(holder, receiver);

    // A `this` a class member binds is an instance of that class (the class itself, in a static member): its own
    // members and its subclasses' on that side, nothing structural. A `this` an explicit `this` parameter binds,
    // and any other, is judged like any receiver, by its type.
    const binding = receiverNode.kind === ts.SyntaxKind.ThisKeyword ? thisBindingOf(receiverNode) : undefined;

    if (binding?.kind === "member" && isBorrowed(binding.borrowable)) {
      // The method is read as a value somewhere, so any object may borrow it and be its `this`: every function of
      // the name, as the by-name scan had it. Assignability to the class would not do: a borrower need not be one.
      qualifies = () => true;
    } else if (binding?.kind === "member") {
      const { cls, isStatic } = binding;

      qualifies = (holder) => {
        const owner = holder?.parent;

        return (
          holder !== undefined &&
          owner !== undefined &&
          ts.isClassLike(owner) &&
          mayDerive(owner, cls) &&
          hasModifier(holder, ts.SyntaxKind.StaticKeyword) === isStatic
        );
      };
    } else if (inGenericContext(access)) {
      qualifies = () => true;
    }

    return [
      ...candidates.filter((node) => qualifies(holderOf(node))),
      ...aliases.filter((alias) => qualifies(alias)).flatMap(aliasDefs),
    ];
  };

  /**
   * The defs a member `x.name` can be, by the checker; every function of the
   * name ({@link byNameDefs}) where it cannot say. The access stays marked as
   * being resolved until its stand-ins are found too, so an alias that reads
   * the member back (`key = base.key` in a subclass of `base`'s class) meets
   * the mark and takes the members of the name instead of looping.
   */
  const memberCalleeDefs = memoComplete((access: ts.PropertyAccessExpression): readonly ts.SignatureDeclaration[] => {
    const name = access.name.text;

    if (resolving.has(access)) {
      cycleHits++;

      return membersNamed(name);
    }

    resolving.add(access);

    try {
      let symbol = checker.getSymbolAtLocation(access.name);

      if (symbol !== undefined && (symbol.flags & ts.SymbolFlags.Alias) !== 0) symbol = importTargetOf(symbol);

      const declarations = symbol?.declarations ?? [];

      if (symbol === undefined || declarations.length === 0) return byNameDefs(name);

      const found = new Set<ts.SignatureDeclaration>();
      let open = false;

      for (const declaration of declarations) {
        // A lib member (`Map.get`, `Array.push`) runs none of the scanned functions itself, only what stands in for it.
        if (!isScanned(declaration)) {
          open = true;
          continue;
        }

        const defs = declarationDefs(declaration, symbol);

        if (defs === "byName") return byNameDefs(name);

        for (const def of defs.own) found.add(def);

        if (defs.open) open = true;
      }

      if (open) for (const def of standInsFor(access, name)) found.add(def);

      return [...found];
    } finally {
      resolving.delete(access);
    }
  });

  const calleeDefsCache = new Map<ts.CallExpression, readonly ts.SignatureDeclaration[]>();
  /** The named functions a call can run, each its own def: see {@link memberCalleeDefs} and {@link identifierCalleeDefs}. */
  const calleeDefs = (call: ts.CallExpression): readonly ts.SignatureDeclaration[] => {
    const cached = calleeDefsCache.get(call);

    if (cached !== undefined) return cached;

    const callee = unwrap(call.expression);
    const defs = ts.isIdentifier(callee)
      ? identifierCalleeDefs(callee)
      : ts.isPropertyAccessExpression(callee)
        ? memberCalleeDefs(callee)
        : [];

    calleeDefsCache.set(call, defs);

    return defs;
  };

  // Resolving a member call makes the checker type its receiver, most of a scan's time if done for every call. A
  // member call can run a def only under the def's own name or a name a rename gives it, so a call is resolved only
  // when its name is one some def of interest can be called by: a superset, by name, of what the checker then decides.
  /** The names each name can also be called by, through {@link FileSyntax.renames}. */
  const renamedTo = new Map<string, Set<string>>();
  const addRename = (from: string, to: string | undefined): void => {
    if (to === undefined || to === from) return;

    const names = renamedTo.get(from) ?? new Set<string>();

    names.add(to);
    renamedTo.set(from, names);
  };

  for (const { file } of files) {
    for (const rename of fileSyntaxOf(file).renames) {
      const to = ts.isExportSpecifier(rename) ? rename.name.text : propertyNameText(rename.name);
      const value = ts.isExportSpecifier(rename)
        ? (rename.propertyName ?? rename.name)
        : ts.isShorthandPropertyAssignment(rename)
          ? rename.name
          : unwrap(rename.initializer as ts.Expression);

      if (ts.isPropertyAccessExpression(value)) {
        addRename(value.name.text, to);
        continue;
      }

      if (!ts.isIdentifier(value)) continue;

      addRename(value.text, to);

      // The name it was declared by, where an import renames it (`import { f as h }`, then `{ g: h }`, or a barrel's
      // `export { h }`, called as `ns.h()`).
      const symbol = ts.isExportSpecifier(rename)
        ? checker.getExportSpecifierLocalTargetSymbol(rename)
        : valueSymbolOf(checker, value);

      for (const def of symbol === undefined ? [] : bindingDefsOf(symbol)) addRename(defOf.get(def)?.name ?? "", to);
    }
  }

  // A `const` holding a function by its name or as a member (`export const nextKey = cameraKey`, `= o.f`), called as
  // `ns.nextKey()`: the shapes `declarationDefs` resolves a variable to, so the index stays a superset by name.
  for (const declaration of variableDeclarations) {
    if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue;

    const to = declaration.name.text;
    const value = unwrap(declaration.initializer);

    if (ts.isPropertyAccessExpression(value)) {
      addRename(value.name.text, to);
    } else if (ts.isIdentifier(value)) {
      addRename(value.text, to);

      const symbol = valueSymbolOf(checker, value);

      for (const def of symbol === undefined ? [] : bindingDefsOf(symbol)) addRename(defOf.get(def)?.name ?? "", to);
    }
  }

  const callNamesCache = new Map<string, ReadonlySet<string>>();
  /** Every name a def named `name` can be called by as a member: its own, and what renames give it, transitively. */
  const callNamesOf = (name: string): ReadonlySet<string> => {
    const cached = callNamesCache.get(name);

    if (cached !== undefined) return cached;

    const names = new Set<string>([name]);

    for (const current of names) {
      for (const to of renamedTo.get(current) ?? []) names.add(to);
    }

    callNamesCache.set(name, names);

    return names;
  };

  const taintedSymbols = new Map<ts.Symbol, TaintStep>();
  /** By exported name, for an import the scan cannot follow into a scanned file. */
  const taintedExportedNames = new Map<string, TaintStep>();
  const taintedDefs = new Map<ts.Node, TaintStep>();
  /** The names a tainted def can be called by as a member: a member call by any other name runs none. */
  const taintedCallNames = new Set<string>();

  /** Where an identifier's camera key comes from, if it is one. */
  const identifierTaint = (id: ts.Identifier): TaintStep | undefined => {
    if (!isReference(id)) return undefined;

    if (options.cameraKeys.has(id.text)) return { what: `camera key ${id.text}`, at: locationOf(id) };

    const symbol = valueSymbolOf(checker, id);

    if (symbol === undefined) return undefined;

    const own = taintedSymbols.get(symbol);

    if (own !== undefined) return own;

    const imported = importedNameOf.get(symbol);

    if (imported === undefined) return undefined;

    if (options.cameraKeys.has(imported)) return { what: `camera key ${imported}`, at: locationOf(id) };

    const target = importTargetOf(symbol);

    // An import the scan cannot follow counts every tainted export of its name.
    return target === undefined ? taintedExportedNames.get(imported) : taintedSymbols.get(target);
  };
  /** Where a camera key under `root` comes from: a tainted identifier, or a call of a function that returns one. */
  const taintOf = (root: ts.Node): TaintStep | undefined => {
    const { identifiers: ids, calls: callsUnder } = taintCandidatesOf(root);

    for (const id of ids) {
      const step = identifierTaint(id);

      if (step !== undefined) return step;
    }

    for (const call of callsUnder) {
      const callee = unwrap(call.expression);

      if (ts.isPropertyAccessExpression(callee) && !taintedCallNames.has(callee.name.text)) continue;

      for (const def of calleeDefs(call)) {
        const step = taintedDefs.get(def);

        if (step !== undefined) return step;
      }
    }

    return undefined;
  };

  for (let grew = true; grew;) {
    grew = false;

    for (const declaration of variableDeclarations) {
      if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue;

      const symbol = checker.getSymbolAtLocation(declaration.name);

      if (symbol === undefined || taintedSymbols.has(symbol)) continue;

      const from = taintOf(declaration.initializer);

      if (from === undefined) continue;

      const step: TaintStep = { what: declaration.name.text, at: locationOf(declaration), from };

      taintedSymbols.set(symbol, step);

      const statement = declaration.parent.parent;

      if (
        ts.isVariableStatement(statement) &&
        hasModifier(statement, ts.SyntaxKind.ExportKeyword) &&
        !taintedExportedNames.has(declaration.name.text)
      ) {
        taintedExportedNames.set(declaration.name.text, step);
      }

      grew = true;
    }

    for (const [node, def] of defOf) {
      if (taintedDefs.has(node)) continue;

      let from: TaintStep | undefined;

      for (const returned of returnsOf(node)) {
        from = taintOf(returned);

        if (from !== undefined) break;
      }

      if (from === undefined) continue;

      taintedDefs.set(node, { what: `${def.name}()`, at: locationOf(node), from });

      for (const name of callNamesOf(def.name)) taintedCallNames.add(name);

      grew = true;
    }
  }

  /** Each call by its position, to keep {@link callsOf} in the files' order. */
  const callIndex = new Map<ts.CallExpression, number>(calls.map((call, index) => [call, index]));
  /** The calls by the name a member call is written with. */
  const memberCallsByName = new Map<string, ts.CallExpression[]>();
  /** The calls of each def by a name (`f(…)`), resolved: a name costs the checker little. */
  const identifierCallsByDef = new Map<ts.Node, ts.CallExpression[]>();

  for (const call of calls) {
    const callee = unwrap(call.expression);

    if (ts.isPropertyAccessExpression(callee)) append(memberCallsByName, callee.name.text, call);
    else if (ts.isIdentifier(callee)) {
      for (const def of calleeDefs(call)) append(identifierCallsByDef, def, call);
    }
  }

  const callsOfCache = new Map<ts.Node, readonly ts.CallExpression[]>();
  /** Every call that can run the def `node`, in the files' order: where its parameters' arguments are read from. */
  const callsOf = (node: ts.SignatureDeclaration): readonly ts.CallExpression[] => {
    const cached = callsOfCache.get(node);

    if (cached !== undefined) return cached;

    const found = [...(identifierCallsByDef.get(node) ?? [])];

    for (const name of callNamesOf(defOf.get(node)?.name ?? "")) {
      for (const call of memberCallsByName.get(name) ?? []) {
        if (calleeDefs(call).includes(node)) found.push(call);
      }
    }

    found.sort((a, b) => (callIndex.get(a) ?? 0) - (callIndex.get(b) ?? 0));
    callsOfCache.set(node, found);

    return found;
  };

  /**
   * Where `expression`'s camera key comes from, if it is one: its own taint,
   * or an argument a caller passes its parameter.
   */
  const isCameraKey = (expression: ts.Expression, visiting: Set<string>): TaintStep | undefined => {
    const own = taintOf(expression);

    if (own !== undefined) return own;

    const value = unwrap(expression);

    if (!ts.isIdentifier(value)) return undefined;

    const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration;

    if (declaration === undefined || !ts.isParameter(declaration)) return undefined;

    const def = defOf.get(declaration.parent);

    if (def === undefined) return undefined;

    const index = declaration.parent.parameters.indexOf(declaration);
    const mark = `${def.id}(${index})`;

    if (visiting.has(mark)) return undefined;

    visiting.add(mark);

    for (const call of callsOf(declaration.parent)) {
      const argument = call.arguments[index];
      const from = argument === undefined ? undefined : isCameraKey(argument, visiting);

      if (from !== undefined) {
        return { what: `passed to ${def.name}(${declaration.name.getText()})`, at: locationOf(call), from };
      }
    }

    return undefined;
  };

  for (const call of calls) {
    const name = calleeName(call);

    if (name === undefined || !options.keySenders.has(name) || call.arguments[0] === undefined) continue;

    if (options.keySenders.has(nearestDefName(call))) continue;

    const source = isCameraKey(call.arguments[0], new Set());

    if (source !== undefined) {
      record(call, "keystroke", call.getText(call.getSourceFile()).split("\n")[0].slice(0, 80), source);
    }
  }

  // --- Pass 6: every camera key tap makes the note first, with the same key (#1656).
  const keyTaps: CameraKeyTap[] = [];

  if (options.tapNote !== undefined) {
    const { name: tapNote, file: noteFile } = options.tapNote;
    const textOf = (node: ts.Node): string => node.getText(node.getSourceFile());
    const detailOf = (call: ts.CallExpression): string => textOf(call).split("\n")[0].slice(0, 80);
    const fileNameOf = (node: ts.Node): string => fileOf.get(node.getSourceFile()) ?? node.getSourceFile().fileName;
    /** The nearest function around `node` that has a body: the body a note must share with its tap. */
    const functionOf = (node: ts.Node): ts.Node | undefined => {
      for (let current = node.parent; current !== undefined; current = current.parent) {
        if (ts.isFunctionLike(current) && (current as ts.FunctionLikeDeclaration).body !== undefined) return current;
      }

      return undefined;
    };
    /** Whether a class, or a scanned class it extends, declares a member of the name; unknown bases count as none. */
    const declaresMember = (cls: ts.ClassLikeDeclaration, name: string, seen = new Set<ts.Node>()): boolean => {
      if (seen.has(cls)) return false;

      seen.add(cls);

      if (cls.members.some((member) => member.name !== undefined && propertyNameText(member.name) === name))
        return true;

      const bases = basesOf(cls);

      return bases !== "unknown" && bases.some((base) => declaresMember(base, name, seen));
    };
    /**
     * Whether a key-sending call goes to the action's own sender: on `super`,
     * bare, or on a `this` a class member binds (a method, a field's
     * initializer, an arrow taking that `this`) in a class that does not
     * declare the sender itself. A `this` anything else binds is another
     * object: in an object literal's method it is the literal, the io itself.
     * So is the `this` of a class with a sender of its own, an io written as
     * a class. Either call is plumbing to follow (#1805).
     */
    const isOwnSender = (call: ts.CallExpression): boolean => {
      const callee = unwrap(call.expression);

      if (ts.isIdentifier(callee)) return true;

      if (!ts.isPropertyAccessExpression(callee)) return false;

      const receiver = unwrap(callee.expression);

      if (receiver.kind === ts.SyntaxKind.SuperKeyword) return true;

      if (receiver.kind !== ts.SyntaxKind.ThisKeyword) return false;

      const binding = thisBindingOf(receiver);

      // A class that declares the sender itself (an io written as a class, its `tapBinding` calling its own
      // `holdBinding`) is not known to be the action: the action's sender is its package base's, declared nowhere
      // in the scanned files. That call is the class's own plumbing, to follow.
      return binding.kind === "member" && !declaresMember(binding.cls, callee.name.text);
    };
    /** The note's own definition: the function of its name `noteFile` exports. A scan told of none is broken, so it throws. */
    const noteKeys = (exportedKeysByName.get(tapNote) ?? []).filter((defKey) => defKey.startsWith(`${noteFile}#`));

    if (noteKeys.length === 0) throw new Error(`camera scan: ${noteFile} exports no function ${tapNote}`);

    /** The scanned file a relative import from `fromFile` names (`.js` read as `.ts`), or undefined for a package. */
    const importedFile = (fromFile: string, specifier: string): string | undefined => {
      if (!specifier.startsWith(".")) return undefined;

      const joined = posix.normalize(posix.join(posix.dirname(fromFile), specifier));

      return /\.[cm]?[jt]s$/.test(joined) ? joined.replace(/\.[cm]?js$/, ".ts") : `${joined}.ts`;
    };
    /**
     * Whether `call` is the note: a bare call whose callee resolves, by symbol,
     * to the exported note, under its own name or an alias of a named import
     * of it from its own file, or called in that file itself. A member of the
     * same name (`audit.noteCameraKeyTap(key)`), a local function of the name,
     * or an import of the name from another module is not the note.
     */
    const isNoteCall = (call: ts.CallExpression): boolean => {
      const callee = unwrap(call.expression);

      if (!ts.isIdentifier(callee) || call.arguments.length === 0) return false;

      const symbol = checker.getSymbolAtLocation(callee);

      if (symbol === undefined) return false;

      const own = bindingKeyOf.get(symbol);

      if (own !== undefined) return noteKeys.includes(own);

      const from = importedFromOf.get(symbol);

      if (importedNameOf.get(symbol) !== tapNote || from === undefined) return false;

      return importedFile(fileNameOf(call), from) === noteFile;
    };
    /** Every call written with the note's name, whether or not it is the note. */
    const namedNotes = calls.filter((call) => calleeName(call) === tapNote && call.arguments.length > 0);
    const notes = namedNotes.filter(isNoteCall);
    const keyText = (call: ts.CallExpression): string => textOf(unwrap(call.arguments[0]));

    /**
     * Whether `node` is written where it stands: assigned (`=`, `+=`, `++`,
     * a destructuring's target, a `for…in` / `for…of` variable) or deleted.
     */
    const isWritten = (node: ts.Node): boolean => {
      for (let current = outermost(node); ;) {
        const parent = current.parent;

        if (parent === undefined) return false;

        if (ts.isBinaryExpression(parent)) {
          const operator = parent.operatorToken.kind;

          return (
            parent.left === current &&
            operator >= ts.SyntaxKind.FirstAssignment &&
            operator <= ts.SyntaxKind.LastAssignment
          );
        }

        if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
          return parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken;
        }

        if (ts.isDeleteExpression(parent)) return true;

        if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent.initializer === current;

        // A destructuring assignment's pattern: the name is written when the pattern is.
        const inPattern =
          ts.isArrayLiteralExpression(parent) ||
          ts.isObjectLiteralExpression(parent) ||
          ts.isSpreadElement(parent) ||
          ts.isSpreadAssignment(parent) ||
          (ts.isShorthandPropertyAssignment(parent) && parent.name === current) ||
          (ts.isPropertyAssignment(parent) && parent.initializer === current);

        if (!inPattern) return false;

        current = outermost(parent);
      }
    };
    let assignedSymbols: Set<ts.Symbol> | undefined;
    /** Whether a binding is assigned anywhere after its declaration: its value can then differ between two reads. */
    const isAssignedAgain = (symbol: ts.Symbol): boolean => {
      if (assignedSymbols === undefined) {
        assignedSymbols = new Set();

        for (const id of identifiers) {
          if (!isWritten(id)) continue;

          const written = valueSymbolOf(checker, id);

          if (written !== undefined) assignedSymbols.add(written);
        }
      }

      return assignedSymbols.has(symbol);
    };
    const memberWritesCache = new Map<ts.Node, { readonly names: ReadonlySet<string>; readonly computed: boolean }>();
    /** The member names a function body writes, nested functions included, and whether it writes one by a computed name. */
    const memberWritesIn = (body: ts.Node): { readonly names: ReadonlySet<string>; readonly computed: boolean } => {
      const cached = memberWritesCache.get(body);

      if (cached !== undefined) return cached;

      const names = new Set<string>();
      let computed = false;
      const visit = (node: ts.Node): void => {
        if (ts.isPropertyAccessExpression(node) && isWritten(node)) names.add(node.name.text);
        else if (ts.isElementAccessExpression(node) && isWritten(node)) {
          const index = unwrap(node.argumentExpression);

          if (ts.isStringLiteralLike(index) || ts.isNumericLiteral(index)) names.add(index.text);
          else computed = true;
        }

        ts.forEachChild(node, visit);
      };

      visit(body);

      const writes = { names, computed };

      memberWritesCache.set(body, writes);

      return writes;
    };

    /** A key's binding: the name it is read from and the members read off it; or why the scan cannot say. */
    type KeyBinding =
      | { readonly members: readonly string[]; readonly computed: boolean; readonly id: string }
      | { readonly unsure: string };
    const UNFOLLOWED = "it is not a name or a member of one, so the scan cannot follow it";
    const symbolIds = new Map<ts.Symbol, number>();
    const idOf = (symbol: ts.Symbol): string => {
      const id = symbolIds.get(symbol) ?? symbolIds.size;

      symbolIds.set(symbol, id);

      return `#${id}`;
    };
    /**
     * Whether an import the scan cannot follow into a scanned file names
     * something its module cannot assign again, by the checker: a `const`, a
     * function, a class or an enum. One it cannot resolve at all (a
     * package's) is not shown to be.
     */
    const isConstOutside = (alias: ts.Symbol): boolean => {
      const declarations = checker.getAliasedSymbol(alias).declarations ?? [];

      return (
        declarations.length > 0 &&
        declarations.every(
          (declaration) =>
            (ts.isVariableDeclaration(declaration) && (declaration.parent.flags & ts.NodeFlags.Const) !== 0) ||
            ts.isFunctionDeclaration(declaration) ||
            ts.isClassDeclaration(declaration) ||
            ts.isEnumDeclaration(declaration),
        )
      );
    };
    /**
     * The binding a key expression reads (#1805), so a note and a tap are
     * held to the same key by what they read, not by how it is written:
     * - a name is its declaration, an import the export it names, so a
     *   block's own `const` of an outer name is another key and an import's
     *   two names are one; a `const` or `let` holding a name
     *   (`const key = settingKey`) is that name's binding, a `var` its own,
     *   and a name declared more than once is `unsure`. A name assigned again anywhere can change
     *   between the note and the tap, so the scan cannot say (`unsure`); so
     *   can an import from outside the scanned files, unless the checker
     *   shows it a `const` ({@link isConstOutside});
     * - a member (`KEYS.next`, `KEYS["next"]`, `KEYS[direction]`) is its
     *   object's binding and the member's name, or the index's binding;
     * - anything else (a call, a conditional, a template) is `unsure`: two
     *   evaluations of it need not give the same key.
     */
    const bindingOf = (expression: ts.Expression, following = new Set<ts.Symbol>()): KeyBinding => {
      const value = unwrap(expression);

      if (ts.isIdentifier(value)) {
        const named = valueSymbolOf(checker, value);

        if (named === undefined) return { unsure: UNFOLLOWED };

        const target = importTargetOf(named);

        // An import from outside the scanned files: a `let` its module assigns again reads as a plain name here.
        if (target === undefined && (named.flags & ts.SymbolFlags.Alias) !== 0 && !isConstOutside(named)) {
          return {
            unsure: "it is imported from outside the scanned files, where nothing shows it is not assigned again",
          };
        }

        const symbol = target ?? named;

        if (isAssignedAgain(symbol)) {
          return { unsure: "it is assigned again, so its value can change between the two" };
        }

        // `var key = next; … var key = previous;`: the second declaration is an assignment by another name.
        if ((symbol.declarations?.length ?? 0) > 1) {
          return { unsure: "it is declared more than once, so its value can change between the two" };
        }

        const declaration = symbol.valueDeclaration;

        if (
          declaration !== undefined &&
          ts.isVariableDeclaration(declaration) &&
          ts.isIdentifier(declaration.name) &&
          // A `var` can be read before its declaration runs, when it does not hold the name yet.
          (declaration.parent.flags & ts.NodeFlags.BlockScoped) !== 0 &&
          declaration.initializer !== undefined &&
          ts.isIdentifier(unwrap(declaration.initializer)) &&
          !following.has(symbol)
        ) {
          following.add(symbol);

          const held = bindingOf(declaration.initializer, following);

          // A name it cannot follow (assigned again) leaves the `const` its own binding: it holds what it read once.
          if (!("unsure" in held)) return held;
        }

        return { members: [], computed: false, id: idOf(symbol) };
      }

      if (ts.isPropertyAccessExpression(value) || ts.isElementAccessExpression(value)) {
        const object = bindingOf(value.expression, following);

        if ("unsure" in object) return object;

        let member: string;
        let computed = object.computed;

        if (ts.isPropertyAccessExpression(value)) member = value.name.text;
        else {
          const index = unwrap(value.argumentExpression);

          if (ts.isStringLiteralLike(index) || ts.isNumericLiteral(index)) member = index.text;
          else {
            const indexed = bindingOf(index, following);

            if ("unsure" in indexed) return indexed;

            member = `[${indexed.id}]`;
            computed = true;
          }
        }

        return { members: [...object.members, member], computed, id: `${object.id}.${JSON.stringify(member)}` };
      }

      return { unsure: UNFOLLOWED };
    };
    /**
     * A key's binding in `body`: {@link bindingOf}, and `unsure` for a
     * member that body writes. A key read by a computed name
     * (`keys[direction]`) can be any member, so any member that body writes
     * may be the one it reads.
     */
    const keyBindingIn = (call: ts.CallExpression, body: ts.Node | undefined): KeyBinding => {
      const binding = bindingOf(call.arguments[0]);

      if ("unsure" in binding || binding.members.length === 0 || body === undefined) return binding;

      const writes = memberWritesIn(body);
      const written = binding.members.find((member) => writes.names.has(member));

      if (written !== undefined) {
        return {
          unsure: `the same function body writes a member named ${written}, so its value can change between the two`,
        };
      }

      if (writes.computed) {
        return {
          unsure: "the same function body writes a member by a computed name, so its value can change between the two",
        };
      }

      if (binding.computed && writes.names.size > 0) {
        return {
          unsure:
            "it is read by a computed name and the same function body writes a member, so its value can change between the two",
        };
      }

      return binding;
    };
    /** Statement lists whose statements run in order on entry: a block, a `case` clause, a module block, the file. */
    const isStatementList = (
      node: ts.Node,
    ): node is ts.Block | ts.CaseClause | ts.DefaultClause | ts.ModuleBlock | ts.SourceFile =>
      ts.isBlock(node) ||
      ts.isCaseClause(node) ||
      ts.isDefaultClause(node) ||
      ts.isModuleBlock(node) ||
      ts.isSourceFile(node);
    /**
     * Whether the note runs on every path to the tap, conservatively: the note
     * is a statement of its own (the call, under parentheses, `void` or
     * `await` only) directly in a statement list, and the tap sits in a later
     * statement of that same list. A note under a condition, a loop, a `try`
     * or a short-circuit is not on every path, and fails (`no`). So does a
     * note that list makes once while a loop inside the later statement
     * repeats the tap (`looped`, #1805): the second turn's tap has no note of
     * its own, so the note must be inside every loop the tap is inside. A tap
     * in a loop's own header (its condition or incrementor) is repeated by
     * that loop as its body is.
     */
    const dominates = (note: ts.CallExpression, tap: ts.CallExpression): "yes" | "looped" | "no" => {
      let node: ts.Node = outermost(note);

      while (ts.isVoidExpression(node.parent) || ts.isAwaitExpression(node.parent)) node = outermost(node.parent);

      const statement = node.parent;

      if (!ts.isExpressionStatement(statement) || !isStatementList(statement.parent)) return "no";

      const list = statement.parent.statements as ts.NodeArray<ts.Statement>;
      const noteIndex = list.indexOf(statement);
      let looped = false;

      for (let current: ts.Node = tap; current.parent !== undefined; current = current.parent) {
        if (current.parent === statement.parent) {
          if (list.indexOf(current as ts.Statement) <= noteIndex) return "no";

          return looped ? "looped" : "yes";
        }

        // A loop between the tap and the note's list: it repeats the tap, and the note runs once before it.
        if (ts.isIterationStatement(current.parent, false)) looped = true;
      }

      return "no";
    };
    /**
     * The tap judged: noted when the note, with the same key by its binding
     * ({@link bindingOf}), runs before it on every path through the same
     * function body ({@link dominates}). A key whose binding the scan cannot
     * say is the same at both is not noted.
     */
    const judgeTap = (call: ts.CallExpression, source?: string): CameraKeyTap => {
      const body = functionOf(call);
      const key = keyText(call);
      const inBody = (note: ts.CallExpression): boolean => body !== undefined && functionOf(note) === body;
      const sameBody = notes.filter(inBody);
      const binding = keyBindingIn(call, body);
      const sameKey = sameBody.filter((note) => {
        const noteBinding = keyBindingIn(note, body);

        return !("unsure" in binding) && !("unsure" in noteBinding) && noteBinding.id === binding.id;
      });
      const verdicts = sameKey.map((note) => dominates(note, call));
      const noted = verdicts.includes("yes");
      let why: string | undefined;

      if (!noted) {
        const impostor = namedNotes.find((note) => inBody(note) && !notes.includes(note));

        why =
          sameBody.length === 0
            ? impostor !== undefined
              ? `${detailOf(impostor)} is not the ${tapNote} exported by ${noteFile} (a member, a local function or another module's import)`
              : `no ${tapNote}(…) in the same function body`
            : "unsure" in binding
              ? `the scan cannot tell which key ${key} is at the tap and at ${tapNote}(…): ${binding.unsure}`
              : sameKey.length === 0
                ? `${tapNote}(…) there names another key than ${key}`
                : verdicts.includes("looped")
                  ? `${tapNote}(${key}) runs once, outside a loop that repeats the tap`
                  : sameKey.some((note) => note.getStart() < call.getStart())
                    ? `${tapNote}(${key}) does not run on every path to the tap (under a condition, a loop, a try or a short-circuit)`
                    : `${tapNote}(${key}) comes after the tap`;
      }

      return {
        file: fileNameOf(call),
        line: lineOf(call.getSourceFile(), call),
        detail: detailOf(call),
        context: nearestDefName(call),
        noted,
        ...(why === undefined ? {} : { why }),
        ...(source === undefined ? {} : { source }),
      };
    };

    /** The key-sending calls each named function makes, in the functions written inside it too. */
    const senderCallsIn = new Map<ts.Node, ts.CallExpression[]>();

    for (const call of calls) {
      const name = calleeName(call);

      if (name === undefined || !options.keySenders.has(name) || call.arguments[0] === undefined) continue;

      for (let current = call.parent; current !== undefined; current = current.parent) {
        if (defOf.has(current)) {
          append(senderCallsIn, current, call);
          break;
        }
      }
    }

    let partLiterals: Set<ts.ObjectLiteralExpression> | undefined;
    /**
     * The object literals that may be only a part of the object that is used
     * (#1805): each expression some file spreads, retypes by an `as` or
     * `<T>` assertion other than `as const`, or hands to `Object.assign`,
     * traced back to the literals it can hold. A name is traced to what it
     * was declared with and what it is assigned later (a destructuring's
     * right side included), a parameter to its default and the arguments its function's calls
     * pass it (a constructor's to its `new` and `super` calls), a member to
     * what its declaration holds and what is assigned to it (by its symbol,
     * by its name where the checker has none), a call to what its functions
     * return, or to its arguments where the scan cannot see the function, and
     * a conditional or `??` / `||` / `&&` to both sides. So a literal a
     * function returns, or one passed in or stored, counts when that result,
     * parameter or field is what gets spread. Out of its sight: a part that
     * comes through an anonymous callback's parameter, a destructuring or a
     * container (an array's element, a `Map`'s value).
     */
    const findPartLiterals = (): Set<ts.ObjectLiteralExpression> => {
      const literals = new Set<ts.ObjectLiteralExpression>();
      const traced = new Set<ts.Node>();
      const tracedSymbols = new Set<ts.Symbol>();
      const tracedNames = new Set<string>();
      const pending: ts.Node[] = [];
      const news: ts.NewExpression[] = [];
      const superCalls: ts.CallExpression[] = [];
      /** What each member name is declared with or assigned: an initializer, a parameter property, an assigned value. */
      const heldByName = new Map<string, { readonly value: ts.Node; readonly member?: ts.Node }[]>();
      const collect = (node: ts.Node): void => {
        if (ts.isSpreadAssignment(node) || ts.isSpreadElement(node)) pending.push(node.expression);
        else if (
          (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) &&
          !ts.isConstTypeReference(node.type)
        ) {
          pending.push(node.expression);
        } else if (ts.isNewExpression(node)) news.push(node);
        else if (ts.isCallExpression(node)) {
          if (node.expression.kind === ts.SyntaxKind.SuperKeyword) superCalls.push(node);
          else if (/^Object\s*\.\s*assign$/.test(textOf(unwrap(node.expression)))) pending.push(...node.arguments);
        } else if (
          (ts.isPropertyDeclaration(node) || ts.isPropertyAssignment(node)) &&
          node.initializer !== undefined
        ) {
          const name = propertyNameText(node.name);

          if (name !== undefined) append(heldByName, name, { value: node.initializer });
        } else if (ts.isShorthandPropertyAssignment(node)) append(heldByName, node.name.text, { value: node.name });
        else if (ts.isParameter(node) && ts.isConstructorDeclaration(node.parent) && ts.isIdentifier(node.name)) {
          if (ts.isParameterPropertyDeclaration(node, node.parent)) append(heldByName, node.name.text, { value: node });
        } else if (
          ts.isBinaryExpression(node) &&
          node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
          (ts.isPropertyAccessExpression(unwrap(node.left)) || ts.isElementAccessExpression(unwrap(node.left)))
        ) {
          const left = unwrap(node.left) as ts.PropertyAccessExpression | ts.ElementAccessExpression;
          // `x.base = …`, and `x["base"] = …`, the same member.
          const member = ts.isPropertyAccessExpression(left) ? left.name : unwrap(left.argumentExpression);

          if (ts.isPropertyAccessExpression(left) || ts.isStringLiteralLike(member)) {
            append(heldByName, (member as ts.MemberName | ts.StringLiteralLike).text, { value: node.right, member });
          }
        }

        ts.forEachChild(node, collect);
      };

      for (const { file } of files) collect(file);

      /** What each name is assigned after its declaration: the assignment's right side, and for a pattern its values. */
      const assignedTo = new Map<ts.Symbol, ts.Node[]>();

      for (const id of identifiers) {
        if (!isWritten(id)) continue;

        const named = valueSymbolOf(checker, id);

        if (named === undefined) continue;

        const symbol = importTargetOf(named) ?? named;

        // Each assignment the name is a target of: `base = part`, and for `[base = undefined] = [part]` both the
        // default and the destructuring around it, whose right side lists what the name may take.
        for (let target: ts.Node = id; target.parent !== undefined; target = target.parent) {
          const assignment = target.parent;

          if (!ts.isBinaryExpression(assignment) || assignment.left !== target || !isWritten(target)) continue;

          const right = unwrap(assignment.right);

          append(assignedTo, symbol, right);

          if (unwrap(assignment.left as ts.Expression) !== id) {
            if (ts.isArrayLiteralExpression(right)) {
              for (const element of right.elements) append(assignedTo, symbol, element);
            }

            if (ts.isObjectLiteralExpression(right)) {
              for (const property of right.properties) {
                if (ts.isPropertyAssignment(property)) append(assignedTo, symbol, property.initializer);
                else if (ts.isShorthandPropertyAssignment(property)) append(assignedTo, symbol, property.name);
              }
            }
          }

          // A default inside a pattern is itself a target of the assignment around it; anything else ends here.
          if (!isWritten(assignment)) break;
        }
      }

      /** Whether `created` runs `cls`'s constructor: it names the class, or a subclass with no constructor of its own. */
      const constructs = (created: ts.NewExpression, cls: ts.ClassLikeDeclaration): boolean => {
        const callee = unwrap(created.expression);
        const named = ts.isIdentifier(callee)
          ? valueSymbolOf(checker, callee)
          : ts.isPropertyAccessExpression(callee)
            ? checker.getSymbolAtLocation(callee.name)
            : undefined;
        const symbol = named === undefined ? undefined : (importTargetOf(named) ?? named);
        const declarations = symbol?.declarations ?? [];

        // A class the checker cannot name: by its text, so the blind spot errs towards a part.
        if (declarations.length === 0) return cls.name !== undefined && textOf(callee).endsWith(cls.name.text);

        return declarations.some(
          (declaration) =>
            declaration === cls ||
            (ts.isClassLike(declaration) &&
              mayDerive(declaration, cls) &&
              !declaration.members.some(ts.isConstructorDeclaration)),
        );
      };
      const traceParameter = (parameter: ts.ParameterDeclaration): void => {
        const fn = parameter.parent;
        const index = fn.parameters.indexOf(parameter);
        const argumentOf = (call: ts.CallExpression | ts.NewExpression): void => {
          const argument = call.arguments?.[index];

          if (argument !== undefined) pending.push(argument);
        };

        // What the parameter holds when a call passes nothing, or `undefined`.
        if (parameter.initializer !== undefined) pending.push(parameter.initializer);

        if (ts.isConstructorDeclaration(fn)) {
          const cls = fn.parent;

          for (const created of news) if (constructs(created, cls)) argumentOf(created);

          for (const call of superCalls) {
            let owner: ts.Node | undefined = call.parent;

            while (owner !== undefined && !ts.isClassLike(owner)) owner = owner.parent;

            if (owner !== undefined && owner !== cls && mayDerive(owner, cls)) argumentOf(call);
          }
        } else if (defOf.has(fn)) {
          for (const call of callsOf(fn)) argumentOf(call);
        }
      };
      const traceSymbol = (symbol: ts.Symbol): void => {
        if (tracedSymbols.has(symbol)) return;

        tracedSymbols.add(symbol);

        for (const declaration of symbol.declarations ?? []) {
          if (ts.isParameter(declaration)) traceParameter(declaration);
          else if (ts.isShorthandPropertyAssignment(declaration)) pending.push(declaration.name);
          else if (
            (ts.isVariableDeclaration(declaration) ||
              ts.isPropertyDeclaration(declaration) ||
              ts.isPropertyAssignment(declaration)) &&
            declaration.initializer !== undefined
          ) {
            pending.push(declaration.initializer);
          }
        }

        pending.push(...(assignedTo.get(symbol) ?? []));
      };
      const traceMember = (name: ts.MemberName | undefined, text: string): void => {
        const symbol = name === undefined ? undefined : checker.getSymbolAtLocation(name);
        const declared = (symbol?.declarations ?? []).filter(
          (declaration) =>
            ts.isParameter(declaration) ||
            ts.isPropertyDeclaration(declaration) ||
            ts.isPropertyAssignment(declaration) ||
            ts.isShorthandPropertyAssignment(declaration),
        );

        // A member the checker resolves to its declarations: those, and what is assigned to that same member.
        if (symbol !== undefined && declared.length > 0 && declared.length === symbol.declarations?.length) {
          traceSymbol(symbol);

          for (const held of heldByName.get(text) ?? []) {
            if (held.member === undefined) continue;

            // A write the checker cannot name the member of counts, by its name.
            const written = checker.getSymbolAtLocation(held.member);

            if (written === undefined || written === symbol) pending.push(held.value);
          }

          return;
        }

        if (tracedNames.has(text)) return;

        tracedNames.add(text);

        for (const held of heldByName.get(text) ?? []) pending.push(held.value);
      };

      for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
        if (traced.has(node)) continue;

        traced.add(node);

        if (ts.isParameter(node)) {
          traceParameter(node);
          continue;
        }

        const value = unwrap(node as ts.Expression);

        if (ts.isObjectLiteralExpression(value)) literals.add(value);
        else if (ts.isIdentifier(value)) {
          const named = valueSymbolOf(checker, value);

          if (named !== undefined) traceSymbol(importTargetOf(named) ?? named);
        } else if (ts.isPropertyAccessExpression(value)) traceMember(value.name, value.name.text);
        else if (ts.isElementAccessExpression(value)) {
          const index = unwrap(value.argumentExpression);

          if (ts.isStringLiteralLike(index)) traceMember(undefined, index.text);
        } else if (ts.isCallExpression(value)) {
          const defs = calleeDefs(value);

          if (defs.length === 0) pending.push(...value.arguments);
          else for (const def of defs) pending.push(...returnsOf(def));
        } else if (ts.isConditionalExpression(value)) pending.push(value.whenTrue, value.whenFalse);
        else if (ts.isBinaryExpression(value)) pending.push(value.left, value.right);
        else if (ts.isAwaitExpression(value)) pending.push(value.expression);
      }

      return literals;
    };
    /** Whether an object literal may be only a part of the object that is used: its own type then says nothing. */
    const mayBePart = (literal: ts.ObjectLiteralExpression): boolean => {
      partLiterals ??= findPartLiterals();

      return partLiterals.has(literal);
    };

    /**
     * The functions that can stand behind a key-sending call on another
     * object (`io.tapBinding(key)`): what the checker says the call can run
     * ({@link calleeDefs}), less each member whose class or object literal
     * cannot stand behind the receiver's type ({@link canStandBehind}). Where
     * the checker resolves the member, that changes nothing. Where it falls
     * back to every function of the name (an io typed by an interface), it
     * leaves the ones an object of that type can hold: another action's io,
     * of another shape, is not this one's. A function a field or property of
     * the call's name holds (`tapBinding: this.forward`) is judged by that
     * field's or property's owner, not its own. A member of the name in a
     * literal that may be only a part is added whatever the call resolved
     * to. Under type parameters, or
     * behind `any`, every one stays; so does one whose object literal may be
     * only a part of the io ({@link mayBePart}), and the receiver is read by
     * its own type and by the type an assertion gives it, either way.
     */
    const standingDefs = (call: ts.CallExpression): readonly ts.SignatureDeclaration[] => {
      const callee = unwrap(call.expression);
      const resolved = calleeDefs(call);

      if (!ts.isPropertyAccessExpression(callee)) return resolved;

      // A literal that may be only a part of the receiver ({@link mayBePart}) is a candidate whatever the checker
      // resolved the call to: behind a receiver typed by a class it resolves to the class's own member and its
      // stand-ins, none of which is a literal lacking the class's other members.
      const partOf = (holder: ts.Node | undefined): boolean =>
        holder?.parent !== undefined && ts.isObjectLiteralExpression(holder.parent) && mayBePart(holder.parent);
      const name = callee.name.text;
      const defs = [
        ...new Set([
          ...resolved,
          ...membersNamed(name).filter((def) => partOf(holderOf(def))),
          ...aliasesNamed(name).filter(partOf).flatMap(aliasDefs),
        ]),
      ];

      if (defs.length === 0 || inGenericContext(callee)) return defs;

      // `(io as Other).tapBinding(key)`: the object is what `io` was, and the member read is `Other`'s.
      const receivers = [...new Set([callee.expression, unwrap(callee.expression)])].map((node) => {
        const type = typeChecker.getTypeAtLocation(node);

        return (type.flags & ts.TypeFlags.TypeParameter) !== 0
          ? (typeChecker.getBaseConstraintOfType(type) ?? type)
          : type;
      });
      const standsBehind = (holder: ts.Node | undefined): boolean => {
        const owner = holder?.parent;

        if (owner !== undefined && ts.isObjectLiteralExpression(owner)) {
          if (mayBePart(owner)) return true;

          // The checker reads a literal where it is written as fresh, and refuses one with a member the receiver's
          // type does not name (an io with a `holdBinding` beside its `tapBinding`). Handed on, it is that type's:
          // so it also stands when it has each member the receiver's type names, of a type that fits.
          const literal = typeChecker.getTypeAtLocation(owner);
          const hasEachMember = (receiver: ts.Type): boolean => {
            const members = typeChecker.getPropertiesOfType(receiver);

            return (
              members.length > 0 &&
              members.every((member) => {
                const own = literal.getProperty(member.name);

                if (own === undefined) return (member.flags & ts.SymbolFlags.Optional) !== 0;

                return typeChecker.isTypeAssignableTo(
                  typeChecker.getTypeOfSymbol(own),
                  typeChecker.getTypeOfSymbol(member),
                );
              })
            );
          };

          if (receivers.some(hasEachMember)) return true;
        }

        return receivers.some((receiver) => canStandBehind(holder, receiver));
      };
      const heldBy = aliasesNamed(callee.name.text).filter(standsBehind);

      return defs.filter(
        (def) => standsBehind(holderOf(def)) || heldBy.some((alias) => aliasDefs(alias).includes(def)),
      );
    };

    /**
     * The taps a key-sending call on another object reaches (#1805): each
     * function that can stand behind it ({@link standingDefs}) is plumbing,
     * and every key-sending call in it is either a tap on the action's own
     * sender, or a call on another object, followed in turn. Each tap comes
     * with the way to it, the plumbing calls between, as `<file>:<line>`. A
     * plumbing call nothing scanned stands behind, and a function that can
     * stand behind one and makes no key-sending call, are kept apart from
     * the taps: one route reaching a noted tap says nothing of those.
     */
    const tapsBehind = (
      send: ts.CallExpression,
    ): {
      readonly taps: readonly { call: ts.CallExpression; via: readonly string[] }[];
      /** The plumbing calls nothing scanned stands behind: a route whose tap, if any, is out of sight. */
      readonly unfollowed: readonly { call: ts.CallExpression; via: readonly string[] }[];
      /**
       * The functions that can stand behind a call on the way and make no
       * key-sending call: where such a one hands the key (a helper that is
       * no key sender, a callback from outside the scanned files) is out of
       * sight, and so is its tap, if any.
       */
      readonly silent: readonly { def: ts.SignatureDeclaration; behind: ts.CallExpression; via: readonly string[] }[];
      readonly through: string[];
    } => {
      const taps: { call: ts.CallExpression; via: readonly string[] }[] = [];
      const unfollowed: { call: ts.CallExpression; via: readonly string[] }[] = [];
      const silent: { def: ts.SignatureDeclaration; behind: ts.CallExpression; via: readonly string[] }[] = [];
      const through: string[] = [];
      const followed = new Set<ts.Node>();
      const follow = (call: ts.CallExpression, via: readonly string[]): void => {
        const defs = standingDefs(call);

        if (defs.length === 0 && call !== send) unfollowed.push({ call, via: via.slice(0, -1) });

        for (const def of defs) {
          if (followed.has(def)) continue;

          followed.add(def);
          through.push(locationOf(def));

          const inners = senderCallsIn.get(def) ?? [];

          if (inners.length === 0) silent.push({ def, behind: call, via });

          for (const inner of inners) {
            if (isOwnSender(inner)) taps.push({ call: inner, via });
            else follow(inner, [...via, locationOf(inner)]);
          }
        }
      };

      follow(send, [locationOf(send)]);

      return { taps, unfollowed, silent, through };
    };

    const judged = new Set<ts.CallExpression>();
    const reportedSilent = new Set<ts.Node>();

    for (const call of calls) {
      const name = calleeName(call);

      if (name === undefined || !options.keySenders.has(name) || call.arguments[0] === undefined) continue;

      if (options.keySenders.has(nearestDefName(call)) || !isCameraKey(call.arguments[0], new Set())) continue;

      if (isOwnSender(call)) {
        if (!judged.has(call)) keyTaps.push(judgeTap(call));

        judged.add(call);
        continue;
      }

      const { taps, unfollowed, silent, through } = tapsBehind(call);

      if (taps.length === 0) {
        const callee = unwrap(call.expression);
        const followedThrough = through.length === 0 ? "" : ` (followed through ${through.join(", ")})`;

        keyTaps.push({
          file: fileNameOf(call),
          line: lineOf(call.getSourceFile(), call),
          detail: detailOf(call),
          context: nearestDefName(call),
          noted: false,
          why: `nothing that can stand behind ${textOf(callee)} taps a key on the action's own sender${followedThrough}, so the note cannot be checked`,
        });
        continue;
      }

      for (const tap of taps) {
        if (!judged.has(tap.call)) keyTaps.push(judgeTap(tap.call, tap.via.join(" → ")));

        judged.add(tap.call);
      }

      // Another route reached a tap, and this one hands the key where the scan cannot follow: reported, never passed.
      for (const lost of unfollowed) {
        if (judged.has(lost.call)) continue;

        judged.add(lost.call);
        keyTaps.push({
          file: fileNameOf(lost.call),
          line: lineOf(lost.call.getSourceFile(), lost.call),
          detail: detailOf(lost.call),
          context: nearestDefName(lost.call),
          noted: false,
          why: `nothing that can stand behind ${textOf(unwrap(lost.call.expression))} taps a key on the action's own sender (reached from ${lost.via.join(" → ")}), so the note cannot be checked`,
        });
      }

      // Likewise a function that can stand behind a call on the way and hands the key to no key sender.
      for (const lost of silent) {
        if (reportedSilent.has(lost.def)) continue;

        reportedSilent.add(lost.def);
        keyTaps.push({
          file: fileNameOf(lost.def),
          line: lineOf(lost.def.getSourceFile(), lost.def),
          detail: textOf(lost.def).split("\n")[0].slice(0, 80),
          context: defOf.get(lost.def)?.name ?? nearestDefName(lost.def),
          noted: false,
          why: `it can stand behind ${textOf(unwrap(lost.behind.expression))} and hands the key to no key sender (reached from ${lost.via.join(" → ")}), so the note cannot be checked`,
        });
      }
    }

    keyTaps.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }

  sends.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

  const wrappers: string[] = [];

  for (const [node, indexes] of wrapperIndexes) {
    const def = defOf.get(node);

    if (def !== undefined) wrappers.push(...[...indexes].map((index) => `${def.name}(${index})`));
  }

  return {
    files: files.map(({ name }) => name),
    waiterCalls: waiterCalls.length,
    wrappers: wrappers.sort(),
    sends,
    stateCalls,
    keyTaps,
  };
}
