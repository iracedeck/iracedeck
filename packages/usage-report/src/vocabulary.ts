/**
 * The closed vocabularies and the string grammars of the wire (spec §3).
 *
 * Two kinds of string field exist. A **closed enum** is a list this package
 * spells out; a new member is a new schema version. A **slug-shaped** field
 * (an action key, a mode, a device model, a callout id, an error kind, a sim,
 * a track or car id, a setting path, a binding key) takes any value of its
 * grammar, so a new action, deck model or sim reaches the table without a
 * release of the endpoint. Nothing else is a string, apart from the few the
 * client cannot control the content of (a track's name, a car class, the deck
 * host's name), which are capped and refused with a control character.
 */

/** The schema version of the report envelope the client sends (2 since #1883). */
export const USAGE_REPORT_SCHEMA_VERSION = 2;

/**
 * The schema version of the erase request the client sends. Apart from
 * {@link USAGE_REPORT_SCHEMA_VERSION}, since the two bodies change on their own:
 * an endpoint that knows no erase of version 2 would refuse Delete my data.
 */
export const USAGE_ERASE_SCHEMA_VERSION = 1;

// ---------------------------------------------------------------------------
// Grammars
// ---------------------------------------------------------------------------

/** A slug: lowercase letters, digits, `.`, `_`, `:` and `-`, starting with a letter or digit, at most 64 characters. */
export const SLUG_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;

/**
 * A sim id, the catalog's sim-id grammar: lowercase letters, digits and
 * hyphens, starting with a letter or digit, at most 32 characters. The same
 * shape as `@iracedeck/track-store`'s `isTrackDataSim` and `IRACING_SIM_ID`.
 */
export const SIM_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** A sim's own id for a track or a car, written as a string (`"341"`). */
export const SIM_OBJECT_ID_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** A device model, `<host>:<model>` (`elgato:stream-deck-plus`, `mirabox:unknown`). A slug with exactly one colon. */
export const DEVICE_MODEL_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}:[a-z0-9][a-z0-9.-]{0,30}$/;

/**
 * A setting path: dot-joined identifiers (`dial.pressAction`,
 * `calloutEnabledBlueFlag`). Not a slug, because the schemas' keys are
 * camelCase; still code-owned, since the walk reports only keys of a schema's
 * shape. Each segment starts with a letter, so no passthrough-style `_key`
 * and no `__proto__` is a path.
 */
export const SETTING_PATH_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}(?:\.[A-Za-z][A-Za-z0-9_]{0,63}){0,7}$/;

/** A setting path's whole length cap. */
export const MAX_SETTING_PATH_LENGTH = 128;

/**
 * A reported setting's string value: a member of a closed enum the schema
 * declares (or of a `usageMeta.closedOutput` list). Enum members are
 * code-owned, so the grammar allows the case they are written in.
 */
export const SETTING_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

/** A key binding's settings key (`blackBoxLapTiming`), as `key-bindings.json` names it. */
export const BINDING_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/**
 * An error kind: a boundary or producer name (a slug without a colon), then
 * optionally `:` and a code-owned sub key, which may be camelCase because the
 * event bus's sub key is a catalog event name (`event-bus:pitLane.entered`).
 */
export const ERROR_KIND_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}(?::[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/;

/** A plugin version: semver, at most 64 characters. */
export const PLUGIN_VERSION_PATTERN =
  /^(?=.{5,64}$)(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** `os.release()` and similar dotted version strings. */
export const OS_RELEASE_PATTERN = /^[0-9A-Za-z._+-]{1,64}$/;

/** `<pack>::<voice>`: a voice from the official catalog or the bundled pack. */
export const VOICE_PACK_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}::[a-z0-9][a-z0-9-]{0,63}$/;

/** An install id: a UUID v4, lowercase, as `crypto.randomUUID()` writes it. One spelling per id. */
export const INSTALL_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The cap on a string the client cannot control the content of (a track's name, a car class). */
export const MAX_UNCONTROLLED_STRING_LENGTH = 100;

/** A Unicode control character (category Cc: C0, DEL and C1). */
// eslint-disable-next-line no-control-regex -- the point of the pattern is to find control characters
export const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f-\u009f]/;

// ---------------------------------------------------------------------------
// Reserved values
// ---------------------------------------------------------------------------

/** The wire's word for "a value outside the known list": an unknown mode, callout, event type, kind or warning. */
export const OTHER = "other";

/** The mode an action with no mode field reports. */
export const NO_MODE = "-";

/** The install report's `sim` on a day without a sim connection. */
export const NO_SIM = "none";

/** The session length key of a count made while no session was open. */
export const NO_SESSION = "no-session";

// ---------------------------------------------------------------------------
// Closed enums
// ---------------------------------------------------------------------------

/** The event type of a session; `other` is the wire's name for a descriptor's `null`. */
export const EVENT_TYPES = ["official", "hosted", "league", "ai", "test", OTHER] as const;
export type EventType = (typeof EVENT_TYPES)[number];

/** The kind of a session; `other` is the wire's name for a descriptor's `null`. */
export const SESSION_KINDS = ["test", "practice", "qualifying", "race", "replay", OTHER] as const;
export type WireSessionKind = (typeof SESSION_KINDS)[number];

/** The length buckets, shortest first; each bucket's lower edge is inclusive (`bucketSeconds`). */
export const LENGTH_BUCKETS = ["lt20m", "20-45m", "45-90m", "90m-3h", "3-6h", "gt6h"] as const;
export type LengthBucket = (typeof LENGTH_BUCKETS)[number];

/** A session with no time limit: `laps-only` (a lap limit and no time limit) or `unlimited` (neither). */
export const UNTIMED_LENGTHS = ["laps-only", "unlimited"] as const;
export type UntimedLength = (typeof UNTIMED_LENGTHS)[number];

/**
 * A session's scheduled length as the install report keys and tallies it: a
 * bucket of its scheduled minutes ({@link ScheduledMinutes}), or an
 * {@link UntimedLength}.
 */
export const SCHEDULED_LENGTHS = [...LENGTH_BUCKETS, ...UNTIMED_LENGTHS] as const;
export type ScheduledLength = (typeof SCHEDULED_LENGTHS)[number];

/** The step the session report's scheduled minutes are rounded to (Niklas, 2026-11-30). */
export const SCHEDULED_MINUTES_STEP = 5;

/**
 * The step the install report's `minutes.plugin` and `minutes.sim` are
 * rounded to (Niklas, 2026-11-30, spec §3); the schema refuses any other
 * value, as it does a scheduled length off {@link SCHEDULED_MINUTES_STEP}.
 */
export const REPORTED_MINUTES_STEP = 5;

/** The smallest scheduled minutes a time-limited session reports: a positive limit never reads as 0. */
export const MIN_SCHEDULED_MINUTES = SCHEDULED_MINUTES_STEP;

/**
 * The largest scheduled minutes the session report carries: a week, which is
 * where iRacing's unlimited-time sentinel starts (`IRSDK_UNLIMITED_TIME`,
 * 604 800 s). A longer limit is reported as this value.
 */
export const MAX_SCHEDULED_MINUTES = 7 * 24 * 60;

/**
 * The session report's scheduled length: whole minutes, a multiple of
 * {@link SCHEDULED_MINUTES_STEP} from {@link MIN_SCHEDULED_MINUTES} to
 * {@link MAX_SCHEDULED_MINUTES}, or an {@link UntimedLength}. Only the session
 * report is this fine; every install report value is its {@link ScheduledLength}.
 */
export type ScheduledMinutes = number | UntimedLength;

/** The session report's `driven` when the player's car was on track for under a minute, and always for a replay. */
export const DRIVEN_NONE = "none";

/**
 * The step the session report's driven minutes are rounded UP to (Niklas,
 * 2026-12-06, #1933): one to five minutes on track is 5.
 */
export const DRIVEN_MINUTES_STEP = 5;

/** The smallest driven minutes a report carries: a minute on track or more is never 0. */
export const MIN_DRIVEN_MINUTES = DRIVEN_MINUTES_STEP;

/** The largest driven minutes a report carries: a week, as for the scheduled minutes; a longer time is held to it. */
export const MAX_DRIVEN_MINUTES = MAX_SCHEDULED_MINUTES;

/**
 * The session report's driven time (#1933): whole minutes on track, a
 * multiple of {@link DRIVEN_MINUTES_STEP} from {@link MIN_DRIVEN_MINUTES} to
 * {@link MAX_DRIVEN_MINUTES}, or {@link DRIVEN_NONE}.
 */
export type DrivenMinutes = number | typeof DRIVEN_NONE;

/** The largest lap limit the session report carries (#1933); a longer limit is held to it. */
export const MAX_SCHEDULED_LAPS = 10_000;

/** How many stops of a race did something (#1883): exact up to two, then `3+` (`stopRangeOf`). */
export const STOP_RANGES = ["none", "1", "2", "3+"] as const;
export type StopRange = (typeof STOP_RANGES)[number];

/** Roughly how many incidents of one value the player had in a race (#1883, `incidentRangeOf`). */
export const INCIDENT_RANGES = ["none", "1-2", "3+"] as const;
export type IncidentRange = (typeof INCIDENT_RANGES)[number];

/** What splits the install report's counts: the open session's scheduled length, or `no-session`. */
export const SESSION_LENGTH_KEYS = [...SCHEDULED_LENGTHS, NO_SESSION] as const;
export type SessionLengthKey = (typeof SESSION_LENGTH_KEYS)[number];

/** The 28-day race-length trait. */
export const RACE_LENGTH_TRAITS = ["sprint", "mid", "endurance", "mixed", "none"] as const;
export type RaceLengthTrait = (typeof RACE_LENGTH_TRAITS)[number];

/** The 28-day event-mix trait. */
export const EVENT_MIX_TRAITS = ["official", "league", "hosted", "ai", "mixed", "none"] as const;
export type EventMixTrait = (typeof EVENT_MIX_TRAITS)[number];

/** The 28-day team trait. */
export const TEAM_TRAITS = ["solo", "team", "mixed", "none"] as const;
export type TeamTrait = (typeof TEAM_TRAITS)[number];

/** How a known key binding is set: never the key itself. */
export const BINDING_STATES = ["unbound", "keyboard", "simhub"] as const;
export type BindingState = (typeof BINDING_STATES)[number];

/** The release channel of the build. */
export const CHANNELS = ["stable", "prerelease"] as const;
export type Channel = (typeof CHANNELS)[number];

/** The sim's last reported display units. */
export const DISPLAY_UNITS = ["metric", "imperial", "unknown"] as const;
export type DisplayUnits = (typeof DISPLAY_UNITS)[number];

/** Where an action sits on the deck. */
export const LAYOUT_SURFACES = ["key", "dial"] as const;
export type LayoutSurface = (typeof LAYOUT_SURFACES)[number];

/** Where a press happened. */
export const PRESS_SURFACES = ["key", "dial", "touch"] as const;
export type PressSurface = (typeof PRESS_SURFACES)[number];

/**
 * How a native component loaded; never its error text. `native`, `mock` and
 * `load-failed` are `NativeLoadStatus.kind` (#1373); `blocked` is a failed load
 * Windows application control refused; `disabled` is a component the build
 * turned off (the PNG rasterizer without `pngRasterization`).
 */
export const NATIVE_ADDON_KINDS = ["native", "mock", "load-failed", "blocked", "disabled"] as const;
export type NativeAddonKind = (typeof NATIVE_ADDON_KINDS)[number];

/** The voice pack when it is not a catalogued `<pack>::<voice>`. */
export const VOICE_PACK_CUSTOM = "custom";
export const VOICE_PACK_NONE = "none";

// ---------------------------------------------------------------------------
// Predicates the client filters with before it builds a report
// ---------------------------------------------------------------------------

/** Whether `value` is a slug ({@link SLUG_PATTERN}). */
export function isSlug(value: unknown): value is string {
  return typeof value === "string" && SLUG_PATTERN.test(value);
}

/** Whether `value` is a setting path the wire accepts ({@link SETTING_PATH_PATTERN}). */
export function isSettingPath(value: unknown): value is string {
  return typeof value === "string" && value.length <= MAX_SETTING_PATH_LENGTH && SETTING_PATH_PATTERN.test(value);
}

/** Whether `value` is a setting value the wire accepts: a boolean, a finite number or a {@link SETTING_VALUE_PATTERN} string. */
export function isSettingValue(value: unknown): value is boolean | number | string {
  if (typeof value === "boolean") return true;

  if (typeof value === "number") return Number.isFinite(value);

  return typeof value === "string" && SETTING_VALUE_PATTERN.test(value);
}
