/**
 * The names, allow-list and bypass report behind
 * `scripts/settings-write-funnel.test.mjs` (#1794): every place a non-test
 * source under `packages/*\/src` reaches a deck context's `setSettings`, and
 * whether that place is one of the files allowed to.
 *
 * Every plugin-side settings write goes through the per-context record,
 * `ContextSettings` in `packages/deck-core/src/context-settings.ts`, which
 * applies it onto the newest settings: `BaseAction`'s `updateSettings`,
 * `seedSettings` and `migrationUpdate`, and the `SettingsWriter` an action binds
 * for a dial surface. The deck adapters (`packages/deck-adapter-*\/src/**`)
 * implement the method and forward it to their hosts. Nothing else may call
 * it: a write built from an event's payload can revert a newer settings change
 * and drop the `addedWithVersion` stamp. `packages/pi-components` is scanned
 * like everything else, with no exemption. Design record:
 * docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md,
 * §5.
 *
 * What a use is (a call or any other access, an element access, a
 * destructuring, a reflective read), what is a declaration instead, which files
 * are sources and which are tests (never scanned) are decided in
 * `scripts/lib/member-use-scan.mjs`, which the deck image funnel (#1670) shares.
 *
 * The guard landed before the writers moved (#1927), with a pending list of
 * the writers still outside the funnel; #1928 and #1929 moved them all and
 * deleted it, so {@link bypassProblems} now fails any use.
 */
import { findMemberUses, formatUse } from "./member-use-scan.mjs";

/** The deck-context method that writes an action's settings. */
export const SETTINGS_WRITE_METHODS = Object.freeze(["setSettings"]);

/** The one deck-core file allowed: `ContextSettings`, the per-context record every write goes through. */
export const FUNNEL_FILE = "packages/deck-core/src/context-settings.ts";

const ADAPTER_SOURCE = /^packages\/deck-adapter-[^/]+\/src\//;

/** The spec a failure points at. */
const SPEC = "docs/superpowers/specs/2026-11-29-issue-1794-settings-writes-onto-newest.md §5";

/** What a writer outside the funnel should do instead. */
const MOVE_IT =
  "write through BaseAction's updateSettings, seedSettings or migrationUpdate, or the SettingsWriter the owning " +
  "action binds for a dial surface, never a context's setSettings";

/** True when `file` (repo-relative, `/`-separated) may use `setSettings`. */
export function isAllowedFile(file) {
  return file === FUNNEL_FILE || ADAPTER_SOURCE.test(file);
}

/**
 * Every use of `setSettings` under `<root>/packages/*\/src`, split into the
 * ones outside the allowed files (`bypasses`) and the ones inside (`allowed`).
 *
 * @param {string} root
 * @returns {ReturnType<typeof findMemberUses>}
 */
export function findSettingsWriteUses(root) {
  return findMemberUses(root, SETTINGS_WRITE_METHODS, isAllowedFile);
}

/**
 * The uses outside the allowed files, as `file:line name (shape)`.
 *
 * @param {string} root
 * @returns {string[]}
 */
export function findSettingsWriteBypasses(root) {
  return findSettingsWriteUses(root).bypasses.map(formatUse);
}

/** `line 12 (access)` or `lines 12 (access), 40 (destructuring)`. */
function describeLines(uses) {
  const lines = uses.map(({ line, shape }) => `${line} (${shape})`).join(", ");

  return `${uses.length === 1 ? "line" : "lines"} ${lines}`;
}

/**
 * One line per file with a use outside the allowed files, naming its lines and
 * what to do instead. Pure, so the controls can feed it synthetic uses.
 *
 * @param {{ file: string, line: number, name: string, shape: string }[]} bypasses
 * @returns {string[]} Sorted by file; empty when there is no bypass.
 */
export function bypassProblems(bypasses) {
  const byFile = new Map();
  for (const use of bypasses) {
    if (!byFile.has(use.file)) byFile.set(use.file, []);
    byFile.get(use.file).push(use);
  }

  return [...byFile.keys()]
    .sort()
    .map(
      (file) => `${file}: setSettings outside the funnel at ${describeLines(byFile.get(file))} — ${MOVE_IT} (${SPEC})`,
    );
}
