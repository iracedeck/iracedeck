/**
 * The 28-day trait tallies (spec §5.5) and the traits derived from them: plain
 * JSON, zod-validated, one record per UTC day, so the usage file persists them
 * as they are and a day older than the window simply drops out.
 *
 * Each reported session is tallied once, on the day it closed, into the three
 * populations its traits are read from. Decisions recorded here (the spec
 * leaves them to the client):
 *
 * - **Replays are not tallied.** A trait says how the user races; watching a
 *   replay says nothing about it.
 * - **Race length** counts races only (spec §5.5), each by the bucket of
 *   its scheduled minutes (`scheduledLengthOf`), or, for a race with no time
 *   limit (`laps-only`, `unlimited`), by the bucket of its driven minutes
 *   (`drivenBucketOf`), since a lap race's driven time is its length; a race
 *   with neither is not in the population. `lt20m` and `20-45m` are `sprint`,
 *   `45-90m` and `90m-3h` are `mid`, `3-6h` and `gt6h` are `endurance`.
 * - **Event mix** counts sessions whose event type is one of the trait's four
 *   (`official`, `league`, `hosted`, `ai`); a test session or an unclassified
 *   one carries no event mix.
 * - **Team** counts every tallied session.
 * - **The five-session floor applies to each trait's own population**
 *   (`MIN_TRAIT_SESSIONS`). Spec §1 puts it on "counted sessions" so that a
 *   trait never restates one session; a race-length trait over five sessions
 *   of which one was a race would restate that race, so the floor is read per
 *   population, which is the stricter reading.
 * - A value is the trait when at least 60 % of its population carries it,
 *   `mixed` otherwise.
 */
import {
  DateSchema,
  drivenBucketOf,
  LENGTH_BUCKETS,
  type LengthBucket,
  scheduledLengthOf,
  type SessionReportV2,
  type Traits,
} from "@iracedeck/usage-report";
import { z } from "zod";

import { addDays } from "./time.js";

/** The window the traits are read over, in days, the sealed day included. */
export const TRAIT_WINDOW_DAYS = 28;

/** The smallest population a trait is read from; below it the trait is `none`. */
export const MIN_TRAIT_SESSIONS = 5;

/** The share of a population one value needs to be the trait. */
export const TRAIT_MAJORITY = 0.6;

const CountSchema = z.number().int().min(0);

const sum = (counts: Readonly<Record<string, number>>): number =>
  Object.values(counts).reduce((total, count) => total + count, 0);

/**
 * One UTC day's tally. Its counts must be ones {@link tallySession} could
 * have written: every tallied session is solo or team, so those two sum to
 * `sessions`; a session adds at most one race length (races only) and at most
 * one event type (four of them only), so neither sums past `sessions`. A
 * restored day that breaks this was not written here, and could read a
 * single race as a trait.
 */
export const TraitDaySchema = z
  .object({
    date: DateSchema,
    /** Sessions tallied that day (replays excluded). */
    sessions: CountSchema,
    raceLength: z.object({ sprint: CountSchema, mid: CountSchema, endurance: CountSchema }).strict(),
    eventMix: z.object({ official: CountSchema, league: CountSchema, hosted: CountSchema, ai: CountSchema }).strict(),
    team: z.object({ solo: CountSchema, team: CountSchema }).strict(),
  })
  .strict()
  .superRefine((day, ctx) => {
    if (sum(day.team) !== day.sessions) {
      ctx.addIssue({ code: "custom", message: "solo and team do not add up to the sessions", path: ["team"] });
    }

    if (sum(day.raceLength) > day.sessions) {
      ctx.addIssue({ code: "custom", message: "more race lengths than sessions", path: ["raceLength"] });
    }

    if (sum(day.eventMix) > day.sessions) {
      ctx.addIssue({ code: "custom", message: "more event types than sessions", path: ["eventMix"] });
    }
  });

/**
 * At most one record per UTC date. This package never writes two; a file that
 * holds two was not written by it, and summing them would count that day's
 * sessions twice, so such tallies are refused whole (the usage file then
 * drops the field, as any other that does not parse) rather than merged.
 */
export const TraitTalliesSchema = z
  .object({ days: z.array(TraitDaySchema) })
  .strict()
  .refine((tallies) => new Set(tallies.days.map((day) => day.date)).size === tallies.days.length, {
    message: "two trait records of one date",
    path: ["days"],
  });

export type TraitDay = z.output<typeof TraitDaySchema>;
export type TraitTallies = z.output<typeof TraitTalliesSchema>;

/** No sessions tallied. */
export function createTraitTallies(): TraitTallies {
  return { days: [] };
}

function emptyDay(date: string): TraitDay {
  return {
    date,
    sessions: 0,
    raceLength: { sprint: 0, mid: 0, endurance: 0 },
    eventMix: { official: 0, league: 0, hosted: 0, ai: 0 },
    team: { solo: 0, team: 0 },
  };
}

const RACE_LENGTH_OF_BUCKET: Readonly<Record<LengthBucket, keyof TraitDay["raceLength"]>> = {
  lt20m: "sprint",
  "20-45m": "sprint",
  "45-90m": "mid",
  "90m-3h": "mid",
  "3-6h": "endurance",
  gt6h: "endurance",
};

const isBucket = (value: string): value is LengthBucket => (LENGTH_BUCKETS as readonly string[]).includes(value);

/** The race-length class of a reported race, or null when it has no length bucket. */
function raceLengthOf(report: SessionReportV2): keyof TraitDay["raceLength"] | null {
  const scheduled = scheduledLengthOf(report.scheduled);

  if (isBucket(scheduled)) return RACE_LENGTH_OF_BUCKET[scheduled];

  const driven = drivenBucketOf(report.driven);

  return driven === null ? null : RACE_LENGTH_OF_BUCKET[driven];
}

/**
 * `tallies` without the days older than the window that ends on `asOf`. A day
 * after `asOf` (a clock set back since) is kept for when the clock recovers;
 * `deriveTraits` leaves it out of a report. Pure.
 */
export function pruneTraitTallies(tallies: TraitTallies, asOf: string): TraitTallies {
  const oldest = addDays(asOf, -(TRAIT_WINDOW_DAYS - 1));

  return { days: tallies.days.filter((day) => day.date >= oldest) };
}

/**
 * `tallies` with one reported session counted on `date`, and the days older
 * than the window ending on `date` dropped. Pure: returns new tallies. A
 * replay is not counted.
 */
export function tallySession(tallies: TraitTallies, date: string, report: SessionReportV2): TraitTallies {
  const pruned = pruneTraitTallies(tallies, date);

  if (report.kind === "replay") return pruned;

  const days = pruned.days.map((day) => structuredClone(day));
  let day = days.find((candidate) => candidate.date === date);

  if (day === undefined) {
    day = emptyDay(date);
    days.push(day);
    days.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  day.sessions += 1;
  day.team[report.team ? "team" : "solo"] += 1;

  if (
    report.eventType === "official" ||
    report.eventType === "league" ||
    report.eventType === "hosted" ||
    report.eventType === "ai"
  ) {
    day.eventMix[report.eventType] += 1;
  }

  if (report.kind === "race") {
    const raceLength = raceLengthOf(report);

    if (raceLength !== null) day.raceLength[raceLength] += 1;
  }

  return { days };
}

/** The trait of one population: its majority value, `mixed`, or `none` below the floor. */
function traitOf<V extends string>(counts: Readonly<Record<V, number>>): V | "mixed" | "none" {
  const entries = Object.entries(counts) as Array<[V, number]>;
  const total = entries.reduce((sum, [, count]) => sum + count, 0);

  if (total < MIN_TRAIT_SESSIONS) return "none";

  for (const [value, count] of entries) {
    if (count / total >= TRAIT_MAJORITY) return value;
  }

  return "mixed";
}

/**
 * The traits over the {@link TRAIT_WINDOW_DAYS} days ending on `asOf`: a day
 * after `asOf` (a session closed after the sealed day ended) is not read.
 */
export function deriveTraits(tallies: TraitTallies, asOf: string): Traits {
  const oldest = addDays(asOf, -(TRAIT_WINDOW_DAYS - 1));
  const raceLength = { sprint: 0, mid: 0, endurance: 0 };
  const eventMix = { official: 0, league: 0, hosted: 0, ai: 0 };
  const team = { solo: 0, team: 0 };

  for (const day of tallies.days) {
    if (day.date < oldest || day.date > asOf) continue;

    for (const key of Object.keys(raceLength) as Array<keyof typeof raceLength>) raceLength[key] += day.raceLength[key];

    for (const key of Object.keys(eventMix) as Array<keyof typeof eventMix>) eventMix[key] += day.eventMix[key];

    for (const key of Object.keys(team) as Array<keyof typeof team>) team[key] += day.team[key];
  }

  return { raceLength: traitOf(raceLength), eventMix: traitOf(eventMix), team: traitOf(team) };
}
