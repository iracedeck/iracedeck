/**
 * The rows of the three BigQuery tables (spec §9), mapped from validated
 * reports. Column names are the DDL's (`bigquery/schema.sql`); the DDL test
 * holds the two together.
 *
 * Dates stay `YYYY-MM-DD` strings here and `settings`, `action_settings` and
 * `bindings` are JSON text: that is the shape the writer interface carries and
 * the fake writer of the tests records. The BigQuery writer converts the DATE
 * columns to what the Storage Write API encodes (`bigquery-writer.ts`).
 *
 * **A session row carries no id of any kind, no request id, no timestamp and
 * no count** (spec §1): only what the session report itself holds, flattened
 * so the table can be clustered by `sim`, `track_id` and `car_id`. Nothing in
 * this module can add one, because a session row is built from the session
 * report alone, never from the request or the install reports beside it.
 */
import type { InstallReportV1, SessionReportV1, UntimedLength } from "@iracedeck/usage-report";

/** The tables the endpoint writes, in dataset `usage`. */
export const USAGE_TABLES = Object.freeze({
  install: "install_reports",
  session: "session_reports",
  erasures: "erasures",
});

export type UsageTable = (typeof USAGE_TABLES)[keyof typeof USAGE_TABLES];

/** The DATE columns of each table, which the BigQuery writer encodes as dates. */
export const DATE_COLUMNS: Readonly<Record<UsageTable, readonly string[]>> = Object.freeze({
  install_reports: ["report_date"],
  session_reports: ["week"],
  erasures: ["requested_date"],
});

/**
 * A session row's `scheduled` when the session had a time limit: its minutes
 * are then in `scheduled_minutes`. Otherwise `scheduled` is the report's own
 * `laps-only` or `unlimited` and `scheduled_minutes` is null.
 */
export const SCHEDULED_TIMED = "minutes";

export type InstallRow = {
  schema: number;
  install_id: string;
  report_date: string;
  build: {
    plugin_version: string;
    channel: string;
    platform: string;
    host: { name: string; version: string | null } | null;
    windows: string;
    arch: string;
  };
  sim: string;
  devices: { model: string; decks: number }[];
  layout: { action: string; mode: string; surface: string; contexts: number }[];
  presses: { action: string; mode: string; surface: string; length: string; count: number }[];
  dial_ticks: { action: string; mode: string; length: string; ticks: number }[];
  callouts: { callout: string; length: string; count: number }[];
  minutes: { plugin: number; sim: number };
  sessions: {
    by_kind: { kind: string; count: number }[];
    by_scheduled: { scheduled: string; count: number }[];
  };
  traits: { race_length: string; event_mix: string; team: string };
  /** JSON text: setting path → value. */
  settings: string;
  /** JSON text: `[{ action, path, value, contexts }]`. */
  action_settings: string;
  /** JSON text: binding key → state. */
  bindings: string;
  voice_pack: string;
  display_units: string;
  native_addons: { addon: string; kind: string }[];
  errors: { kind: string; count: number }[];
};

export type SessionRow = {
  schema: number;
  week: string;
  sim: string;
  event_type: string;
  kind: string;
  team: boolean;
  scheduled: typeof SCHEDULED_TIMED | UntimedLength;
  /** The scheduled length in minutes (a multiple of 5): the session's own, shared by everyone in it, never a count. */
  scheduled_minutes: number | null;
  driven: string;
  track_id: string;
  track_name: string;
  track_config: string;
  car_id: string | null;
  car_class: string;
};

export type ErasureRow = {
  install_id: string;
  requested_date: string;
};

/** One install report as its `install_reports` row. */
export function toInstallRow(schema: number, report: InstallReportV1): InstallRow {
  return {
    schema,
    install_id: report.installId,
    report_date: report.date,
    build: {
      plugin_version: report.build.pluginVersion,
      channel: report.build.channel,
      platform: report.build.platform,
      host: report.build.host === null ? null : { name: report.build.host.name, version: report.build.host.version },
      windows: report.build.windows,
      arch: report.build.arch,
    },
    sim: report.sim,
    devices: report.devices.map((entry) => ({ model: entry.model, decks: entry.decks })),
    layout: report.layout.map((entry) => ({
      action: entry.action,
      mode: entry.mode,
      surface: entry.surface,
      contexts: entry.contexts,
    })),
    presses: report.presses.map((entry) => ({
      action: entry.action,
      mode: entry.mode,
      surface: entry.surface,
      length: entry.length,
      count: entry.count,
    })),
    dial_ticks: report.dialTicks.map((entry) => ({
      action: entry.action,
      mode: entry.mode,
      length: entry.length,
      ticks: entry.ticks,
    })),
    callouts: report.callouts.map((entry) => ({ callout: entry.callout, length: entry.length, count: entry.count })),
    minutes: { plugin: report.minutes.plugin, sim: report.minutes.sim },
    sessions: {
      by_kind: report.sessions.byKind.map((entry) => ({ kind: entry.kind, count: entry.count })),
      by_scheduled: report.sessions.byScheduled.map((entry) => ({ scheduled: entry.scheduled, count: entry.count })),
    },
    traits: {
      race_length: report.traits.raceLength,
      event_mix: report.traits.eventMix,
      team: report.traits.team,
    },
    settings: JSON.stringify(report.settings),
    action_settings: JSON.stringify(
      report.actionSettings.map((entry) => ({
        action: entry.action,
        path: entry.path,
        value: entry.value,
        contexts: entry.contexts,
      })),
    ),
    bindings: JSON.stringify(report.bindings),
    voice_pack: report.voicePack,
    display_units: report.displayUnits,
    native_addons: report.nativeAddons.map((entry) => ({ addon: entry.addon, kind: entry.kind })),
    errors: report.errors.map((entry) => ({ kind: entry.kind, count: entry.count })),
  };
}

/** One session report as its `session_reports` row: the report's own fields and nothing else. */
export function toSessionRow(schema: number, report: SessionReportV1): SessionRow {
  return {
    schema,
    week: report.week,
    sim: report.sim,
    event_type: report.eventType,
    kind: report.kind,
    team: report.team,
    scheduled: typeof report.scheduled === "number" ? SCHEDULED_TIMED : report.scheduled,
    scheduled_minutes: typeof report.scheduled === "number" ? report.scheduled : null,
    driven: report.driven,
    track_id: report.track.id,
    track_name: report.track.name,
    track_config: report.track.config,
    car_id: report.car === null ? null : report.car.id,
    car_class: report.carClass,
  };
}

/** One erased install id as its `erasures` tombstone. */
export function toErasureRow(installId: string, requestedDate: string): ErasureRow {
  return { install_id: installId, requested_date: requestedDate };
}
