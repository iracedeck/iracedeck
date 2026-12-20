/**
 * The standing of a car against the player (issue #950): the one rule set the
 * opponent-pit (#622) and opponent-flag (#936, #1274) classifiers share, and
 * the class-space projection fastest-lap (#1571) reads too.
 *
 * It owns the class screen ({@link classScreenMiss}, exported on its own since
 * issue #1758 so a reader that needs only the screen applies this one), the
 * class-space-or-overall projection, the player's standing, the same-lap test,
 * and the player's starting slot over the start-grid step's view
 * ({@link startingSlot}, issue #1758). Each caller keeps its own relation
 * policy on top — opponent-pit's leader exemption and ±2 window, opponent-
 * flags' 1–3 ahead / 1 behind window and race-gap range — because those
 * genuinely differ. A change to the class screen, the projection or the
 * same-lap span is made here, so the callers cannot drift apart again (the
 * two copies this replaces had already disagreed on the class rule).
 *
 * Pure: it reads the canonical order it is handed (`race-positions.md`; the
 * frozen order, or the grid before the green, threaded in by the translator)
 * and never computes positions itself, and it imports no `TranslatorState`.
 *
 * The decision record is
 * `docs/superpowers/specs/2026-11-08-issue-950-shared-standings-classifier.md`.
 */
import { classPositionFromOrder, type TelemetryData } from "@iracedeck/iracing-sdk";

import { plainCarProgress } from "./car-progress.js";
import type { StartGridView } from "./start-grid.js";

/**
 * Lap-progress scores at least this far apart are on different laps.
 *
 * The test is on the lap-progress score (`CarIdxLapCompleted +
 * CarIdxLapDistPct`, as the tick's line reading, {@link carProgressThisTick}),
 * not on raw `CarIdxLap` equality: around the S/F line a
 * car just across it and one just short of it read different lap numbers
 * while being metres apart, and the score form is what the position machinery
 * ranks by. A pair straddling the line (`4 + 0.98` against `5 + 0.01`) is
 * therefore the same lap, and one a full lap apart is not.
 */
export const SAME_LAP_SPAN = 1.0;

/**
 * A car's position in the canonical order: its class position
 * (`classPositionFromOrder`, #588's class space) in a multi-class race, its
 * overall rank otherwise.
 *
 * @param positions - The canonical order, 1-based ranks indexed by carIdx (`0` unranked)
 * @param carClasses - `CarIdxClass`; read only in a multi-class race
 * @returns The position, or `0` when it cannot be resolved
 */
export function standingPosition(
  positions: readonly number[],
  carClasses: number[] | undefined,
  carIdx: number,
  isMultiClass: boolean,
): number {
  return isMultiClass ? classPositionFromOrder(positions, carClasses, carIdx) : (positions[carIdx] ?? 0);
}

/**
 * The live line-progress step's per-car readings for one tick (#1742,
 * decision 1): each car's race progress, `CarIdxLapCompleted +
 * CarIdxLapDistPct` corrected at the start/finish line (`readCarProgress`),
 * or `null` for a car with no reading. Indexed by carIdx; an index past the
 * end reads no reading too.
 */
export type ProgressReadings = readonly (number | null)[];

/**
 * A car's race progress this tick: the ONE way every live reader of race
 * progress takes it (#1742, decision 2) — the freeze and the ranking
 * (`race-finish.ts`), the same-lap test here, and the in-world screens of
 * opponent-pit and opponent-flags.
 *
 * With the tick's readings ({@link ProgressReadings}) it is the car's reading,
 * so every reader shares the line scale. Without them (`null` or omitted: a
 * tick the live step threw on, or a caller not yet handed them) it is the
 * plain sum through the same core with no memory (`plainCarProgress`), the
 * spec's fallback, which keeps today's scale.
 *
 * @returns The progress, or `null` when the car has no reading this tick — a
 * car out of the world (iRacing's `-1`), one before its first crossing, a
 * missing or non-finite entry — never a `0` stand-in, which could misread a
 * lapped car as on the same lap, and never a `NaN`, against which every lap
 * comparison is false
 */
export function carProgressThisTick(
  telemetry: TelemetryData,
  carIdx: number,
  readings?: ProgressReadings | null,
): number | null {
  if (readings === null || readings === undefined) return plainCarProgress(telemetry, carIdx);

  const reading = readings[carIdx];

  return typeof reading === "number" && Number.isFinite(reading) ? reading : null;
}

/**
 * The player's side of every check, the same for every car on a tick — so a
 * caller resolves it once per pass (the class position is an O(field) walk).
 */
export type PlayerStanding = {
  /** The player's position from {@link standingPosition}; `0` when unresolved. */
  pos: number;
  /** The player's race progress ({@link carProgressThisTick}); `null` when unreadable. */
  progress: number | null;
};

/**
 * Resolve the player's {@link PlayerStanding} from this tick's telemetry and
 * canonical order.
 *
 * @param readings - The tick's line-progress readings ({@link ProgressReadings}); `null` or omitted = the plain sum ({@link carProgressThisTick})
 */
export function resolvePlayerStanding(
  telemetry: TelemetryData,
  positions: readonly number[],
  playerCarIdx: number,
  isMultiClass: boolean,
  readings?: ProgressReadings | null,
): PlayerStanding {
  return {
    pos: standingPosition(positions, telemetry.CarIdxClass, playerCarIdx, isMultiClass),
    progress: carProgressThisTick(telemetry, playerCarIdx, readings),
  };
}

/**
 * Why standings cannot place a car against the player. Spelled as
 * opponent-flags' #1273 held-back reasons, which log them as they are.
 */
export type StandingMiss =
  | "class-unreadable"
  | "different-class"
  | "position-unresolved"
  | "player-progress-unreadable"
  | "car-progress-unreadable"
  | "different-lap";

/**
 * The class screen (issues #950, #1274, #1758): whether a car's class keeps it
 * from counting against the player, and why.
 *
 * - In a multi-class session an unreadable class — the car's or the player's
 *   — is `class-unreadable`, since the class decides the class positions too.
 * - In ANY session two readable classes that differ are `different-class`:
 *   `isMultiClass` reads false while session info is missing, and a
 *   single-class session's classes are all equal anyway, so a single-class
 *   session without `CarIdxClass` still passes (#1274's rule).
 *
 * Readable means a number. The one statement of the screen:
 * {@link resolveStanding} applies it first, and a reader that needs only the
 * screen calls it directly, so a change to it is made here.
 *
 * @param carClasses - `CarIdxClass`
 * @returns The miss, or `null` when the car passes the screen
 */
export function classScreenMiss(
  carClasses: readonly number[] | undefined,
  playerCarIdx: number,
  carIdx: number,
  isMultiClass: boolean,
): Extract<StandingMiss, "class-unreadable" | "different-class"> | null {
  const playerClass = carClasses?.[playerCarIdx];
  const carClass = carClasses?.[carIdx];
  const classesReadable = typeof playerClass === "number" && typeof carClass === "number";

  if (isMultiClass && !classesReadable) return "class-unreadable";

  if (classesReadable && playerClass !== carClass) return "different-class";

  return null;
}

/**
 * A car's standing against the player. Placed (`reason: null`) with
 * `placesAhead = playerPos − carPos`, positive for a car ahead; or a miss with
 * the first check that failed. A miss carries both positions from the position
 * step on, and `0` for both on a class miss, before they are resolved.
 */
export type Standing =
  | { reason: null; carPos: number; playerPos: number; placesAhead: number }
  | { reason: StandingMiss; carPos: number; playerPos: number };

/**
 * Place a car against the player. The checks run in this order, and the
 * first that fails names the miss:
 *
 * 1. **Class.** The class screen, {@link classScreenMiss}: `class-unreadable`
 *    or `different-class`.
 * 2. **Positions.** A car or player position `≤ 0` is `position-unresolved`.
 * 3. **Player progress.** An unreadable player lap progress is
 *    `player-progress-unreadable` — nothing is known about the lap then.
 * 4. **Car progress.** An unreadable car lap progress is
 *    `car-progress-unreadable`. Both callers screen the car's in-world state
 *    first (a reading this tick, the same {@link carProgressThisTick}), so
 *    they never reach it; a pure function does not assume that.
 * 5. **Same lap.** Lap-progress scores {@link SAME_LAP_SPAN} or more apart
 *    are `different-lap`.
 *
 * Both progresses are the tick's line readings when the caller hands them in
 * (#1742, decisions 2 and 7), so a car whose counter and fraction disagree for
 * a tick at the line is not `different-lap` for that tick, and the same-lap
 * test reads the scale the race gap reads. The player's standing must come
 * from the same readings ({@link resolvePlayerStanding}).
 *
 * @param player - The player's standing this tick, from {@link resolvePlayerStanding}
 * @param readings - The tick's line-progress readings ({@link ProgressReadings}); `null` or omitted = the plain sum ({@link carProgressThisTick})
 */
export function resolveStanding(
  telemetry: TelemetryData,
  positions: readonly number[],
  player: PlayerStanding,
  playerCarIdx: number,
  carIdx: number,
  isMultiClass: boolean,
  readings?: ProgressReadings | null,
): Standing {
  const carClasses = telemetry.CarIdxClass;
  const classMiss = classScreenMiss(carClasses, playerCarIdx, carIdx, isMultiClass);

  if (classMiss !== null) return { reason: classMiss, carPos: 0, playerPos: 0 };

  const carPos = standingPosition(positions, carClasses, carIdx, isMultiClass);
  const playerPos = player.pos;

  if (carPos <= 0 || playerPos <= 0) return { reason: "position-unresolved", carPos, playerPos };

  if (player.progress === null) return { reason: "player-progress-unreadable", carPos, playerPos };

  const carProgress = carProgressThisTick(telemetry, carIdx, readings);

  if (carProgress === null) return { reason: "car-progress-unreadable", carPos, playerPos };

  if (Math.abs(carProgress - player.progress) >= SAME_LAP_SPAN) return { reason: "different-lap", carPos, playerPos };

  return { reason: null, carPos, playerPos, placesAhead: playerPos - carPos };
}

/**
 * The start grid restricted to its starters (issue #1758): the grid's ranks,
 * by carIdx, with every car that did not take the start read as `0`, so a
 * no-show or a pit-lane starter is not in it. The order the field leaves from;
 * {@link startingSlot} counts in it, and the overtake seed hands it to the
 * retirement classifier as the order before the first racing tick.
 *
 * @param view - The start-grid step's view this tick (`diff/start-grid.ts`)
 * @returns A new array, ranks may have holes
 */
export function starterOrder(view: StartGridView): number[] {
  return view.grid.map((rank, carIdx) => (view.starters[carIdx] === true ? rank : 0));
}

/**
 * Whether a `CarIdxClass` reading is a class id: a non-negative integer. The
 * sim reads `-1` for a car with no class; {@link playerClassPosition} places
 * the player in class only on an id.
 */
export function isClassId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * The player's class position in an order (issues #1758, #1924): the class
 * projection (`classPositionFromOrder`) when the player's class is a class
 * id, `0` when it is not. The sim reads `-1` for a car with no class (the
 * pace car, `traffic-arrival.ts`), and projected on `-1` the player would
 * be ranked among the classless cars, a class position with no meaning;
 * `CarIdxClass` missing, or without an entry for the player, reads `0` too.
 * The one statement of that guard: overtakes, the start-settled diff and
 * {@link startingSlot} all place the player in class through it.
 *
 * @param order - 1-based ranks indexed by carIdx (`0` unranked): the canonical order, or the start grid's starters
 * @param carClasses - `CarIdxClass`
 * @returns The class position, or `0` when it cannot be derived
 */
export function playerClassPosition(
  order: readonly number[],
  carClasses: number[] | undefined,
  playerCarIdx: number,
): number {
  return isClassId(carClasses?.[playerCarIdx]) ? classPositionFromOrder(order, carClasses, playerCarIdx) : 0;
}

/**
 * The player's place in this tick's canonical order (issue #1924): the overall
 * rank, the class position ({@link playerClassPosition}, so an unknown class
 * reads `0`), and the effective one a position is detected and counted in,
 * the class position in a multi-class race and the overall rank otherwise.
 * Unlike {@link standingPosition} it never places the player in a class they
 * have no id for.
 *
 * @param positions - The canonical order, 1-based ranks indexed by carIdx (`0` unranked)
 * @param carClasses - `CarIdxClass`
 * @returns Each position, `0` when it cannot be resolved
 */
export function playerLiveStanding(
  positions: readonly number[],
  carClasses: number[] | undefined,
  playerCarIdx: number,
  isMultiClass: boolean,
): { overall: number; class: number; effective: number } {
  const overall = playerCarIdx >= 0 ? (positions[playerCarIdx] ?? 0) : 0;
  const cls = playerClassPosition(positions, carClasses, playerCarIdx);

  return { overall, class: cls, effective: isMultiClass ? cls : overall };
}

/**
 * The player's starting slot (issue #1758): where they start among the cars
 * that take the start, overall and in their class.
 *
 * - `overall` is one plus the starters ranked ahead of the player on the grid.
 * - `class` is `classPositionFromOrder` over the grid restricted to the
 *   starters: one plus the starters of the player's class ranked ahead.
 *
 * Only starters count, so a no-show or a pit-lane starter listed ahead of the
 * player is never counted, while a car that stalls on the grid is. Nothing is
 * sorted: both are counts over the grid's ranks, which may have holes.
 *
 * `class` is `0` when it cannot be derived: `CarIdxClass` missing, without an
 * entry for the player, or reading no class id for them (the sim's `-1` for a
 * car with no class, which projected would rank the player first among the
 * cars sharing it). The slot
 * still answers then, because `overall` is known; what a `0` class means for a
 * reader in class space is the reader's decision.
 *
 * @param view - The start-grid step's view this tick (`diff/start-grid.ts`); `null` before any grid tick
 * @param carClasses - `CarIdxClass`
 * @returns The slot, or `null` when there is no view or the player is not a starter
 */
export function startingSlot(
  view: StartGridView | null,
  carClasses: number[] | undefined,
  playerCarIdx: number,
): { overall: number; class: number } | null {
  if (view === null || view.starters[playerCarIdx] !== true) return null;

  const playerRank = view.grid[playerCarIdx] ?? 0;
  const starterGrid = starterOrder(view);
  let ahead = 0;

  for (const rank of starterGrid) if (rank > 0 && rank < playerRank) ahead++;

  return { overall: ahead + 1, class: playerClassPosition(starterGrid, carClasses, playerCarIdx) };
}
