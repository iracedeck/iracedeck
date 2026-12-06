/**
 * The names, allow-list and pending check behind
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
 * The guard lands before the writers move, so the test names every remaining
 * one on a pending list, `PENDING_1794` (repo-relative file → its number of
 * uses), which {@link pendingProblems} holds the tree to in both directions.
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
 * Holds the bypasses to the pending list, both ways. Pure, so the controls can
 * feed it a synthetic use list and a synthetic list.
 *
 * Fails, one line each, naming the file, its lines and what to do:
 *
 * - a bypass in a file the list does not name;
 * - a listed file with more uses than its entry;
 * - an entry whose count no longer matches because uses went (fewer, or none):
 *   a moved writer leaves the list in the same change;
 * - an entry that is not a positive whole number.
 *
 * @param {{ file: string, line: number, name: string, shape: string }[]} bypasses
 * @param {Readonly<Record<string, number>>} pending Repo-relative file → its number of uses.
 * @returns {string[]} Sorted by file; empty when the tree matches the list exactly.
 */
export function pendingProblems(bypasses, pending) {
  const byFile = new Map();
  for (const use of bypasses) {
    if (!byFile.has(use.file)) byFile.set(use.file, []);
    byFile.get(use.file).push(use);
  }
  const files = [...new Set([...byFile.keys(), ...Object.keys(pending)])].sort();
  const shrinkRule = "WI 2 and WI 3 each remove their entries; whichever merges last deletes the list";
  const problems = [];

  for (const file of files) {
    const uses = byFile.get(file) ?? [];
    const listed = Object.hasOwn(pending, file);
    const allowed = pending[file];

    if (listed && !(Number.isInteger(allowed) && allowed > 0)) {
      problems.push(
        `${file}: PENDING_1794 lists ${JSON.stringify(allowed)}, which is not a positive whole number of setSettings ` +
          `uses; the file has ${uses.length}${uses.length > 0 ? ` (${describeLines(uses)})` : ""}`,
      );
      continue;
    }

    if (!listed) {
      problems.push(
        `${file}: setSettings outside the funnel at ${describeLines(uses)}, and the file is not on PENDING_1794 — ` +
          `${MOVE_IT} (${SPEC}). PENDING_1794 may only shrink: ${shrinkRule}`,
      );
    } else if (uses.length > allowed) {
      problems.push(
        `${file}: ${uses.length} setSettings uses outside the funnel (${describeLines(uses)}), but PENDING_1794 ` +
          `allows ${allowed} — ${MOVE_IT} (${SPEC}). PENDING_1794 may only shrink: ${shrinkRule}`,
      );
    } else if (uses.length < allowed) {
      const fix =
        uses.length === 0 ? "delete the entry" : `shrink the entry to ${uses.length} (left at ${describeLines(uses)})`;
      problems.push(
        `${file}: PENDING_1794 lists ${allowed} setSettings uses, but the file has ${uses.length} — a writer moved ` +
          `onto the funnel, so ${fix} in the same change. ${shrinkRule}`,
      );
    }
  }

  return problems;
}
