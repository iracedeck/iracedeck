/**
 * The deprecation registry (issue #1813): which actions and modes are being
 * replaced, and what replaces each.
 *
 * Two readers, which is why it lives in this leaf: deck-core's key-image
 * funnel in the plugin draws a corner badge on a key a rule matches (dial
 * screens follow with #1670's dial funnel), and
 * the Property Inspector's `ird-deprecation-notice` (bundled into
 * `pi-components.js`) names the replacement in a banner. Both run the one
 * matcher below over the context's RAW stored settings, so they cannot decide
 * differently. Nothing here knows a sim; a second sim's actions would add
 * entries.
 *
 * The entries are held to the code by tests outside this package, which alone
 * can see the actions: `iracing-actions`' `actions/deprecations.test.ts`
 * (every stored value parses through the owning schema to the canonical value,
 * `unsetValue` is the schema default, every choice is a real option with its
 * exact label) and `plugin-runtime`'s `actions.test.ts` (every UUID is
 * registered, every `actionName` is the manifests' `Name`).
 *
 * Adding a deprecation is one entry. A rule exists only where there is
 * something to move to: a mode with no equivalent in the replacement is not
 * marked, since a badge that cannot say "use this instead" only worries the
 * user.
 */

/** Where a deprecated value is stored, on which surface. */
export interface DeprecatedSetting {
  readonly surface: "key" | "dial";
  /** Dotted paths into the context's own settings; the rule matches when ANY holds one of `values`. */
  readonly paths: readonly string[];
  /** The value the action reads when a path holds nothing (its schema default). */
  readonly unsetValue: string;
  /** Every stored spelling that means the deprecated mode, legacy aliases included. */
  readonly values: readonly string[];
  /**
   * Further settings that must ALSO hold, each read exactly like the main one
   * (e.g. a key's Direction, when a Mode's replacement depends on it). The
   * rule matches only when its main paths match AND every condition holds.
   */
  readonly also?: readonly DeprecatedCondition[];
}

/** One more stored setting a rule needs, for a mode whose replacement depends on it. */
export interface DeprecatedCondition {
  /** A dotted path into the context's own settings, read like a {@link DeprecatedSetting} path. */
  readonly path: string;
  /** The value the action reads when the path holds nothing (its schema default). */
  readonly unsetValue: string;
  /** Every stored spelling the condition accepts, legacy aliases included. */
  readonly values: readonly string[];
}

/** What to use instead: an action, and the value and PI label of the choice to make in it. */
export interface DeprecationReplacement {
  /** What the tests key on: registration, manifest name, PI template. */
  readonly actionUuid: string;
  /** The action's name as the deck software lists it, e.g. "Replay Control". */
  readonly actionName: string;
  readonly choice?: { readonly field: "Mode" | "Gesture"; readonly value: string; readonly label: string };
}

export interface Deprecation {
  /** Stable, kebab-case: "replay-navigation-next-lap". */
  readonly id: string;
  readonly actionUuids: readonly string[];
  /** The release that first marks it, e.g. "3.10.0". */
  readonly deprecatedIn: string;
  /** Absent: the whole action, on every surface and in every mode. */
  readonly setting?: DeprecatedSetting;
  readonly replacement: DeprecationReplacement;
}

// The UUIDs are written out rather than imported: this package imports nothing.
const REPLAY_NAVIGATION = "com.iracedeck.sd.core.replay-navigation";
const REPLAY_SPEED = "com.iracedeck.sd.core.replay-speed";
const REPLAY_TRANSPORT = "com.iracedeck.sd.core.replay-transport";
const CAMERA_CYCLE_LEGACY = "com.iracedeck.sd.core.camera-cycle";
const CAMERA_CONTROLS = "com.iracedeck.sd.core.camera-focus";
const REPLAY_CONTROL = "com.iracedeck.sd.core.replay-control";

/** Replay Control on its key, set to the Mode with this value and dropdown label. */
function replayControlMode(value: string, label: string): DeprecationReplacement {
  return { actionUuid: REPLAY_CONTROL, actionName: "Replay Control", choice: { field: "Mode", value, label } };
}

/** A key mode of one legacy action, stored at one root-level setting. */
function keyMode(
  id: string,
  actionUuid: string,
  path: string,
  unsetValue: string,
  values: readonly string[],
  replacement: DeprecationReplacement,
): Deprecation {
  return {
    id,
    actionUuids: [actionUuid],
    deprecatedIn: "3.10.0",
    setting: { surface: "key", paths: [path], unsetValue, values },
    replacement,
  };
}

/** Replay Navigation (`navigation`, default `next-session`). */
function replayNavigation(value: string, replacement: DeprecationReplacement): Deprecation {
  return keyMode(`replay-navigation-${value}`, REPLAY_NAVIGATION, "navigation", "next-session", [value], replacement);
}

/** Replay Speed (`direction`, default `increase`). */
function replaySpeed(value: string, replacement: DeprecationReplacement): Deprecation {
  return keyMode(`replay-speed-${value}`, REPLAY_SPEED, "direction", "increase", [value], replacement);
}

/** Replay Transport (`transport`, default `play`). */
function replayTransport(value: string, replacement: DeprecationReplacement): Deprecation {
  return keyMode(`replay-transport-${value}`, REPLAY_TRANSPORT, "transport", "play", [value], replacement);
}

/** Every deprecation, in registry order (the order `matchDeprecations` keeps within each kind). */
export const DEPRECATIONS: readonly Deprecation[] = [
  // Replay Navigation: every mode Replay Control covers. Set Play Position,
  // Search Session Time and Erase Tape have no Replay Control mode, so no rule.
  replayNavigation("next-session", replayControlMode("next-session", "Next Session")),
  replayNavigation("prev-session", replayControlMode("prev-session", "Previous Session")),
  replayNavigation("next-lap", replayControlMode("next-lap", "Next Lap")),
  replayNavigation("prev-lap", replayControlMode("prev-lap", "Previous Lap")),
  replayNavigation("next-incident", replayControlMode("next-incident", "Next Incident")),
  replayNavigation("prev-incident", replayControlMode("prev-incident", "Previous Incident")),
  replayNavigation("jump-to-start", replayControlMode("jump-to-beginning", "Jump to Beginning")),
  replayNavigation("jump-to-end", replayControlMode("jump-to-live", "Jump to Live")),

  // Replay Speed
  replaySpeed("increase", replayControlMode("speed-increase", "Increase Speed (Slow-Mo)")),
  replaySpeed("decrease", replayControlMode("speed-decrease", "Decrease Speed (Slow-Mo)")),

  // Replay Transport (Niklas, 2026-11-28): Pause sends the same plain pause as
  // Replay Control's Stop, so it points there; Play has no one-press
  // equivalent and points at the Play / Pause toggle, which the website says.
  replayTransport("play", replayControlMode("play-pause", "Play / Pause")),
  replayTransport("pause", replayControlMode("stop", "Stop")),
  replayTransport("stop", replayControlMode("stop", "Stop")),
  replayTransport("fast-forward", replayControlMode("fast-forward", "Fast Forward")),
  replayTransport("rewind", replayControlMode("rewind", "Rewind")),
  replayTransport("slow-motion", replayControlMode("slow-motion", "Slow Motion")),
  replayTransport("frame-forward", replayControlMode("frame-forward", "Frame Forward")),
  replayTransport("frame-backward", replayControlMode("frame-backward", "Frame Backward")),

  // Camera Cycle (Legacy): the whole action. The key keeps its own Mode in
  // Camera Controls, so the replacement names no choice. #1806 adds the
  // Camera Controls car-mode rules (key `target`, dial `dial.mode` and the
  // gesture slots) for both Camera Controls UUIDs; a setting rule is returned
  // before this one, so a legacy key on a moved mode points at Replay Control.
  {
    id: "camera-cycle-legacy",
    actionUuids: [CAMERA_CYCLE_LEGACY],
    deprecatedIn: "3.10.0",
    replacement: { actionUuid: CAMERA_CONTROLS, actionName: "Camera Controls" },
  },
];

/** What one dotted path reads: a string, `absent` (nothing stored), or `invalid` (anything else). */
type PathRead =
  { readonly kind: "string"; readonly value: string } | { readonly kind: "absent" } | { readonly kind: "invalid" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one dotted path through own properties only, so a path segment never
 * reaches `Object.prototype`. A segment that is missing or `undefined` is
 * `absent` (the action reads its schema default); a present non-string leaf,
 * or a present intermediate that is not a plain object, is `invalid`.
 */
function readPath(settings: Record<string, unknown>, path: string): PathRead {
  let current: unknown = settings;

  for (const segment of path.split(".")) {
    if (!isRecord(current)) return { kind: "invalid" };

    if (!Object.prototype.hasOwnProperty.call(current, segment)) return { kind: "absent" };

    current = current[segment];

    if (current === undefined) return { kind: "absent" };
  }

  return typeof current === "string" ? { kind: "string", value: current } : { kind: "invalid" };
}

/**
 * Whether the stored value at one path is one of `values`: an absent path
 * reads as `unsetValue`, a non-string or a throwing read matches nothing.
 */
function pathHolds(
  settings: Record<string, unknown>,
  path: string,
  unsetValue: string,
  values: readonly string[],
): boolean {
  try {
    const read = readPath(settings, path);

    if (read.kind === "invalid") return false;

    return values.includes(read.kind === "absent" ? unsetValue : read.value);
  } catch {
    // A throwing getter (or a proxy trap) on the stored object: no match.
    return false;
  }
}

/**
 * Whether one setting rule holds for these settings: ANY of its paths holds
 * one of its values, and every `also` condition holds, each read the same way.
 */
function settingMatches(setting: DeprecatedSetting, settings: unknown): boolean {
  if (!isRecord(settings)) return false;

  if (!setting.paths.some((path) => pathHolds(settings, path, setting.unsetValue, setting.values))) return false;

  return (setting.also ?? []).every((condition) =>
    pathHolds(settings, condition.path, condition.unsetValue, condition.values),
  );
}

/**
 * The rules that hold for one context's settings on one surface, most specific
 * first: every setting rule that matches, in registry order, then every
 * whole-action rule, in registry order. The caller hands in the rules of the
 * context's own action UUID; this function does not filter by UUID.
 *
 * `settings` is the context's raw stored object. A path that holds nothing
 * reads as the rule's `unsetValue`. A non-object `settings` (an `undefined`
 * before the first appear), a getter that throws or a non-string value at a
 * path matches no setting rule. A rule with `also` conditions matches only
 * when each of them holds too, read the same way. Pure; never throws.
 */
export function matchDeprecations(
  rules: readonly Deprecation[],
  surface: "key" | "dial",
  settings: unknown,
): readonly Deprecation[] {
  const settingRules: Deprecation[] = [];
  const wholeActionRules: Deprecation[] = [];

  for (const rule of rules) {
    if (rule.setting === undefined) {
      wholeActionRules.push(rule);
    } else if (rule.setting.surface === surface && settingMatches(rule.setting, settings)) {
      settingRules.push(rule);
    }
  }

  return [...settingRules, ...wholeActionRules];
}
