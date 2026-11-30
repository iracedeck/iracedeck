/**
 * Today's install aggregate (spec §5.5): the counts of one UTC day, plain JSON
 * and zod-validated, so the usage file can persist it as it is and load it
 * back. The recorder fills it; {@link sealDay} turns it into the day's install
 * report.
 *
 * Deliberately looser than the wire: a stored action key, mode or error kind
 * is any string here, and the seal drops an entry that does not fit the
 * wire's grammar. A strict schema would make one bad entry cost the whole
 * file (it would be moved aside as corrupt); a loose one costs that entry.
 *
 * What it holds beyond the counts, none of it ever sent as such:
 *
 * - `layout[].contexts` and `devices[].decks` are the context and device ids
 *   seen that day, kept so a restart within the day still counts each once.
 *   Only their numbers are reported.
 * - `contextSettings` is each context's reportable action settings as last
 *   seen that day, already filtered by the type rule; the seal aggregates them
 *   per action, path and value.
 * - `sim` and `displayUnits` are the last seen that day, so a day sealed at
 *   the next start still says what the sim reported.
 */
import {
  LAYOUT_SURFACES,
  PRESS_SURFACES,
  SESSION_LENGTH_KEYS,
  type SessionLengthKey,
  SessionTalliesSchema,
} from "@iracedeck/usage-report";
import { z } from "zod";

const CountSchema = z.number().int().min(0);

const ValueSchema = z.union([z.boolean(), z.number(), z.string()]);

export const DayAggregateSchema = z
  .object({
    /** The UTC day, `YYYY-MM-DD`. */
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** The last sim id a session was opened with that day; null for none. */
    sim: z.string().nullable(),
    /** The sim's last reported unit system that day; null when it never said. */
    displayUnits: z.enum(["metric", "imperial"]).nullable(),
    /** Whole minutes, unrounded; the seal rounds them (`reportedMinutes`). */
    minutes: z.object({ plugin: CountSchema, sim: CountSchema }).strict(),
    presses: z.array(
      z
        .object({
          action: z.string(),
          mode: z.string(),
          surface: z.enum(PRESS_SURFACES),
          length: z.enum(SESSION_LENGTH_KEYS),
          count: CountSchema,
        })
        .strict(),
    ),
    dialTicks: z.array(
      z
        .object({ action: z.string(), mode: z.string(), length: z.enum(SESSION_LENGTH_KEYS), ticks: CountSchema })
        .strict(),
    ),
    callouts: z.array(
      z.object({ callout: z.string(), length: z.enum(SESSION_LENGTH_KEYS), count: CountSchema }).strict(),
    ),
    errors: z.array(z.object({ kind: z.string(), count: CountSchema }).strict()),
    layout: z.array(
      z
        .object({
          action: z.string(),
          mode: z.string(),
          surface: z.enum(LAYOUT_SURFACES),
          contexts: z.array(z.string()),
        })
        .strict(),
    ),
    devices: z.array(z.object({ model: z.string(), decks: z.array(z.string()) }).strict()),
    contextSettings: z.array(
      z.object({ context: z.string(), action: z.string(), values: z.record(z.string(), ValueSchema) }).strict(),
    ),
    /** The day's reported sessions, by kind and by scheduled length (the wire's own shape). */
    sessions: SessionTalliesSchema,
  })
  .strict();

export type DayAggregate = z.output<typeof DayAggregateSchema>;
export type PressCount = DayAggregate["presses"][number];
export type DialTickCount = DayAggregate["dialTicks"][number];
export type CalloutCount = DayAggregate["callouts"][number];
export type ErrorCount = DayAggregate["errors"][number];
export type LayoutRecord = DayAggregate["layout"][number];
export type DeviceRecord = DayAggregate["devices"][number];
export type ContextSettingsRecord = DayAggregate["contextSettings"][number];

/** A fresh aggregate for `date`. */
export function createDayAggregate(date: string): DayAggregate {
  return {
    date,
    sim: null,
    displayUnits: null,
    minutes: { plugin: 0, sim: 0 },
    presses: [],
    dialTicks: [],
    callouts: [],
    errors: [],
    layout: [],
    devices: [],
    contextSettings: [],
    sessions: { byKind: [], byScheduled: [] },
  };
}

/** The index key of a press count: its key fields, JSON-encoded so no value can run into the next. */
export const pressKey = (action: string, mode: string, surface: string, length: SessionLengthKey): string =>
  JSON.stringify([action, mode, surface, length]);

export const dialTickKey = (action: string, mode: string, length: SessionLengthKey): string =>
  JSON.stringify([action, mode, length]);

export const calloutKey = (callout: string, length: SessionLengthKey): string => JSON.stringify([callout, length]);

export const layoutKey = (action: string, mode: string, surface: string): string =>
  JSON.stringify([action, mode, surface]);

/**
 * `entries` with entries of one key merged into the first, by `merge`. A file
 * written by this package never holds two; a hand-edited one might, and the
 * wire refuses a duplicate, so loading folds them rather than failing the day.
 */
export function mergeDuplicates<T>(
  entries: readonly T[],
  keyOf: (entry: T) => string,
  merge: (into: T, from: T) => void,
): T[] {
  const byKey = new Map<string, T>();

  for (const entry of entries) {
    const key = keyOf(entry);
    const existing = byKey.get(key);

    if (existing === undefined) byKey.set(key, entry);
    else merge(existing, entry);
  }

  return [...byKey.values()];
}

const union = (into: string[], from: readonly string[]): void => {
  for (const id of from) if (!into.includes(id)) into.push(id);
};

/**
 * A deep copy of `aggregate` with duplicate entries merged, ready to be the
 * recorder's live state. The recorder mutates its aggregate in place on the
 * hot path, so it never adopts the caller's object.
 */
export function normalizeDayAggregate(aggregate: DayAggregate): DayAggregate {
  const copy = structuredClone(aggregate);

  copy.presses = mergeDuplicates(
    copy.presses,
    (e) => pressKey(e.action, e.mode, e.surface, e.length),
    (a, b) => (a.count += b.count),
  );
  copy.dialTicks = mergeDuplicates(
    copy.dialTicks,
    (e) => dialTickKey(e.action, e.mode, e.length),
    (a, b) => (a.ticks += b.ticks),
  );
  copy.callouts = mergeDuplicates(
    copy.callouts,
    (e) => calloutKey(e.callout, e.length),
    (a, b) => (a.count += b.count),
  );
  copy.errors = mergeDuplicates(
    copy.errors,
    (e) => e.kind,
    (a, b) => (a.count += b.count),
  );
  copy.layout = mergeDuplicates(
    copy.layout,
    (e) => layoutKey(e.action, e.mode, e.surface),
    (a, b) => union(a.contexts, b.contexts),
  );
  copy.devices = mergeDuplicates(
    copy.devices,
    (e) => e.model,
    (a, b) => union(a.decks, b.decks),
  );
  copy.contextSettings = mergeDuplicates(
    copy.contextSettings,
    (e) => e.context,
    (a, b) => {
      a.action = b.action;
      a.values = b.values;
    },
  );
  copy.sessions.byKind = mergeDuplicates(
    copy.sessions.byKind,
    (e) => e.kind,
    (a, b) => (a.count += b.count),
  );
  copy.sessions.byScheduled = mergeDuplicates(
    copy.sessions.byScheduled,
    (e) => e.scheduled,
    (a, b) => (a.count += b.count),
  );

  return copy;
}
