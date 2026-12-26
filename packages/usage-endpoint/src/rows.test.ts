import { InstallReportV1Schema, SessionReportV1Schema, SessionReportV2Schema } from "@iracedeck/usage-report";
import { describe, expect, it } from "vitest";

import { toErasureRow, toInstallRow, toSessionRow } from "./rows.js";
import { INSTALL_ID, installReport, sessionReport, sessionReportV2, YESTERDAY } from "./test-fixtures.js";

describe("toInstallRow", () => {
  it("maps every field of the install report onto its column", () => {
    const report = InstallReportV1Schema.parse(installReport());

    expect(toInstallRow(1, report)).toEqual({
      schema: 1,
      install_id: INSTALL_ID,
      report_date: YESTERDAY,
      build: {
        plugin_version: "3.11.0",
        channel: "stable",
        platform: "stream-deck",
        host: { name: "Stream Deck", version: "7.1.0" },
        windows: "10.0.26300",
        arch: "x64",
      },
      sim: "iracing",
      devices: [{ model: "elgato:stream-deck-plus", decks: 1 }],
      layout: [{ action: "fuel-service", mode: "add-fuel", surface: "key", contexts: 2 }],
      presses: [
        { action: "fuel-service", mode: "add-fuel", surface: "key", length: "3-6h", count: 40 },
        { action: "fuel-service", mode: "add-fuel", surface: "key", length: "no-session", count: 2 },
      ],
      dial_ticks: [{ action: "black-box", mode: "-", length: "lt20m", ticks: 12 }],
      callouts: [{ callout: "pit-crew.flag-blue", length: "20-45m", count: 3 }],
      minutes: { plugin: 240, sim: 120 },
      sessions: { by_kind: [{ kind: "race", count: 1 }], by_scheduled: [{ scheduled: "20-45m", count: 1 }] },
      traits: { race_length: "sprint", event_mix: "official", team: "solo" },
      settings: '{"usageDataEnabled":true,"pressSoundVolume":50}',
      action_settings: '[{"action":"fuel-service","path":"amount","value":5,"contexts":1}]',
      bindings: '{"blackBoxLapTiming":"keyboard"}',
      voice_pack: "default::shawn",
      display_units: "metric",
      native_addons: [{ addon: "iracing", kind: "native" }],
      errors: [{ kind: "sdk-controller", count: 1 }],
    });
  });

  it("keeps a host the adapter could not name as null", () => {
    const report = InstallReportV1Schema.parse(
      installReport({
        build: {
          pluginVersion: "3.11.0",
          channel: "stable",
          platform: "mirabox",
          host: null,
          windows: "10",
          arch: "x64",
        },
      }),
    );

    expect(toInstallRow(1, report).build.host).toBeNull();
  });
});

describe("toSessionRow", () => {
  it("maps the session report's fields and nothing else", () => {
    expect(toSessionRow(1, SessionReportV1Schema.parse(sessionReport()))).toEqual({
      schema: 1,
      week: "2026-11-30",
      sim: "iracing",
      event_type: "official",
      kind: "race",
      team: false,
      scheduled: "minutes",
      scheduled_minutes: 30,
      scheduled_laps: null,
      driven: "minutes",
      driven_minutes: 25,
      track_id: "341",
      track_name: "Adelaide Street Circuit",
      track_config: "",
      car_id: "67",
      car_class: "GT3",
      race_events_refuel_stops: null,
      race_events_tire_stops: null,
      race_events_incidents1x: null,
      race_events_incidents2x: null,
      race_events_incidents4x: null,
    });
  });

  it("writes a schema 2 race's events onto their columns, the rest as schema 1's (#1883)", () => {
    const v1 = toSessionRow(1, SessionReportV1Schema.parse(sessionReport()));

    expect(toSessionRow(2, SessionReportV2Schema.parse(sessionReportV2()))).toEqual({
      ...v1,
      schema: 2,
      race_events_refuel_stops: "1",
      race_events_tire_stops: "none",
      race_events_incidents1x: "3+",
      race_events_incidents2x: "1-2",
      race_events_incidents4x: null,
    });
  });

  it("writes a schema 2 session without race events as five nulls", () => {
    const report = SessionReportV2Schema.parse(sessionReportV2({ kind: "practice", raceEvents: null }));

    expect(toSessionRow(2, report)).toEqual({
      ...toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ kind: "practice" }))),
      schema: 2,
    });
  });

  it.each([
    ["laps-only", 30],
    ["unlimited", null],
  ] as const)("writes a session without a time limit as scheduled %s with null minutes", (scheduled, scheduledLaps) => {
    const row = toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ scheduled, scheduledLaps })));

    expect(row).toMatchObject({ scheduled, scheduled_minutes: null });
  });

  it("writes driven minutes as driven minutes with their number", () => {
    const row = toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ driven: 25 })));

    expect(row).toMatchObject({ driven: "minutes", driven_minutes: 25 });
  });

  it("writes a session driven under a minute as driven none with null minutes", () => {
    const row = toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ driven: "none" })));

    expect(row).toMatchObject({ driven: "none", driven_minutes: null });
  });

  it("writes the lap limit as scheduled_laps, beside a time limit", () => {
    const row = toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ scheduled: 10, scheduledLaps: 2 })));

    expect(row).toMatchObject({ scheduled: "minutes", scheduled_minutes: 10, scheduled_laps: 2 });
  });

  it("writes a session without a lap limit as a null scheduled_laps", () => {
    const row = toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ scheduledLaps: null })));

    expect(row.scheduled_laps).toBeNull();
  });

  it("writes a car the sim did not name as a null car_id", () => {
    expect(toSessionRow(1, SessionReportV1Schema.parse(sessionReport({ car: null }))).car_id).toBeNull();
  });
});

describe("toErasureRow", () => {
  it("is the id and the day", () => {
    expect(toErasureRow(INSTALL_ID, "2026-12-02")).toEqual({ install_id: INSTALL_ID, requested_date: "2026-12-02" });
  });
});
