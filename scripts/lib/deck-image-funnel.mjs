/**
 * The names and allow-list behind `scripts/deck-image-funnel.test.mjs` (#1670):
 * every place a non-test source under `packages/*\/src` reaches a deck
 * context's image methods — `setDialCanvas`, `setImage` and `setFeedback` — and
 * whether that place is one of the files allowed to.
 *
 * Every dial frame and key image goes through `BaseAction`'s funnels in
 * `packages/deck-core/src/base-action.ts`, and the deck adapters
 * (`packages/deck-adapter-*\/src/**`) implement the methods and forward them to
 * their hosts; nothing else may call them. Design record:
 * docs/superpowers/specs/2026-11-09-issue-1670-dial-screen-funnel.md, §4.
 *
 * What a use is (an access, an element access, a destructuring, a reflective
 * read), what is a declaration instead, which files are sources and which are
 * tests are decided in `scripts/lib/member-use-scan.mjs`, which the settings
 * write funnel (#1794) and the persisted-file funnel (#1741) share. This module
 * holds only the guard's own names and allow-list.
 */
import { findMemberUses, formatUse } from "./member-use-scan.mjs";

/** The deck-context methods that put an image on a key or a dial. */
export const IMAGE_METHODS = Object.freeze(["setDialCanvas", "setImage", "setFeedback"]);

/** The one deck-core file allowed: `BaseAction`'s key and dial funnels and the flag frames. */
export const FUNNEL_FILE = "packages/deck-core/src/base-action.ts";

const ADAPTER_SOURCE = /^packages\/deck-adapter-[^/]+\/src\//;

/** True when `file` (repo-relative, `/`-separated) may use the image methods. */
export function isAllowedFile(file) {
  return file === FUNNEL_FILE || ADAPTER_SOURCE.test(file);
}

/**
 * Every use of an image method under `<root>/packages/*\/src`, split into the
 * ones outside the allowed files (`bypasses`) and the ones inside (`allowed`).
 *
 * @param {string} root
 * @returns {ReturnType<typeof findMemberUses>}
 */
export function findFunnelUses(root) {
  return findMemberUses(root, IMAGE_METHODS, isAllowedFile);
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
