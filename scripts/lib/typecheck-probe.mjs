/**
 * The typecheck guard's probe file, named in one place (#1394, #1655).
 *
 * `scripts/typecheck-script-coverage.test.mjs` proves a package's typecheck
 * covers its tests by writing a file that cannot compile beside them, running the
 * package's own script, and deleting it again. The probe has to sit in the live
 * tree and be named `*.test.ts`, so that it is picked up exactly the way a real
 * test is; anything else reading that tree from disk while it is there sees it
 * too. It is never a source, so each reader leaves it out by this exact basename,
 * never by a pattern that could swallow a real file:
 *
 * - `vitest.config.ts` excludes it, so it is never collected as a test;
 * - `scripts/turbo-inputs.test.mjs` drops it from every tsconfig program it
 *   reads, so a probe on disk is never reported as a compiled file turbo does
 *   not hash (#1655);
 * - `.gitignore` ignores it, by a literal line the guard holds to this name.
 *
 * A probe is on disk while a guard run is probing, and after a run killed between
 * writing and deleting it, until the next run removes that orphan. Taking the
 * guard's lock (`probe-lock.mjs`) would cover the first case only, which is why
 * readers exclude the name instead.
 */

/** The probe's file name. */
export const PROBE_BASENAME = "__typecheck_coverage_probe__.test.ts";

/**
 * Whether `file` is the probe: its last path segment, after `/` or `\`, is
 * exactly `PROBE_BASENAME`.
 *
 * @param {string} file
 */
export function isTypecheckProbe(file) {
  return file.split(/[\\/]/).at(-1) === PROBE_BASENAME;
}
