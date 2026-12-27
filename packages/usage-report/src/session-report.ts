/**
 * The session report (spec §3): one per sim session the player was present
 * in for at least two minutes, with no id of any kind (anonymous).
 *
 * Version 2 (#1883) adds, for a race, roughly how it went: the stops and the
 * incidents, as closed ranges ({@link RaceEventsSchema}). iRacing publishes
 * every driver's incidents, so in a small race such a note can fit one driver;
 * it still leads to nothing else they did, because it has no id and because
 * the daily summary counts no callout about a stop or an incident
 * (`usage-data`'s `withheld-callouts.ts`).
 *
 * It holds only what was raced. No press, dial or callout count of any kind
 * (spec §1, Niklas's decision): a per-session histogram would match the
 * install row of a one-session day and re-link the install to the track.
 * No plugin version, no time finer than the ISO week.
 */
import { z } from "zod";

import {
  DrivenMinutesSchema,
  ScheduledLapsSchema,
  ScheduledMinutesSchema,
  SimIdSchema,
  SimObjectIdSchema,
  UncontrolledStringSchema,
  WeekSchema,
} from "./fields.js";
import { EVENT_TYPES, INCIDENT_RANGES, SESSION_KINDS, STOP_RANGES } from "./vocabulary.js";

/** The track by the sim's own id (a string in the id grammar), its name and its configuration. */
export const SessionTrackSchema = z
  .object({
    id: SimObjectIdSchema,
    name: UncontrolledStringSchema,
    config: UncontrolledStringSchema,
  })
  .strict();

/** The player's car by the sim's own id; the row's `sim` says whose id it is. */
export const SessionCarSchema = z.object({ id: SimObjectIdSchema }).strict();

/** The session report, schema 1. */
export const SessionReportV1Schema = z
  .object({
    /** The Monday of the ISO week the session ended in. */
    week: WeekSchema,
    sim: SimIdSchema,
    eventType: z.enum(EVENT_TYPES),
    kind: z.enum(SESSION_KINDS),
    team: z.boolean(),
    /**
     * The scheduled length in minutes, rounded to the nearest 5, or
     * `laps-only` / `unlimited` (Niklas, 2026-11-30). Finer than the install
     * report's buckets, which are derived from it (`scheduledLengthOf`).
     */
    scheduled: ScheduledMinutesSchema,
    /**
     * The session's lap limit in whole laps, or `null` when it has none
     * (#1933). Beside `scheduled`, not instead of it: a 2-lap qualifying
     * with a 10-minute limit is `scheduled: 10, scheduledLaps: 2`.
     */
    scheduledLaps: ScheduledLapsSchema,
    /**
     * The time the player's car was on track, in minutes rounded up to a
     * multiple of 5, or `none` under a minute and for a replay (#1933,
     * `drivenMinutesOf`).
     */
    driven: DrivenMinutesSchema,
    track: SessionTrackSchema,
    /** `null` when the sim did not say which car the player drove. */
    car: SessionCarSchema.nullable(),
    /** The player's car class short name; `""` when the sim names none. */
    carClass: UncontrolledStringSchema,
  })
  .strict()
  .superRefine((report, ctx) => {
    // `scheduled` and `scheduledLaps` come from one pair of limits
    // (`scheduledMinutesOf`, `scheduledLapsOf`), so they never contradict
    // each other in a report the client built.
    if (report.scheduled === "laps-only" && report.scheduledLaps === null) {
      ctx.addIssue({ code: "custom", path: ["scheduledLaps"], message: "laps-only needs a lap limit" });
    }

    if (report.scheduled === "unlimited" && report.scheduledLaps !== null) {
      ctx.addIssue({ code: "custom", path: ["scheduledLaps"], message: "unlimited has no lap limit" });
    }
  });

export type SessionReportV1 = z.output<typeof SessionReportV1Schema>;

/**
 * Roughly how a race went for the player (#1883). Each field is `null` when the
 * sim did not say, which is never a `none`; a stop field is, when any stop of
 * the race lacked its reading. A stop that took fuel and tires counts in both.
 */
export const RaceEventsSchema = z
  .object({
    /** Stops in which fuel went in. */
    refuelStops: z.enum(STOP_RANGES).nullable(),
    /** Stops in which at least one tire was changed. */
    tireStops: z.enum(STOP_RANGES).nullable(),
    /** The player's own incidents worth 1, 2 and 4 points, one that grew worse counted once at its last value. */
    incidents1x: z.enum(INCIDENT_RANGES).nullable(),
    incidents2x: z.enum(INCIDENT_RANGES).nullable(),
    incidents4x: z.enum(INCIDENT_RANGES).nullable(),
  })
  .strict();

export type RaceEvents = z.output<typeof RaceEventsSchema>;

/** The session report, schema 2: version 1's fields and rules, and {@link RaceEventsSchema}. */
export const SessionReportV2Schema = SessionReportV1Schema.safeExtend({
  /** `null` for a session that is not a race, and for a note made by a version before this one. */
  raceEvents: RaceEventsSchema.nullable(),
}).superRefine((report, ctx) => {
  if (report.raceEvents !== null && report.kind !== "race") {
    ctx.addIssue({ code: "custom", path: ["raceEvents"], message: "only a race has race events" });
  }
});

export type SessionReportV2 = z.output<typeof SessionReportV2Schema>;
