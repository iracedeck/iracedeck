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
import type {
  DRIVEN_NONE,
  IncidentRange,
  InstallReportV1,
  SessionReportV1,
  SessionReportV2,
  StopRange,
  UntimedLength,
} from "@iracedeck/usage-report";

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
 * The word a session row's length column carries when its number is in the
 * matching `*_minutes` column: `scheduled` when the session had a time limit
 * (then in `scheduled_minutes`), `driven` when the player's car was on track
 * for a minute or more (then in `driven_minutes`, #1933). Otherwise the word
 * is the report's own (`laps-only`, `unlimited`, `none`) and the number null.
 */
export const LENGTH_IN_MINUTES = "minutes";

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
  scheduled: typeof LENGTH_IN_MINUTES | UntimedLength;
  /** The scheduled length in minutes (a multiple of 5): the session's own, shared by everyone in it, never a count. */
  scheduled_minutes: number | null;
  /**
   * The session's lap limit in whole laps (1 to 10 000), null when it has none
   * (#1933): the session's own, shared by everyone in it, never a count of the
   * player's laps.
   */
  scheduled_laps: number | null;
  driven: typeof LENGTH_IN_MINUTES | typeof DRIVEN_NONE;
  /**
   * The time the player's car was on track in minutes, rounded up to a
   * multiple of 5 (#1933); null when `driven` is `none`. This session's own
   * fact, as the report carries it, not a usage count.
   */
  driven_minutes: number | null;
  track_id: string;
  track_name: string;
  track_config: string;
  car_id: string | null;
  car_class: string;
  /**
   * Roughly how a race went for the player (#1883), as the report carries it:
   * closed ranges, never a number. Null when the sim did not say, for a session
   * that is not a race, and for a schema 1 report, which had no such fields.
   */
  race_events_refuel_stops: StopRange | null;
  race_events_tire_stops: StopRange | null;
  race_events_incidents1x: IncidentRange | null;
  race_events_incidents2x: IncidentRange | null;
  race_events_incidents4x: IncidentRange | null;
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

/** One session report, of either version, as its `session_reports` row: the report's own fields and nothing else. */
export function toSessionRow(schema: number, report: SessionReportV1 | SessionReportV2): SessionRow {
  const raceEvents = "raceEvents" in report ? report.raceEvents : null;

  return {
    schema,
    week: report.week,
    sim: report.sim,
    event_type: report.eventType,
    kind: report.kind,
    team: report.team,
    scheduled: typeof report.scheduled === "number" ? LENGTH_IN_MINUTES : report.scheduled,
    scheduled_minutes: typeof report.scheduled === "number" ? report.scheduled : null,
    scheduled_laps: report.scheduledLaps,
    driven: typeof report.driven === "number" ? LENGTH_IN_MINUTES : report.driven,
    driven_minutes: typeof report.driven === "number" ? report.driven : null,
    track_id: report.track.id,
    track_name: report.track.name,
    track_config: report.track.config,
    car_id: report.car === null ? null : report.car.id,
    car_class: report.carClass,
    race_events_refuel_stops: raceEvents?.refuelStops ?? null,
    race_events_tire_stops: raceEvents?.tireStops ?? null,
    race_events_incidents1x: raceEvents?.incidents1x ?? null,
    race_events_incidents2x: raceEvents?.incidents2x ?? null,
    race_events_incidents4x: raceEvents?.incidents4x ?? null,
  };
}

/** One erased install id as its `erasures` tombstone. */
export function toErasureRow(installId: string, requestedDate: string): ErasureRow {
  return { install_id: installId, requested_date: requestedDate };
}
