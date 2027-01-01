/**
 * Finding and stepping through a session's camera groups by name (#714), for
 * the sim's side that switches the camera and the buttons that show where a
 * press leads: one walk, so that the two can't differ. `groups` is always the
 * session's list, as `camera.groups` of the state has it.
 */
import { foldCameraGroupName, isNameWithLostLetters, normalizeCameraGroupName } from "@iracedeck/app-constants";

/** What looking a name up found: one group, by its place in the list, none, or several that differ from it only in case. */
export type CameraGroupMatch =
  | { readonly kind: "found"; readonly index: number }
  | { readonly kind: "absent" }
  | { readonly kind: "ambiguous"; readonly indexes: readonly number[] };

/**
 * The group a stored or typed name names (#1653). An exact match counts first,
 * then one in any case: a typed `dynamictv` finds `DynamicTV`. Where several
 * differ from the name only in case, none is chosen. A name stored with its
 * accented letters lost (#1916) is tried last.
 */
export function matchCameraGroup(groups: readonly string[], name: string): CameraGroupMatch {
  const exact = groups.indexOf(normalizeCameraGroupName(name));

  if (exact !== -1) return { kind: "found", index: exact };

  const folded = foldCameraGroupName(name);
  const sameFold = groups.flatMap((group, index) => (foldCameraGroupName(group) === folded ? [index] : []));
  const indexes =
    sameFold.length > 0
      ? sameFold
      : groups.flatMap((group, index) => (isNameWithLostLetters(name, group) ? [index] : []));

  if (indexes.length === 0) return { kind: "absent" };

  return indexes.length === 1 ? { kind: "found", index: indexes[0] } : { kind: "ambiguous", indexes };
}

/** What a list of names comes to in one session. */
export interface ResolvedCameraGroups {
  /** The groups they name, each once and in the session's order. */
  readonly indexes: readonly number[];
  /** The names left out because several groups differ from them only in case. A name the session lacks is just left out. */
  readonly ambiguous: readonly string[];
}

export function resolveCameraGroups(groups: readonly string[], names: readonly string[]): ResolvedCameraGroups {
  const found = new Set<number>();
  const ambiguous: string[] = [];

  for (const name of names) {
    const match = matchCameraGroup(groups, name);

    if (match.kind === "found") found.add(match.index);
    else if (match.kind === "ambiguous") ambiguous.push(name);
  }

  return { indexes: [...found].sort((a, b) => a - b), ambiguous };
}

/**
 * Where one step among `names` leads from the group at `current`, which need
 * not be one of them: the nearest that way, and round at the end. `-1` for a
 * current group that isn't known. `null` when the session has none of them.
 */
export function stepCameraGroup(
  groups: readonly string[],
  current: number,
  names: readonly string[],
  direction: "next" | "previous",
): number | null {
  const { indexes } = resolveCameraGroups(groups, names);

  if (indexes.length === 0) return null;

  return direction === "next"
    ? (indexes.find((index) => index > current) ?? indexes[0])
    : (indexes.findLast((index) => index < current) ?? indexes[indexes.length - 1]);
}
