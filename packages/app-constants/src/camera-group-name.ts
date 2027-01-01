/**
 * When two spellings of a camera group's name are the same name (#1653). A
 * stored name is matched against the session's own by this, on the plugin's
 * side and in the settings pages alike.
 */

/**
 * Names the sim, or an older saved list, spells differently from their
 * canonical name: one capture reports `Pit Lane2` where every other one says
 * `Pit Lane 2` (#958).
 */
const LEGACY_NAMES: ReadonlyMap<string, string> = new Map([["Pit Lane2", "Pit Lane 2"]]);

/** The same in lower case, for {@link foldCameraGroupName}. */
const LEGACY_NAMES_FOLDED: ReadonlyMap<string, string> = new Map(
  [...LEGACY_NAMES].map(([variant, canonical]) => [variant.toLowerCase(), canonical.toLowerCase()]),
);

/**
 * The canonical spelling. Every other name is returned as it is, neither
 * trimmed nor in another case: a camera file's names are the user's. A `Map`,
 * so that a name such as `constructor` is never looked up on a prototype.
 */
export function normalizeCameraGroupName(name: string): string {
  return LEGACY_NAMES.get(name) ?? name;
}

/**
 * The name for a comparison in any case. Two names that fold alike name the
 * same group unless a session holds both, when only an exact match tells them
 * apart.
 */
export function foldCameraGroupName(name: string): string {
  const lower = name.toLowerCase();

  return LEGACY_NAMES_FOLDED.get(lower) ?? lower;
}

/**
 * Whether `stored` is `name` with its accented letters lost: builds before #1916
 * kept U+FFFD in place of each letter outside ASCII of a legacy-mode session.
 */
export function isNameWithLostLetters(stored: string, name: string): boolean {
  return (
    stored !== name &&
    stored.length === name.length &&
    stored.split("").every((letter, i) => letter === name[i] || (letter === "\ufffd" && name[i] > "\x7f"))
  );
}
