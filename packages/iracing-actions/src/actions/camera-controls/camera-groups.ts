/**
 * The camera groups the settings offer (#803), and the ones a session has.
 * Everything here goes by a group's name, which is what the settings store:
 * the sim numbers its groups per content (#958). How a name finds its group is
 * the contract's (`matchCameraGroup`), one rule for the presses, the icons and
 * Auto Group.
 */
import { normalizeCameraGroupName } from "@iracedeck/app-constants";
import { matchCameraGroup, resolveCameraGroups } from "@iracedeck/sim-contract";

/** A group with the number the sim gives it in this session. */
export interface NumberedGroup {
  readonly groupNum: number;
  readonly groupName: string;
}

/**
 * @internal Exported for testing
 *
 * Per-action / global settings key for camera group subset selection.
 */
export const CAMERA_GROUPS_SETTING_KEY = "cameraGroupSubset";

/**
 * @internal Exported for testing
 *
 * All known iRacing camera group names. The last five (#958) exist only on some
 * content — TV Static and TV Mixed on most, TV4 / Spotter / Spectator on the oval
 * and dirt captures — so they are listed but never enabled by default.
 */
export const DEFAULT_CAMERA_GROUPS = [
  "Nose",
  "Gearbox",
  "Roll Bar",
  "LF Susp",
  "LR Susp",
  "Gyro",
  "RF Susp",
  "RR Susp",
  "Cockpit",
  "Scenic",
  "TV1",
  "TV2",
  "TV3",
  "Pit Lane",
  "Pit Lane 2",
  "Chopper",
  "Blimp",
  "Chase",
  "Far Chase",
  "Rear Chase",
  "TV Static",
  "TV Mixed",
  "TV4",
  "Spotter",
  "Spectator",
];

/**
 * @internal Exported for testing
 *
 * Default enabled camera groups (used when no per-action or legacy global setting is saved).
 */
export const DEFAULT_ENABLED_GROUPS = ["Nose", "Cockpit", "Chase", "TV1", "TV2", "TV3"];

/**
 * @internal Exported for testing
 *
 * Change Camera's stored value → group name. The numbers are this plugin's own
 * enumeration (the PI dropdown's values), never the sim's — the sim renumbers
 * its groups per content, so a press resolves the NAME against the session. New
 * groups only ever go on the end (#958): inserting one would repoint every saved
 * Change Camera key.
 */
export const CHANGE_CAMERA_GROUPS: Readonly<Record<number, string>> = {
  1: "Nose",
  2: "Gearbox",
  3: "Roll Bar",
  4: "LF Susp",
  5: "LR Susp",
  6: "Gyro",
  7: "RF Susp",
  8: "RR Susp",
  9: "Cockpit",
  10: "Blimp",
  11: "Chopper",
  12: "Chase",
  13: "Far Chase",
  14: "Rear Chase",
  15: "Pit Lane",
  16: "Pit Lane 2",
  17: "TV1",
  18: "TV2",
  19: "TV3",
  20: "Scenic",
  21: "TV Static",
  22: "TV Mixed",
  23: "TV4",
  24: "Spotter",
  25: "Spectator",
};

/**
 * @internal Exported for testing
 *
 * The session's groups by the names the settings use, so that nobody after
 * this sees another spelling.
 */
export function normalizeSessionGroups<Group extends NumberedGroup>(sessionGroups: readonly Group[]): Group[] {
  return sessionGroups.map((group) => ({ ...group, groupName: normalizeCameraGroupName(group.groupName) }));
}

/** What a list of names comes to in one session. Expects `normalizeSessionGroups` output. */
export interface ResolvedGroupSubset<Group extends NumberedGroup> {
  /** The groups they name, each once and in the session's order. */
  readonly groups: Group[];
  /** Names the session has no group for. */
  readonly missing: string[];
  /** Names several groups differ from only in case, which are left out. */
  readonly ambiguous: string[];
}

/**
 * @internal Exported for testing
 */
export function resolveSessionGroups<Group extends NumberedGroup>(
  names: readonly string[],
  sessionGroups: readonly Group[],
): ResolvedGroupSubset<Group> {
  const inSession = sessionGroups.map(({ groupName }) => groupName);
  const { indexes, ambiguous } = resolveCameraGroups(inSession, names);

  return {
    groups: indexes.map((index) => sessionGroups[index]),
    missing: names.filter((name) => matchCameraGroup(inSession, name).kind === "absent"),
    ambiguous: [...ambiguous],
  };
}

/**
 * @internal Exported for testing
 *
 * Parse a camera group subset value (JSON string or object) into a list of enabled group names.
 * Returns undefined when the value is missing or unparseable, so the caller can distinguish
 * "no setting stored" from "all groups disabled".
 */
export function parseGroupSubset(raw: string | Record<string, unknown> | undefined): string[] | undefined {
  let subset: Record<string, unknown> | undefined;

  if (typeof raw === "string" && raw) {
    try {
      subset = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  } else if (typeof raw === "object" && raw !== null) {
    subset = raw as Record<string, unknown>;
  }

  // Only a plain name→boolean map is a valid subset — a malformed shape (e.g.
  // `groups: "Nose"`, whose Object.entries would yield numeric character keys)
  // must fall back like a missing setting, not read as "nothing enabled".
  const rawGroups = subset?.groups;

  if (typeof rawGroups !== "object" || rawGroups === null || Array.isArray(rawGroups)) {
    return undefined;
  }

  const groups = rawGroups as Record<string, unknown>;

  return Object.entries(groups)
    .filter(([, isEnabled]) => isEnabled === true)
    .map(([name]) => normalizeCameraGroupName(name));
}
