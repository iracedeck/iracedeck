/**
 * The usage file (spec §5.2): `usage-data.json` beside the settings file,
 * the client's whole state between runs. Written through `@iracedeck/settings`'
 * `createFileSettingsStore`, as `cameras.json` is (#1653), for its write
 * discipline: atomic replace, debounce, the synchronous exit flush and a
 * corrupt file moved aside.
 *
 * What it holds, all plain JSON ({@link UsageFileSchema}): the install id,
 * the retired ids, the ids of a pending erase, today's open aggregate, the
 * open session, the sealed queue, the 28-day trait tallies, the last sent
 * envelope and its date, the off switch's version and the next send time.
 *
 * **A bad part costs that part.** The store's `validate`
 * ({@link usageFileProblem}) rejects only a file that is not a usage file at
 * all (no whole-number `version`), which the store moves aside. Inside a
 * version-1 file every field is read on its own and a field that does not
 * parse falls back to its empty value, and every queued report is validated
 * by `@iracedeck/usage-report`'s schema, an invalid one dropped: a strict
 * whole-file schema would let one bad entry cost the install id, the pending
 * erase and the queue together.
 *
 * **A newer build's file** (a `version` above 1) is kept as it is and the
 * client stays inactive for the run ({@link parseUsageFile} answers `newer`),
 * like the camera catalog: moving it aside would strand the newer build's ids.
 */
import {
  DateSchema,
  InstallIdSchema,
  type InstallReportV1,
  InstallReportV1Schema,
  SessionReportV1Schema,
  type SessionReportV2,
  SessionReportV2Schema,
  type UsageEnvelope,
  UsageEnvelopeSchema,
} from "@iracedeck/usage-report";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";

import { type DayAggregate, DayAggregateSchema } from "./day-aggregate.js";
import { emptyQueue, type QueuedSession, type UsageQueue } from "./queue.js";
import { WARNING_ERROR_KIND } from "./recorder.js";
import { type OpenSession, OpenSessionSchema } from "./session-capture.js";
import { createTraitTallies, type TraitTallies, TraitTalliesSchema } from "./trait-tallies.js";
import { WITHHELD_CALLOUTS } from "./withheld-callouts.js";

/** The usage file's name, in the settings file's folder. */
export const USAGE_DATA_FILE_NAME = "usage-data.json";

/** Its name when the settings file itself is called `usage-data.json` (an `IRACEDECK_SETTINGS_PATH` override). */
export const USAGE_DATA_COLLISION_FILE_NAME = "usage-data.state.json";

/** The usage file's format version. */
export const USAGE_FILE_VERSION = 1;

/** A retired id is forgotten this many months after it was retired, when the server's copy has expired anyway. */
export const RETIRED_ID_KEEP_MONTHS = 25;

/**
 * `usage-data.json` in the folder of the settings file at `settingsPath`
 * (`resolveSettingsStorePath()`), so `IRACEDECK_SETTINGS_PATH` moves it too.
 * When that would be the settings file itself, the usage file takes
 * {@link USAGE_DATA_COLLISION_FILE_NAME}: sharing the path, this store's
 * `validate` would reject the settings file and move it aside. Compared
 * resolved and case-insensitively, as Windows compares paths.
 */
export function resolveUsageDataPath(settingsPath: string): string {
  const folder = dirname(settingsPath);
  const usagePath = join(folder, USAGE_DATA_FILE_NAME);
  const collides = resolve(usagePath).toLowerCase() === resolve(settingsPath).toLowerCase();

  return collides ? join(folder, USAGE_DATA_COLLISION_FILE_NAME) : usagePath;
}

const RetiredIdSchema = z.object({ id: InstallIdSchema, retiredOn: DateSchema }).strict();

/** An id no longer reported under, remembered so Delete my data can still erase it (spec §5.1). */
export type RetiredId = z.output<typeof RetiredIdSchema>;

const QueuedSessionSchema = z.object({ queuedOn: DateSchema, report: SessionReportV2Schema }).strict();

/** A session report 3.11 queued (schema 1), as the version this client sends: what its race held was never recorded (#1883). */
const LiftedSessionReportSchema = SessionReportV1Schema.transform((report): SessionReportV2 => ({
  ...report,
  raceEvents: null,
}));

/**
 * A queued session as a stored file may hold it. Lifted here, as the file is
 * read, and never while an envelope is packed: a sent note is taken off the
 * queue by identity (`removeSent`), which a copy made at packing would defeat.
 */
const StoredQueuedSessionSchema = z
  .object({ queuedOn: DateSchema, report: z.union([SessionReportV2Schema, LiftedSessionReportSchema]) })
  .strict();

/** In either envelope version: it is shown as it was sent, never sent again. */
const LastSentSchema = z.object({ date: DateSchema, envelope: UsageEnvelopeSchema }).strict();

/** The file as it is written. Every field is also read on its own (see the module comment). */
export const UsageFileSchema = z
  .object({
    version: z.literal(USAGE_FILE_VERSION),
    /** The current install id; null while usage data is off or before the first opt-in. */
    installId: InstallIdSchema.nullable(),
    retiredIds: z.array(RetiredIdSchema),
    /** The ids a Delete my data asked to erase, until the endpoint accepts it. Empty when none is pending. */
    pendingErase: z.array(InstallIdSchema),
    /** Today's aggregate; null while off. */
    today: DayAggregateSchema.nullable(),
    openSession: OpenSessionSchema.nullable(),
    queue: z.object({ installReports: z.array(InstallReportV1Schema), sessionReports: z.array(QueuedSessionSchema) }),
    traits: TraitTalliesSchema,
    /** The last envelope the endpoint accepted, and the UTC date it did. */
    lastSent: LastSentSchema.nullable(),
    /** The running version when the endpoint answered with its off switch; null when it has not. */
    stoppedForVersion: z.string().nullable(),
    /** No report is sent before this time (ms since the epoch); null before the first attempt. */
    nextSendAt: z.number().nullable(),
  })
  .strict();

export type UsageFile = z.output<typeof UsageFileSchema>;

/** The client's state, as the file holds it. */
export interface UsageState {
  installId: string | null;
  retiredIds: RetiredId[];
  pendingErase: string[];
  today: DayAggregate | null;
  openSession: OpenSession | null;
  queue: UsageQueue;
  traits: TraitTallies;
  lastSent: { readonly date: string; readonly envelope: UsageEnvelope } | null;
  stoppedForVersion: string | null;
  nextSendAt: number | null;
}

/** The state of an install that has never opted in. */
export function createUsageState(): UsageState {
  return {
    installId: null,
    retiredIds: [],
    pendingErase: [],
    today: null,
    openSession: null,
    queue: emptyQueue(),
    traits: createTraitTallies(),
    lastSent: null,
    stoppedForVersion: null,
    nextSendAt: null,
  };
}

/** The file of `state`, as plain JSON. */
export function serializeUsageFile(state: UsageState): UsageFile {
  return {
    version: USAGE_FILE_VERSION,
    installId: state.installId,
    retiredIds: state.retiredIds.map((entry) => ({ ...entry })),
    pendingErase: [...state.pendingErase],
    today: state.today,
    openSession: state.openSession,
    queue: { installReports: [...state.queue.installReports], sessionReports: [...state.queue.sessionReports] },
    traits: state.traits,
    lastSent: state.lastSent,
    stoppedForVersion: state.stoppedForVersion,
    nextSendAt: state.nextSendAt,
  };
}

/**
 * The store's `validate`: a reason to set the file aside when it is no usage
 * file (no whole-number `version` of at least 1), otherwise `undefined`. A
 * newer version is accepted here and kept; the service then stays inactive.
 */
export function usageFileProblem(parsed: Record<string, unknown>): string | undefined {
  const { version } = parsed;

  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    return "not a usage data file (no whole-number version)";
  }

  return undefined;
}

/** What a stored file read as. */
export type ParsedUsageFile =
  | {
      readonly kind: "ok";
      readonly state: UsageState;
      /**
       * Fields that did not parse and fell back to empty, by name; for the
       * id lists, read entry by entry, each dropped entry as `key[index]`.
       */
      readonly droppedFields: readonly string[];
      /** Queued reports that did not validate and were dropped. */
      readonly droppedReports: number;
      /**
       * Install ids the file's install reports name that were neither its
       * current id, retired nor pending erase (only a corrupt field leaves
       * one so): kept as retired, so Delete my data still erases them.
       */
      readonly recoveredIds: readonly string[];
      /** Valid queued install reports dropped because their id is not the current one. */
      readonly orphanedReports: number;
    }
  | { readonly kind: "newer"; readonly version: number };

function field<T>(raw: Record<string, unknown>, key: string, schema: z.ZodType<T>, fallback: T, dropped: string[]): T {
  if (!(key in raw)) return fallback;

  const parsed = schema.safeParse(raw[key]);

  if (parsed.success) return parsed.data;

  dropped.push(key);

  return fallback;
}

/**
 * A list field read entry by entry: a bad entry costs only itself and is
 * named in `dropped` by its place (`key[index]`), never its value; a value
 * that is no array costs the field (`key`).
 */
function entriesOf<T>(raw: Record<string, unknown>, key: string, schema: z.ZodType<T>, dropped: string[]): T[] {
  if (!(key in raw)) return [];

  const value = raw[key];

  if (!Array.isArray(value)) {
    dropped.push(key);

    return [];
  }

  const kept: T[] = [];

  value.forEach((item: unknown, index) => {
    const parsed = schema.safeParse(item);

    if (parsed.success) kept.push(parsed.data);
    else dropped.push(`${key}[${index}]`);
  });

  return kept;
}

function reportsIn<T>(value: unknown, schema: z.ZodType<T>): { kept: T[]; dropped: number } {
  if (!Array.isArray(value)) return { kept: [], dropped: 0 };

  const kept: T[] = [];

  for (const item of value) {
    const parsed = schema.safeParse(item);

    if (parsed.success) kept.push(parsed.data);
  }

  return { kept, dropped: value.length - kept.length };
}

/** Whether an error of this kind counts once a day (`UsageRecorder.boundaryReport`). */
function isOncePerDay(kind: string): boolean {
  return kind.includes(":") && !kind.startsWith(`${WARNING_ERROR_KIND}:`);
}

/**
 * What an earlier version counted, by today's rules (#1883): 3.11 counted the
 * callouts the summary now leaves out ({@link WITHHELD_CALLOUTS}), and every
 * throw of an error with a sub key, which now counts once a day. A warning's
 * kind has the same shape and still counts each time.
 */
function byTodaysRules<
  T extends { callouts: ReadonlyArray<{ callout: string }>; errors: ReadonlyArray<{ kind: string; count: number }> },
>(counts: T): T {
  return {
    ...counts,
    callouts: counts.callouts.filter(({ callout }) => !WITHHELD_CALLOUTS.has(callout)),
    errors: counts.errors.map((entry) => (isOncePerDay(entry.kind) ? { ...entry, count: 1 } : entry)),
  };
}

/**
 * Read a stored file (one {@link usageFileProblem} accepted) into state,
 * every field on its own. Retired ids past their keep time are dropped as of
 * `today`. Pure.
 */
export function parseUsageFile(raw: Record<string, unknown>, today: string): ParsedUsageFile {
  const version = raw.version;

  if (typeof version === "number" && version > USAGE_FILE_VERSION) return { kind: "newer", version };

  const dropped: string[] = [];
  const queueRaw = raw.queue !== null && typeof raw.queue === "object" ? (raw.queue as Record<string, unknown>) : {};
  const installReports = reportsIn<InstallReportV1>(queueRaw.installReports, InstallReportV1Schema);
  const sessionReports = reportsIn<QueuedSession>(queueRaw.sessionReports, StoredQueuedSessionSchema);

  const state: UsageState = {
    installId: field(raw, "installId", InstallIdSchema.nullable(), null, dropped),
    // Entry by entry: one bad id must not cost Delete my data the others.
    retiredIds: pruneRetiredIds(entriesOf(raw, "retiredIds", RetiredIdSchema, dropped), today),
    pendingErase: [...new Set(entriesOf(raw, "pendingErase", InstallIdSchema, dropped))],
    today: field(raw, "today", DayAggregateSchema.transform(byTodaysRules).nullable(), null, dropped),
    openSession: field(raw, "openSession", OpenSessionSchema.nullable(), null, dropped),
    queue: { installReports: installReports.kept.map(byTodaysRules), sessionReports: sessionReports.kept },
    traits: field(raw, "traits", TraitTalliesSchema, createTraitTallies(), dropped),
    lastSent: field(raw, "lastSent", LastSentSchema.nullable(), null, dropped),
    stoppedForVersion: field(raw, "stoppedForVersion", z.string().nullable(), null, dropped),
    nextSendAt: field(raw, "nextSendAt", z.number().finite().nullable(), null, dropped),
  };

  const recoveredIds = strandedInstallIds(state);

  if (recoveredIds.length > 0) {
    state.retiredIds = pruneRetiredIds(
      [...state.retiredIds, ...recoveredIds.map((id) => ({ id, retiredOn: today }))],
      today,
    );
  }

  // A queued install report under any id but the current one is never sent:
  // beside the current id's reports it would link the two, as Reset my ID
  // drops its old id's for the same reason.
  const current = state.queue.installReports.filter((report) => report.installId === state.installId);
  const orphanedReports = state.queue.installReports.length - current.length;

  state.queue = { ...state.queue, installReports: current };

  return {
    kind: "ok",
    state,
    droppedFields: dropped,
    droppedReports: installReports.dropped + sessionReports.dropped,
    recoveredIds,
    orphanedReports,
  };
}

/**
 * The install ids the state's install reports were made under (the last sent
 * envelope's and the queue's; a session report carries none) that it would
 * otherwise lose track of: not the current id, not retired, not pending
 * erase. Only a field that did not parse leaves one (a corrupt `installId`
 * beside a last sent envelope under it, say): the next start would mint a new
 * id, and without this a Delete my data would never erase the old one's
 * rows. Retired with today's date, the longest the server could hold them.
 */
function strandedInstallIds(state: UsageState): string[] {
  const known = new Set<string>([
    ...(state.installId === null ? [] : [state.installId]),
    ...state.retiredIds.map((entry) => entry.id),
    ...state.pendingErase,
  ]);
  const named = [
    ...(state.lastSent?.envelope.installReports ?? []).map((report) => report.installId),
    ...state.queue.installReports.map((report) => report.installId),
  ];

  return [...new Set(named)].filter((id) => !known.has(id));
}

/** `date` moved by `months` calendar months (UTC), `YYYY-MM-DD`; the day is clamped to the month's last. */
export function addMonths(date: string, months: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();

  target.setUTCDate(Math.min(day, lastDay));

  return target.toISOString().slice(0, 10);
}

/**
 * `retired` without the ids retired {@link RETIRED_ID_KEEP_MONTHS} months or
 * more before `today`. No other id is ever dropped: Delete my data promises to
 * erase every id the server may still hold summaries under. Pure.
 */
export function pruneRetiredIds(retired: readonly RetiredId[], today: string): RetiredId[] {
  return retired.filter((entry) => addMonths(entry.retiredOn, RETIRED_ID_KEEP_MONTHS) > today);
}

/** `retired` with `id` retired on `today` (once), pruned. Pure. */
export function retireId(retired: readonly RetiredId[], id: string, today: string): RetiredId[] {
  return pruneRetiredIds([...retired.filter((entry) => entry.id !== id), { id, retiredOn: today }], today);
}
