/**
 * The install report (spec §3): one per UTC day the plugin ran while opted
 * in, under a random install id (pseudonymous).
 *
 * It never holds a track, a car, an individual session or a day's event type
 * (spec §1): presses, dial ticks and callouts heard are counted here and only
 * here, split by the scheduled length of the session they happened in.
 *
 * Shapes. Every count is an array of flat objects, unique by its key fields
 * and capped, so it maps onto a BigQuery `REPEATED RECORD` column as it is;
 * `settings` and `bindings` are flat maps, stored as `JSON` (spec §9).
 */
import { z } from "zod";

import {
  BindingKeySchema,
  CountSchema,
  DateSchema,
  DeviceModelSchema,
  ErrorKindSchema,
  InstallIdSchema,
  ModeSchema,
  SettingPathSchema,
  SettingValueSchema,
  SimIdSchema,
  SlugSchema,
  UncontrolledStringSchema,
  uniqueArray,
} from "./fields.js";
import {
  BINDING_STATES,
  CHANNELS,
  DISPLAY_UNITS,
  EVENT_MIX_TRAITS,
  LAYOUT_SURFACES,
  NATIVE_ADDON_KINDS,
  NO_SIM,
  OS_RELEASE_PATTERN,
  PLUGIN_VERSION_PATTERN,
  PRESS_SURFACES,
  RACE_LENGTH_TRAITS,
  REPORTED_MINUTES_STEP,
  SCHEDULED_LENGTHS,
  SESSION_KINDS,
  SESSION_LENGTH_KEYS,
  TEAM_TRAITS,
  VOICE_PACK_CUSTOM,
  VOICE_PACK_NONE,
  VOICE_PACK_PATTERN,
} from "./vocabulary.js";

// ---------------------------------------------------------------------------
// Caps
// ---------------------------------------------------------------------------

/** Entry caps of the install report's arrays and maps. Sized well above a heavy user's day. */
export const INSTALL_REPORT_CAPS = Object.freeze({
  devices: 32,
  layout: 500,
  presses: 1000,
  dialTicks: 500,
  callouts: 1000,
  settings: 500,
  actionSettings: 2000,
  /** Distinct numeric values per action and setting path; the rest fold into one `other` entry. */
  numericValuesPerPath: 20,
  bindings: 512,
  nativeAddons: 8,
  errors: 200,
});

/** A day has 1440 minutes; a minute counter cannot exceed it. */
export const MINUTES_PER_DAY = 24 * 60;

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

const key = (...parts: readonly unknown[]): string => JSON.stringify(parts);

/** The facts `plugin-runtime`'s `readBuildInfo` reads. */
export const BuildInfoSchema = z
  .object({
    pluginVersion: z.string().regex(PLUGIN_VERSION_PATTERN),
    channel: z.enum(CHANNELS),
    /** `getPluginPlatform()`: `stream-deck`, `mirabox`, `ulanzi`. */
    platform: SlugSchema,
    /** The deck host software (`adapter.hostApplication`), `null` when the adapter cannot name it. */
    host: z
      .object({
        name: UncontrolledStringSchema,
        version: UncontrolledStringSchema.nullable(),
      })
      .strict()
      .nullable(),
    /** `os.release()`. */
    windows: z.string().regex(OS_RELEASE_PATTERN),
    /** `os.arch()`. */
    arch: SlugSchema,
  })
  .strict();

/** Per device model, the number of distinct decks seen that day. */
export const DeviceEntrySchema = z.object({ model: DeviceModelSchema, decks: CountSchema }).strict();

/** Per action, mode and surface, the number of distinct contexts that appeared that day. */
export const LayoutEntrySchema = z
  .object({ action: SlugSchema, mode: ModeSchema, surface: z.enum(LAYOUT_SURFACES), contexts: CountSchema })
  .strict();

/** Per action, mode, surface and session length key, the number of presses. */
export const PressEntrySchema = z
  .object({
    action: SlugSchema,
    mode: ModeSchema,
    surface: z.enum(PRESS_SURFACES),
    length: z.enum(SESSION_LENGTH_KEYS),
    count: CountSchema,
  })
  .strict();

/** Per action, mode and session length key, the absolute dial rotation ticks. */
export const DialTickEntrySchema = z
  .object({ action: SlugSchema, mode: ModeSchema, length: z.enum(SESSION_LENGTH_KEYS), ticks: CountSchema })
  .strict();

/** Per Race Engineer contract id (or `other`) and session length key, the callouts started on the Voice bus. */
export const CalloutEntrySchema = z
  .object({ callout: SlugSchema, length: z.enum(SESSION_LENGTH_KEYS), count: CountSchema })
  .strict();

/** Plugin process minutes and sim-connected minutes, each a multiple of {@link REPORTED_MINUTES_STEP}. */
export const MinutesSchema = z
  .object({
    plugin: CountSchema.max(MINUTES_PER_DAY).multipleOf(REPORTED_MINUTES_STEP),
    sim: CountSchema.max(MINUTES_PER_DAY).multipleOf(REPORTED_MINUTES_STEP),
  })
  .strict();

/**
 * The day's reported sessions as two separate tallies, by kind and by
 * scheduled length; never by event type, and never the joint (spec §1).
 */
export const SessionTalliesSchema = z
  .object({
    byKind: uniqueArray(
      z.object({ kind: z.enum(SESSION_KINDS), count: CountSchema }).strict(),
      SESSION_KINDS.length,
      (entry) => entry.kind,
    ),
    byScheduled: uniqueArray(
      z.object({ scheduled: z.enum(SCHEDULED_LENGTHS), count: CountSchema }).strict(),
      SCHEDULED_LENGTHS.length,
      (entry) => entry.scheduled,
    ),
  })
  .strict();

/** The 28-day traits, each `none` until its window holds five sessions. */
export const TraitsSchema = z
  .object({
    raceLength: z.enum(RACE_LENGTH_TRAITS),
    eventMix: z.enum(EVENT_MIX_TRAITS),
    team: z.enum(TEAM_TRAITS),
  })
  .strict();

/** Global settings that pass the type rule, path → value. */
export const SettingsMapSchema = z
  .record(SettingPathSchema, SettingValueSchema)
  .refine((map) => Object.keys(map).length <= INSTALL_REPORT_CAPS.settings, {
    message: `more than ${INSTALL_REPORT_CAPS.settings} settings`,
  });

/** Per action, setting path and value, the number of contexts holding it. */
export const ActionSettingEntrySchema = z
  .object({ action: SlugSchema, path: SettingPathSchema, value: SettingValueSchema, contexts: CountSchema })
  .strict();

/** Refuses an action and path with more distinct numeric values than the cap. */
function numericValuesCapped(
  entries: readonly z.output<typeof ActionSettingEntrySchema>[],
  ctx: z.RefinementCtx,
): void {
  const perPath = new Map<string, number>();

  for (const entry of entries) {
    if (typeof entry.value !== "number") continue;

    const pathKey = key(entry.action, entry.path);
    const count = (perPath.get(pathKey) ?? 0) + 1;

    perPath.set(pathKey, count);

    if (count === INSTALL_REPORT_CAPS.numericValuesPerPath + 1) {
      ctx.addIssue({
        code: "custom",
        message: `more than ${INSTALL_REPORT_CAPS.numericValuesPerPath} numeric values for ${entry.action} ${entry.path}`,
      });
    }
  }
}

export const ActionSettingsSchema = uniqueArray(ActionSettingEntrySchema, INSTALL_REPORT_CAPS.actionSettings, (entry) =>
  key(entry.action, entry.path, entry.value),
).superRefine(numericValuesCapped);

/** Per known binding key, how it is bound; never the key, modifiers, code or role. */
export const BindingsMapSchema = z
  .record(BindingKeySchema, z.enum(BINDING_STATES))
  .refine((map) => Object.keys(map).length <= INSTALL_REPORT_CAPS.bindings, {
    message: `more than ${INSTALL_REPORT_CAPS.bindings} bindings`,
  });

/** `<pack>::<voice>`, `custom` or `none`. */
export const VoicePackSchema = z.union([
  z.string().regex(VOICE_PACK_PATTERN),
  z.literal(VOICE_PACK_CUSTOM),
  z.literal(VOICE_PACK_NONE),
]);

/** Per native addon, how it loaded. */
export const NativeAddonEntrySchema = z.object({ addon: SlugSchema, kind: z.enum(NATIVE_ADDON_KINDS) }).strict();

/** Per code-owned error kind, a count. */
export const ErrorEntrySchema = z.object({ kind: ErrorKindSchema, count: CountSchema }).strict();

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

/** The install report, schema 1. */
export const InstallReportV1Schema = z
  .object({
    installId: InstallIdSchema,
    /** The UTC day covered. */
    date: DateSchema,
    build: BuildInfoSchema,
    /** The sim connected that day, or {@link NO_SIM}. */
    sim: z.union([SimIdSchema, z.literal(NO_SIM)]),
    devices: uniqueArray(DeviceEntrySchema, INSTALL_REPORT_CAPS.devices, (entry) => entry.model),
    layout: uniqueArray(LayoutEntrySchema, INSTALL_REPORT_CAPS.layout, (entry) =>
      key(entry.action, entry.mode, entry.surface),
    ),
    presses: uniqueArray(PressEntrySchema, INSTALL_REPORT_CAPS.presses, (entry) =>
      key(entry.action, entry.mode, entry.surface, entry.length),
    ),
    dialTicks: uniqueArray(DialTickEntrySchema, INSTALL_REPORT_CAPS.dialTicks, (entry) =>
      key(entry.action, entry.mode, entry.length),
    ),
    callouts: uniqueArray(CalloutEntrySchema, INSTALL_REPORT_CAPS.callouts, (entry) =>
      key(entry.callout, entry.length),
    ),
    minutes: MinutesSchema,
    sessions: SessionTalliesSchema,
    traits: TraitsSchema,
    settings: SettingsMapSchema,
    actionSettings: ActionSettingsSchema,
    bindings: BindingsMapSchema,
    voicePack: VoicePackSchema,
    displayUnits: z.enum(DISPLAY_UNITS),
    nativeAddons: uniqueArray(NativeAddonEntrySchema, INSTALL_REPORT_CAPS.nativeAddons, (entry) => entry.addon),
    errors: uniqueArray(ErrorEntrySchema, INSTALL_REPORT_CAPS.errors, (entry) => entry.kind),
  })
  .strict();

export type InstallReportV1 = z.output<typeof InstallReportV1Schema>;
export type BuildInfoV1 = z.output<typeof BuildInfoSchema>;
export type PressEntry = z.output<typeof PressEntrySchema>;
export type DialTickEntry = z.output<typeof DialTickEntrySchema>;
export type CalloutEntry = z.output<typeof CalloutEntrySchema>;
export type LayoutEntry = z.output<typeof LayoutEntrySchema>;
export type DeviceEntry = z.output<typeof DeviceEntrySchema>;
export type ActionSettingEntry = z.output<typeof ActionSettingEntrySchema>;
export type ErrorEntry = z.output<typeof ErrorEntrySchema>;
export type NativeAddonEntry = z.output<typeof NativeAddonEntrySchema>;
export type SessionTallies = z.output<typeof SessionTalliesSchema>;
export type Traits = z.output<typeof TraitsSchema>;
