import type { ILogger } from "@iracedeck/logger";
import type { z } from "zod";

/**
 * Parses an action's stored settings so that one invalid field falls back to
 * its own default and nothing else changes (#1850).
 *
 * The usual `safeParse(raw)`, then `parse({})` on failure, throws the whole
 * object away for one bad value: a Frame Number of `-5` on a Set Play Position
 * key turned the key into Next Session, its Mode included. Here a failed parse
 * removes only the values its issues point at and parses again, so each of
 * those fields takes its schema default (or stays unset, when optional) and
 * every valid field — the Mode first of all — is kept.
 *
 * What it removes, per issue:
 *
 * - The value at the issue's path, from the deepest plain object on that path
 *   (a value inside an array removes the array's key, since splicing an
 *   element would shift its siblings onto other indices).
 * - When removing that made no progress — the path was already removed, or
 *   pointed at nothing, as a required field with no default does — the
 *   path's top-level key instead.
 * - When even that made no progress, or an issue has no path (the input as a
 *   whole is wrong), the result is `schema.parse({})`, as before. A non-object
 *   input goes there at once.
 *
 * The fallback lives here rather than as a `.catch` on each field, so the
 * schema itself stays strict: a check that asks the schema whether it accepts
 * a value — the deprecation registry's (#1813) — still hears a rejection
 * instead of the default the field would have been caught to.
 *
 * It only parses: the caller's stored settings are never written back or
 * mutated (the input is copied before anything is removed), so the user's
 * stored value stays as they left it and a later fix of the bad field in the
 * Property Inspector takes effect at once.
 *
 * @param schema The action's settings schema.
 * @param raw The stored settings as the host delivered them.
 * @param onDropped Called once with each removed path (`"frameNumber"`,
 *   `"titleOverrides.fontSize"`) when anything was removed, for the caller's
 *   log; never called when the settings parse as they are.
 */
export function parseKeepingValidFields<Schema extends z.ZodType>(
  schema: Schema,
  raw: unknown,
  onDropped?: (paths: readonly string[]) => void,
): z.output<Schema> {
  const first = schema.safeParse(raw);

  if (first.success) return first.data;

  if (!isPlainObject(raw)) return schema.parse({});

  const working = cloneOrUndefined(raw);

  // Settings arrive as JSON, so this holds only for a value nothing can copy
  // (a function, say): fall back as the whole-object parse always did.
  if (working === undefined) return schema.parse({});

  const removed = new Set<string>();
  let issues = first.error.issues;

  // Each pass removes at least one new path or gives up, so the loop ends
  // within one pass per path the input could hold; the cap only bounds a
  // schema whose refinements keep inventing new paths.
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    let progressed = false;

    for (const issue of issues) {
      const path = issue.path.map(String);

      if (path.length === 0) return schema.parse({});

      if (removeAt(working, path, removed) || removeAt(working, path.slice(0, 1), removed)) progressed = true;
    }

    if (!progressed) break;

    const next = schema.safeParse(working);

    if (next.success) {
      onDropped?.([...removed]);

      return next.data;
    }

    issues = next.error.issues;
  }

  return schema.parse({});
}

const MAX_PASSES = 16;

/**
 * The `onDropped` every action passes (#1863): one debug line naming the
 * stored fields that fell back to their defaults, so a key that looks reset
 * can be explained from the user's log.
 */
export function debugDroppedFields(logger: Pick<ILogger, "debug">): (paths: readonly string[]) => void {
  return (paths) => logger.debug(`Invalid settings fell back to their defaults: ${paths.join(", ")}`);
}

/**
 * Removes the value at `path` from the deepest plain object on it, recording
 * the removed path; false when that made no progress.
 */
function removeAt(root: Record<string, unknown>, path: readonly string[], removed: Set<string>): boolean {
  let container: Record<string, unknown> = root;
  let depth = 0;

  // Walk down while the next value is a plain object and a key remains below it.
  while (depth < path.length - 1) {
    const next = container[path[depth]];

    if (!isPlainObject(next)) break;

    container = next;
    depth++;
  }

  const key = path[depth];
  const removedPath = path.slice(0, depth + 1).join(".");

  if (removed.has(removedPath) || !Object.hasOwn(container, key)) return false;

  delete container[key];
  removed.add(removedPath);

  return true;
}

/** A deep copy of `value`, or undefined when it holds something `structuredClone` cannot copy. */
function cloneOrUndefined(value: Record<string, unknown>): Record<string, unknown> | undefined {
  try {
    return structuredClone(value);
  } catch {
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}
