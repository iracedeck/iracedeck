/**
 * Sealing a day (spec §5.5): today's aggregate, plus what is read at the
 * moment of sealing (global settings, bindings, voice pack, units, native
 * addons, the 28-day traits), becomes the day's install report.
 *
 * Pure: {@link sealDay} reads only its arguments. It builds the report,
 * truncates it to every cap of `InstallReportV1Schema`, and validates it; an
 * invalid report is `null` with a debug line, never queued.
 *
 * **Truncation is deterministic.** Each capped array keeps its highest counts,
 * ties broken by the entry's key fields; a map without counts (settings,
 * bindings) keeps the first paths in code-unit order. A report still over
 * `ENVELOPE_PACKING_BYTES` as a one-report envelope then loses its lowest
 * entries of `actionSettings`, then `layout`, and, only if both are empty and
 * it is still over, of `callouts`, `dialTicks` and `presses` in that order,
 * until it fits.
 *
 * **Action settings** are aggregated per action, path and value over the
 * day's contexts, as each was last seen that day. A path with more than
 * `INSTALL_REPORT_CAPS.numericValuesPerPath` distinct numbers keeps the most
 * held and folds the rest into one `other` value.
 */
import type { UnitSystem } from "@iracedeck/app-constants";
import { canSendByScanCode } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import { silentLogger } from "@iracedeck/logger";
import { GlobalSettingsSchema, KeyBindingValueSchema, SimHubBindingValueSchema } from "@iracedeck/settings";
import {
  ActionSettingEntrySchema,
  BINDING_KEY_PATTERN,
  type BindingState,
  type BuildInfoV1,
  CalloutEntrySchema,
  DeviceEntrySchema,
  DialTickEntrySchema,
  type DisplayUnits,
  ENVELOPE_PACKING_BYTES,
  ErrorEntrySchema,
  INSTALL_REPORT_CAPS,
  type InstallReportV1,
  InstallReportV1Schema,
  LayoutEntrySchema,
  MINUTES_PER_DAY,
  type NativeAddonEntry,
  NativeAddonEntrySchema,
  NO_SIM,
  OTHER,
  PressEntrySchema,
  type ReportableValue,
  reportableValues,
  REPORTED_MINUTES_STEP,
  SIM_ID_PATTERN,
  USAGE_REPORT_SCHEMA_VERSION,
  VOICE_PACK_CUSTOM,
  VoicePackSchema,
} from "@iracedeck/usage-report";
import type { z } from "zod";

import type { DayAggregate } from "./day-aggregate.js";
import type { UsageSettingsPort } from "./settings-port.js";
import { deriveTraits, type TraitTallies } from "./trait-tallies.js";
import type { UsageSim, UsageSources } from "./types.js";

// ---------------------------------------------------------------------------
// Minutes
// ---------------------------------------------------------------------------

/**
 * A minute count as the report carries it: rounded to the nearest
 * `REPORTED_MINUTES_STEP` (`usage-report`, whose schema refuses any other
 * value; half up), within a day. The one place the step is applied.
 */
export function reportedMinutes(minutes: number): number {
  if (!Number.isFinite(minutes) || minutes <= 0) return 0;

  return Math.min(MINUTES_PER_DAY, Math.round(minutes / REPORTED_MINUTES_STEP) * REPORTED_MINUTES_STEP);
}

// ---------------------------------------------------------------------------
// Bindings
// ---------------------------------------------------------------------------

/**
 * How a stored binding value is set, never what it is: `simhub` for a SimHub
 * role binding, `keyboard` for a keyboard shortcut iRaceDeck can send,
 * `unbound` for anything else: absent, empty, unparsable, or a shortcut with no
 * scan code (`canSendByScanCode`), which the binding dispatcher reads as
 * unbound too (#1495). Accepts the JSON string the Property
 * Inspector writes and an already-parsed object, as `deck-core`'s
 * `parseBinding` does, through the same `@iracedeck/settings` schemas.
 */
export function bindingStateOf(raw: unknown): BindingState {
  let value: unknown = raw;

  if (typeof raw === "string") {
    if (raw === "") return "unbound";

    try {
      value = JSON.parse(raw);
    } catch {
      return "unbound";
    }
  }

  if (typeof value !== "object" || value === null) return "unbound";

  if ((value as { type?: unknown }).type === "simhub") {
    return SimHubBindingValueSchema.safeParse(value).success ? "simhub" : "unbound";
  }

  const keyboard = KeyBindingValueSchema.safeParse(value);

  return keyboard.success && canSendByScanCode(keyboard.data) ? "keyboard" : "unbound";
}

// ---------------------------------------------------------------------------
// Action settings
// ---------------------------------------------------------------------------

type ActionSettingCandidate = { action: string; path: string; value: ReportableValue; contexts: number };

const valueOrder = (a: ReportableValue, b: ReportableValue): number => {
  const ka = JSON.stringify(a);
  const kb = JSON.stringify(b);

  return ka < kb ? -1 : ka > kb ? 1 : 0;
};

/**
 * The day's action-settings histogram: per action, path and value, the number
 * of contexts holding it, with each path's numbers beyond the cap folded into
 * `other`.
 */
export function actionSettingsHistogram(contextSettings: DayAggregate["contextSettings"]): ActionSettingCandidate[] {
  const byKey = new Map<string, ActionSettingCandidate>();

  for (const { action, values } of contextSettings) {
    for (const [path, value] of Object.entries(values)) {
      const key = JSON.stringify([action, path, value]);
      const entry = byKey.get(key);

      if (entry) entry.contexts += 1;
      else byKey.set(key, { action, path, value, contexts: 1 });
    }
  }

  const byPath = new Map<string, ActionSettingCandidate[]>();

  for (const entry of byKey.values()) {
    const pathKey = JSON.stringify([entry.action, entry.path]);
    const list = byPath.get(pathKey);

    if (list) list.push(entry);
    else byPath.set(pathKey, [entry]);
  }

  const result: ActionSettingCandidate[] = [];
  const cap = INSTALL_REPORT_CAPS.numericValuesPerPath;

  for (const entries of byPath.values()) {
    const numbers = entries
      .filter((entry) => typeof entry.value === "number")
      .sort((a, b) => b.contexts - a.contexts || valueOrder(a.value, b.value));
    const others = entries.filter((entry) => typeof entry.value !== "number");

    if (numbers.length <= cap) {
      result.push(...entries);
      continue;
    }

    const folded = numbers.slice(cap).reduce((sum, entry) => sum + entry.contexts, 0);
    const existingOther = others.find((entry) => entry.value === OTHER);

    if (existingOther) existingOther.contexts += folded;
    else others.push({ action: numbers[0].action, path: numbers[0].path, value: OTHER, contexts: folded });

    result.push(...numbers.slice(0, cap), ...others);
  }

  return result;
}

// ---------------------------------------------------------------------------
// Building and truncating
// ---------------------------------------------------------------------------

/** What a seal reads besides the aggregate. */
export interface SealInputs {
  readonly installId: string;
  readonly build: BuildInfoV1;
  /** `UsageSettingsPort.read()` at the moment of sealing: parsed, passthrough keys (the bindings) kept. */
  readonly globalSettings: Readonly<Record<string, unknown>>;
  readonly bindingKeys: readonly string[];
  /** `UsageSources.classifyVoice()` at the moment of sealing. */
  readonly voicePack: string;
  /** `UsageSim.getUnitSystem()` now; the day's own last seen units win over it. */
  readonly displayUnits: UnitSystem | null;
  /** `UsageSources.nativeAddons()` at the moment of sealing. */
  readonly nativeAddons: readonly NativeAddonEntry[];
  readonly traits: TraitTallies;
  readonly logger?: ILogger;
}

/**
 * The {@link SealInputs} read now from the sources, the sim and the global
 * settings, which the service reads through the same port its consent state
 * does.
 */
export function readSealInputs(
  sources: UsageSources,
  sim: Pick<UsageSim, "getUnitSystem">,
  settings: Pick<UsageSettingsPort, "read">,
  state: { readonly installId: string; readonly traits: TraitTallies; readonly logger?: ILogger },
): SealInputs {
  return {
    installId: state.installId,
    build: sources.build,
    globalSettings: settings.read(),
    bindingKeys: sources.bindingKeys,
    voicePack: sources.classifyVoice(),
    displayUnits: sim.getUnitSystem(),
    nativeAddons: sources.nativeAddons(),
    traits: state.traits,
    logger: state.logger,
  };
}

const keep = <T>(schema: z.ZodType, entries: readonly T[]): T[] =>
  entries.filter((entry) => schema.safeParse(entry).success);

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** `entries` highest weight first, ties by key, at most `cap` of them. */
function topBy<T>(entries: readonly T[], cap: number, weight: (entry: T) => number, keyOf: (entry: T) => string): T[] {
  return [...entries].sort((a, b) => weight(b) - weight(a) || compareStrings(keyOf(a), keyOf(b))).slice(0, cap);
}

/** A map's first `cap` keys in code-unit order. */
function firstKeys<V>(map: Readonly<Record<string, V>>, cap: number): Record<string, V> {
  return Object.fromEntries(
    Object.entries(map)
      .sort(([a], [b]) => compareStrings(a, b))
      .slice(0, cap),
  );
}

/**
 * The install report of `aggregate` before any cap is applied: every field
 * built, each entry that does not fit the wire's grammar dropped. Exported for
 * the tests that prove the caps matter.
 */
export function buildInstallReport(aggregate: DayAggregate, inputs: SealInputs): InstallReportV1 {
  const bindings: Record<string, BindingState> = {};

  for (const key of inputs.bindingKeys) {
    if (BINDING_KEY_PATTERN.test(key)) bindings[key] = bindingStateOf(inputs.globalSettings[key]);
  }

  const units: DisplayUnits = aggregate.displayUnits ?? inputs.displayUnits ?? "unknown";
  const addons = new Map<string, NativeAddonEntry>();

  for (const entry of keep<NativeAddonEntry>(NativeAddonEntrySchema, inputs.nativeAddons)) {
    if (!addons.has(entry.addon)) addons.set(entry.addon, { addon: entry.addon, kind: entry.kind });
  }

  return {
    installId: inputs.installId,
    date: aggregate.date,
    build: inputs.build,
    sim: aggregate.sim !== null && SIM_ID_PATTERN.test(aggregate.sim) ? aggregate.sim : NO_SIM,
    devices: keep(
      DeviceEntrySchema,
      aggregate.devices.map((d) => ({ model: d.model, decks: d.decks.length })),
    ),
    layout: keep(
      LayoutEntrySchema,
      aggregate.layout.map((l) => ({
        action: l.action,
        mode: l.mode,
        surface: l.surface,
        contexts: l.contexts.length,
      })),
    ),
    presses: keep(
      PressEntrySchema,
      aggregate.presses.map((p) => ({ ...p })),
    ),
    dialTicks: keep(
      DialTickEntrySchema,
      aggregate.dialTicks.map((d) => ({ ...d })),
    ),
    callouts: keep(
      CalloutEntrySchema,
      aggregate.callouts.map((c) => ({ ...c })),
    ),
    minutes: { plugin: reportedMinutes(aggregate.minutes.plugin), sim: reportedMinutes(aggregate.minutes.sim) },
    sessions: structuredClone(aggregate.sessions),
    traits: deriveTraits(inputs.traits, aggregate.date),
    settings: reportableValues(GlobalSettingsSchema, inputs.globalSettings),
    actionSettings: keep(ActionSettingEntrySchema, actionSettingsHistogram(aggregate.contextSettings)),
    bindings,
    voicePack: VoicePackSchema.safeParse(inputs.voicePack).success ? inputs.voicePack : VOICE_PACK_CUSTOM,
    displayUnits: units,
    nativeAddons: [...addons.values()].sort((a, b) => compareStrings(a.addon, b.addon)),
    errors: keep(
      ErrorEntrySchema,
      aggregate.errors.map((e) => ({ ...e })),
    ),
  };
}

/** The encoded size of `report` alone in an envelope, as the sender packs it. */
export function envelopeBytes(report: InstallReportV1): number {
  return Buffer.byteLength(
    JSON.stringify({ schema: USAGE_REPORT_SCHEMA_VERSION, installReports: [report], sessionReports: [] }),
    "utf8",
  );
}

/** The arrays trimmed, lowest entry first, while a report is over the packing size; in this order. */
const TRIM_ORDER = ["actionSettings", "layout", "callouts", "dialTicks", "presses"] as const;

const key = (...parts: readonly unknown[]): string => JSON.stringify(parts);

/** `report` cut to every cap of the schema, then to the packing size. Pure. */
export function truncateToCaps(report: InstallReportV1): InstallReportV1 {
  const caps = INSTALL_REPORT_CAPS;
  const truncated: InstallReportV1 = {
    ...report,
    devices: topBy(
      report.devices,
      caps.devices,
      (e) => e.decks,
      (e) => e.model,
    ),
    layout: topBy(
      report.layout,
      caps.layout,
      (e) => e.contexts,
      (e) => key(e.action, e.mode, e.surface),
    ),
    presses: topBy(
      report.presses,
      caps.presses,
      (e) => e.count,
      (e) => key(e.action, e.mode, e.surface, e.length),
    ),
    dialTicks: topBy(
      report.dialTicks,
      caps.dialTicks,
      (e) => e.ticks,
      (e) => key(e.action, e.mode, e.length),
    ),
    callouts: topBy(
      report.callouts,
      caps.callouts,
      (e) => e.count,
      (e) => key(e.callout, e.length),
    ),
    settings: firstKeys(report.settings, caps.settings),
    actionSettings: topBy(
      report.actionSettings,
      caps.actionSettings,
      (e) => e.contexts,
      (e) => key(e.action, e.path, e.value),
    ),
    bindings: firstKeys(report.bindings, caps.bindings),
    nativeAddons: report.nativeAddons.slice(0, caps.nativeAddons),
    errors: topBy(
      report.errors,
      caps.errors,
      (e) => e.count,
      (e) => e.kind,
    ),
  };

  return fitToPacking(truncated);
}

/** Drop the lowest entries in {@link TRIM_ORDER} until the report fits {@link ENVELOPE_PACKING_BYTES}. */
function fitToPacking(report: InstallReportV1): InstallReportV1 {
  const fitted = { ...report };

  for (const field of TRIM_ORDER) {
    let size = envelopeBytes(fitted);

    if (size <= ENVELOPE_PACKING_BYTES) return fitted;

    // Arrays are sorted highest first, so the tail is the lowest. Each entry
    // costs its encoding plus a comma; the estimate is checked by re-encoding.
    const entries = [...(fitted[field] as readonly unknown[])];

    while (entries.length > 0 && size > ENVELOPE_PACKING_BYTES) {
      const dropped = entries.pop();

      size -= Buffer.byteLength(JSON.stringify(dropped), "utf8") + 1;

      if (size <= ENVELOPE_PACKING_BYTES) {
        (fitted as Record<string, unknown>)[field] = entries;
        size = envelopeBytes(fitted);
      }
    }

    (fitted as Record<string, unknown>)[field] = entries;
  }

  return fitted;
}

/**
 * The day's install report, or `null` when it does not validate (a debug
 * line says which paths failed, never their values). Pure.
 */
export function sealDay(aggregate: DayAggregate, inputs: SealInputs): InstallReportV1 | null {
  const logger = inputs.logger ?? silentLogger;
  const report = truncateToCaps(buildInstallReport(aggregate, inputs));
  const parsed = InstallReportV1Schema.safeParse(report);

  if (!parsed.success) {
    const paths = [...new Set(parsed.error.issues.map((issue) => issue.path.join(".")))].slice(0, 10).join(", ");

    logger.debug(`Usage data: the install report of ${aggregate.date} did not validate and is dropped (${paths})`);

    return null;
  }

  if (envelopeBytes(parsed.data) > ENVELOPE_PACKING_BYTES) {
    logger.debug(`Usage data: the install report of ${aggregate.date} does not fit one envelope and is dropped`);

    return null;
  }

  return parsed.data;
}
