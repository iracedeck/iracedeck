/**
 * The session report (spec §3): one per sim session the player was present
 * in for at least two minutes, with no id of any kind (anonymous).
 *
 * It holds only what was raced. No press, dial or callout count of any kind
 * (spec §1, Niklas's decision): a per-session histogram would match the
 * install row of a one-session day and re-link the install to the track.
 * No plugin version, no time finer than the ISO week.
 */
import { z } from "zod";

import {
  ScheduledMinutesSchema,
  SimIdSchema,
  SimObjectIdSchema,
  UncontrolledStringSchema,
  WeekSchema,
} from "./fields.js";
import { DRIVEN_LENGTHS, EVENT_TYPES, SESSION_KINDS } from "./vocabulary.js";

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
    driven: z.enum(DRIVEN_LENGTHS),
    track: SessionTrackSchema,
    /** `null` when the sim did not say which car the player drove. */
    car: SessionCarSchema.nullable(),
    /** The player's car class short name; `""` when the sim names none. */
    carClass: UncontrolledStringSchema,
  })
  .strict();

export type SessionReportV1 = z.output<typeof SessionReportV1Schema>;
