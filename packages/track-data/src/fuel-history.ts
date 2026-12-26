/**
 * The fuel history of a track file (issue #1081): the pure model of the laps
 * of fuel use kept per car, beside the pit-lane landmarks in the same
 * per-track file.
 *
 * A sim's translator measures a lap's fuel use and decides whether the lap may
 * count; this module says what a stored lap is, when two are the same lap, and
 * which are kept. The store (`@iracedeck/track-store`) persists the section
 * and never reimplements any of it. Like the landmark model it does no IO and
 * reads no clock.
 *
 * This is personal driving data and never leaves the machine: the later
 * shared upload is a projection of the pit-lane section alone.
 *
 * Design: `docs/superpowers/specs/2026-09-01-issue-1081-fuel-history-persistence.md`.
 */

/** Version of the fuel section this code reads and writes. */
export const FUEL_SECTION_VERSION = 1;

/**
 * Laps kept per car, the newest by `endedAt`. Also the length of the live
 * tracker's rolling buffer, which the stored laps become the starting contents
 * of. Changing it needs a {@link FUEL_SECTION_VERSION} bump: an older build
 * sharing the file would trim it to its own number.
 */
export const FUEL_HISTORY_CAP = 20;

/**
 * How far apart two records of one lap may end, in milliseconds, and still be
 * that one lap. Two deck hosts read the same sim and record the same lap a
 * tick or so apart, while an offline session's lap 7 a week later has the same
 * numbers (its subsession is always 0).
 */
export const FUEL_LAP_DUPLICATE_WINDOW_MS = 60_000;

/** The car a lap was driven in. The examples are iRacing's, the one sim read today. */
export interface FuelCarIdentity {
  /** The sim's id of the car (iRacing: the player's `CarID`), a non-negative integer. */
  carId: number;
  /** The sim's name of the car (iRacing: `CarPath`), kept for a reader of the file and for re-keying. */
  carPath: string;
}

/** One lap's fuel use, as recorded: only a lap fit for an average is ever stored. */
export interface FuelHistoryLap {
  /** The sim's id of the subsession; `0` offline (iRacing: `WeekendInfo.SubSessionID`). */
  subSessionId: number;
  /** The session within it (iRacing: `SessionNum`). */
  sessionNum: number;
  /** The sim's number of the lap (iRacing: `Lap` while it was driven). */
  lap: number;
  /** ISO wall-clock time the lap ended. */
  endedAt: string;
  /**
   * The kind of session it was driven in (`test`, `practice`, `race`), or
   * `null` for one the publisher does not know. Never read today: it is what
   * lets a later version prefer race laps without discarding the history.
   */
  sessionKind: string | null;
  /** Fuel used over the lap, liters. */
  fuelUsed: number;
  /** Lap time, seconds. */
  lapTime: number;
}

/** One car's stored laps. */
export interface FuelCarRecord {
  carPath: string;
  /** At most {@link FUEL_HISTORY_CAP}, oldest first. */
  laps: FuelHistoryLap[];
  [key: string]: unknown;
}

/** The fuel section of a per-track file. */
export interface FuelSection {
  version: number;
  /** By car id, as a string. */
  cars: Record<string, FuelCarRecord>;
  [key: string]: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isPositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/** Whether a value is a car a lap can be stored under. */
export function isFuelCarIdentity(value: unknown): value is FuelCarIdentity {
  return isPlainObject(value) && isCount(value.carId) && typeof value.carPath === "string";
}

/** Whether a value is a usable stored lap. Unknown keys beside the known ones are allowed. */
export function isFuelHistoryLap(value: unknown): value is FuelHistoryLap {
  return (
    isPlainObject(value) &&
    isCount(value.subSessionId) &&
    isCount(value.sessionNum) &&
    isCount(value.lap) &&
    typeof value.endedAt === "string" &&
    Number.isFinite(Date.parse(value.endedAt)) &&
    (value.sessionKind === null || typeof value.sessionKind === "string") &&
    isPositive(value.fuelUsed) &&
    isPositive(value.lapTime)
  );
}

/** Whether two records are of one lap ({@link FUEL_LAP_DUPLICATE_WINDOW_MS}). */
export function isDuplicateFuelLap(a: FuelHistoryLap, b: FuelHistoryLap): boolean {
  return (
    a.subSessionId === b.subSessionId &&
    a.sessionNum === b.sessionNum &&
    a.lap === b.lap &&
    Math.abs(Date.parse(a.endedAt) - Date.parse(b.endedAt)) < FUEL_LAP_DUPLICATE_WINDOW_MS
  );
}

/** Oldest first; laps that ended together are ordered by their numbers, so every process evicts the same one. */
function compareLaps(a: FuelHistoryLap, b: FuelHistoryLap): number {
  return (
    Date.parse(a.endedAt) - Date.parse(b.endedAt) ||
    a.subSessionId - b.subSessionId ||
    a.sessionNum - b.sessionNum ||
    a.lap - b.lap
  );
}

function orderAndTrim(laps: readonly FuelHistoryLap[]): FuelHistoryLap[] {
  return [...laps].sort(compareLaps).slice(-FUEL_HISTORY_CAP);
}

/** What {@link foldFuelLap} did with a lap. */
export type FuelLapFoldResult =
  { accepted: true; section: FuelSection } | { accepted: false; reason: "invalid" | "duplicate" | "stale" };

/** An empty section. */
export function createFuelSection(): FuelSection {
  return { version: FUEL_SECTION_VERSION, cars: {} };
}

/** The stored laps of a car, oldest first; empty when it has none. */
export function fuelLapsOf(section: FuelSection | undefined, carId: number): readonly FuelHistoryLap[] {
  const key = String(carId);

  return section !== undefined && Object.hasOwn(section.cars, key) ? section.cars[key]!.laps : [];
}

/**
 * Add one lap to a car's stored laps: the only way a lap enters a section. A
 * lap already there ({@link isDuplicateFuelLap}) and one older than every lap
 * of a full car change nothing, so folding a lap twice, or two processes' laps
 * in either order, ends with the same laps. That is what makes the store's
 * merge on write safe. (Of two processes' records of one lap the first folded
 * stays; they differ by a tick in `endedAt` and in nothing else.)
 *
 * The section is never mutated. The car's `carPath` becomes the lap's: the id
 * is the key, so a renamed car keeps its history.
 */
export function foldFuelLap(
  section: FuelSection | undefined,
  car: FuelCarIdentity,
  lap: FuelHistoryLap,
): FuelLapFoldResult {
  if (!isFuelCarIdentity(car) || !isFuelHistoryLap(lap)) return { accepted: false, reason: "invalid" };

  const current = fuelLapsOf(section, car.carId);

  if (current.some((stored) => isDuplicateFuelLap(stored, lap))) return { accepted: false, reason: "duplicate" };

  const added = { ...lap };
  const laps = orderAndTrim([...current, added]);

  if (!laps.includes(added)) return { accepted: false, reason: "stale" };

  const base = section ?? createFuelSection();
  const key = String(car.carId);

  return {
    accepted: true,
    section: {
      ...base,
      cars: { ...base.cars, [key]: { ...(base.cars[key] ?? {}), carPath: car.carPath, laps } },
    },
  };
}

/**
 * Whether a value read from a file is a fuel section written by a newer
 * version of this code: carried through a write as it is, never read and never
 * taken for a corrupt one ({@link normalizeFuelSection} answers `null` for it).
 */
export function isNewerFuelSection(raw: unknown): boolean {
  return (
    isPlainObject(raw) &&
    typeof raw.version === "number" &&
    Number.isFinite(raw.version) &&
    raw.version > FUEL_SECTION_VERSION
  );
}

function normalizeCar(raw: unknown): FuelCarRecord | null {
  if (!isPlainObject(raw) || !Array.isArray(raw.laps)) return null;

  return {
    ...raw,
    carPath: typeof raw.carPath === "string" ? raw.carPath : "",
    laps: orderAndTrim(raw.laps.filter(isFuelHistoryLap).map((lap) => ({ ...lap }))),
  };
}

/**
 * Read a fuel section from parsed JSON. `null` when the shape is wrong (not an
 * object, no integer `version` from 1 up, no `cars` object) or the version is
 * newer than this code ({@link isNewerFuelSection}). A malformed lap is
 * dropped, and so is a car with no list of laps; unknown keys at every level
 * are kept.
 */
export function normalizeFuelSection(raw: unknown): FuelSection | null {
  if (!isPlainObject(raw)) return null;

  const { version, cars } = raw;

  if (!isCount(version) || version < 1 || version > FUEL_SECTION_VERSION || !isPlainObject(cars)) return null;

  const normalized: [string, FuelCarRecord][] = [];

  for (const [key, value] of Object.entries(cars)) {
    const car = normalizeCar(value);

    if (car !== null) normalized.push([key, car]);
  }

  // `fromEntries` defines each key as the object's own, whatever the file named it.
  return { ...raw, version, cars: Object.fromEntries(normalized) };
}
