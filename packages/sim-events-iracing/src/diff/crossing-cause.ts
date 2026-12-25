/**
 * Why a place changed hands (issue #943): every car that crosses the player in
 * the canonical order, and the cause of the crossing.
 *
 * A car `c` is a **gained** crossing when it ranked ahead of the player on the
 * previous order and ranks behind on this one, and a **lost** crossing the
 * other way round. The orders are the canonical ones (`race-positions.md`):
 * the overtake diff hands the order of the last tick it completed and this
 * tick's. None of these is a crossing: the player, the pace car, a car
 * unranked on either tick, and in a multi-class race a car #950's class screen
 * rejects (`classScreenMiss`, `diff/standings.ts`). A lapped car in its box is
 * therefore never one: the order ranks lap progress, and the player does not
 * overtake it in that order by driving past its box.
 *
 * {@link classifyCrossing} is the one statement of the cause, decided on the
 * tick of the crossing:
 *
 * - `pit`: the car is in the pit lane or its stall. In the world, that is its
 *   place this tick and it is not held in the self-managed order; out of the
 *   world (a remote blink), it is the place it was last seen in, unless it was
 *   already held there. Per-car pit state comes from the pit-place tracker's
 *   view (`car-pit-place.ts`, over `CarIdxTrackSurface`), never from
 *   `CarIdxOnPitRoad`.
 * - `retirement`: the car is held in the self-managed order for any other
 *   reason (a tow or teleport, a disconnect, a finisher), or was released from
 *   the hold on this tick (#697). A car towed to its box is held at its
 *   pre-tow place on the circuit: the player crosses it where it crashed, not
 *   at the pits, so it stays a retirement, in its box and after it leaves the
 *   world from there (`heldBeforeLeavingWorld`, `race-finish.ts`).
 * - `racing`: anything else.
 *
 * **A car passed on its way in (#1728).** The view keeps a car on the circuit
 * until its pit entry is confirmed, a second or three into the approach zone,
 * so a crossing on those ticks is `racing` for a car that is pitting. Such a
 * crossing carries `awaitingPitEntrySince`, and {@link settleAwaitedPitEntries}
 * says when the entry is confirmed: the overtake diff then makes the crossing
 * `pit`, and judges no change it belongs to before that
 * (`OVERTAKE_PIT_ENTRY_WAIT_MS`, `overtakes.ts`). A car that only clipped the
 * zone keeps its cause.
 *
 * With no view (the tracker's seed tick, or a throw) no crossing is `pit`, so
 * a gain falls back to an ordinary pass. The incident cause (a spun or
 * crawling car) is #942's to add here. Decision record:
 * `docs/superpowers/specs/2026-11-22-issue-943-pitted-car-gains.md`, decision 1.
 */
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import { type CarPitPlaceTick, lastSeenPitPlace } from "./car-pit-place.js";
import { classScreenMiss } from "./standings.js";

/** Why a car and the player swapped places in the canonical order. */
export type CrossingCause = "pit" | "retirement" | "racing";

/** `gained`: the player moved ahead of the car; `lost`: the car moved ahead of the player. */
export type CrossingDirection = "gained" | "lost";

/** One car that crossed the player, with its cause. */
export type Crossing = {
  readonly carIdx: number;
  readonly direction: CrossingDirection;
  readonly cause: CrossingCause;
  /**
   * Set on a crossing that is `pit` if the car's open approach is confirmed
   * (#1728): the tick (ms) it was made on. Absent otherwise.
   */
  readonly awaitingPitEntrySince?: number;
};

/** The facts {@link classifyCrossing} reads, all of this tick. */
export type CrossingFacts = {
  /** The tick's clock (ms). */
  readonly now: number;
  /** Cars held at their last place on track this tick (`positionFrozen`, `diff/race-finish.ts`). */
  readonly positionFrozen: ReadonlySet<number>;
  /** Cars released from that hold on this tick (`positionJustReleased`). */
  readonly positionJustReleased: ReadonlySet<number>;
  /** The pit-place tracker's view this tick; `null` on its seed tick and when it threw. */
  readonly carPitPlaces: CarPitPlaceTick | null;
  /**
   * Whether a held car was already held on its last tick in the world
   * (`heldBeforeLeavingWorld`, `diff/race-finish.ts`): a car towed to its box
   * before it left, whose place in the order is where it was towed from.
   */
  readonly heldBeforeLeavingWorld: (carIdx: number) => boolean;
};

/** Which cars can be a crossing at all. */
export type CrossingScreen = {
  /** The pace car's index, never a crossing; `null` when unknown. */
  readonly paceCarIdx: number | null;
  /** `CarIdxClass`, read by the class screen in a multi-class race. */
  readonly carClasses: readonly number[] | undefined;
  /** Whether the race has more than one class: the class screen applies only then. */
  readonly isMultiClass: boolean;
};

/**
 * The cause of one car's crossing of the player, from this tick's facts.
 *
 * A car released this tick is back on the circuit by the release rule, so it
 * is decided first. A car out of the world is always held, so its pit-lane
 * test comes before the hold, and asks whether it was held before it left; a
 * car in the world and held is a tow in its box (or a car that blinked and has
 * not yet rejoined), whatever surface it reads.
 *
 * @param entryAssumed - Judge a car whose approach is still unconfirmed as if its entry were (#1728)
 */
export function classifyCrossing(carIdx: number, facts: CrossingFacts, entryAssumed = false): CrossingCause {
  if (facts.positionJustReleased.has(carIdx)) return "retirement";

  const view = facts.carPitPlaces;
  const frozen = facts.positionFrozen.has(carIdx);

  if (view === null) return frozen ? "retirement" : "racing";

  const lastSeen = lastSeenPitPlace(view, carIdx);
  const inPits = lastSeen === "pitLane" || lastSeen === "stall" || (entryAssumed && view.approaching.includes(carIdx));
  const inWorld = (view.current[carIdx] ?? null) !== null;

  if (inWorld) {
    if (frozen) return "retirement";

    return inPits ? "pit" : "racing";
  }

  if (inPits && !facts.heldBeforeLeavingWorld(carIdx)) return "pit";

  return frozen ? "retirement" : "racing";
}

/**
 * Every car that crossed the player between two canonical orders, each with
 * its cause. Empty when either order does not rank the player. Each car is
 * read as a unit (`runUnit`): a car whose read throws is no crossing this
 * tick, and the others still are.
 *
 * @param previousOrder - The order on the last tick the caller completed (1-based rank by carIdx, `0` unranked)
 * @param order - This tick's order, same shape
 * @param runUnit - The translator hands `steps.runUnit`; the default catches nothing, so these tests stay loud
 */
export function detectCrossings(
  previousOrder: readonly number[],
  order: readonly number[],
  playerCarIdx: number,
  screen: CrossingScreen,
  facts: CrossingFacts,
  runUnit: UnitRunner = runUnitsDirectly,
): Crossing[] {
  return carsThatChangedSides(
    previousOrder,
    order,
    playerCarIdx,
    screen,
    (carIdx) => {
      const cause = classifyCrossing(carIdx, facts);
      const awaitingPitEntry = cause !== "pit" && classifyCrossing(carIdx, facts, true) === "pit";

      return awaitingPitEntry ? { cause, awaitingPitEntrySince: facts.now } : { cause };
    },
    runUnit,
  );
}

/**
 * Every car on the other side of the player in `order` than in
 * `previousOrder`, screened as {@link detectCrossings} says, each with the
 * cause `readCar` gives it. The two orders may be any number of ticks apart
 * (issue #1990): a car that crossed several times and ended where it began is
 * not in the answer.
 */
export function carsThatChangedSides(
  previousOrder: readonly number[],
  order: readonly number[],
  playerCarIdx: number,
  screen: CrossingScreen,
  readCar: (carIdx: number) => Pick<Crossing, "cause" | "awaitingPitEntrySince">,
  runUnit: UnitRunner = runUnitsDirectly,
): Crossing[] {
  const crossings: Crossing[] = [];
  const previousPlayerRank = previousOrder[playerCarIdx];
  const playerRank = order[playerCarIdx];

  if (!isRanked(previousPlayerRank) || !isRanked(playerRank)) return crossings;

  const count = Math.min(previousOrder.length, order.length);

  for (let carIdx = 0; carIdx < count; carIdx++) {
    if (carIdx === playerCarIdx || carIdx === screen.paceCarIdx) continue;

    runUnit<never>(noEmit, () => {
      const previousRank = previousOrder[carIdx];
      const rank = order[carIdx];

      if (!isRanked(previousRank) || !isRanked(rank)) return;

      const wasAhead = previousRank < previousPlayerRank;
      const isAhead = rank < playerRank;

      if (wasAhead === isAhead) return;

      if (screen.isMultiClass && classScreenMiss(screen.carClasses, playerCarIdx, carIdx, true) !== null) return;

      crossings.push({ carIdx, direction: wasAhead ? "gained" : "lost", ...readCar(carIdx) });
    });
  }

  return crossings;
}

/**
 * The cars ahead of the player in `order` that `otherOrder` does not rank,
 * screened as {@link detectCrossings} says. No crossing was seen for one, yet
 * each moves the player a place: one that joined the order ahead of them
 * (`order` the later one), or one that was ahead and left it (`order` the
 * earlier one).
 */
export function carsAheadUnrankedIn(
  otherOrder: readonly number[],
  order: readonly number[],
  playerCarIdx: number,
  screen: CrossingScreen,
): number[] {
  const playerRank = order[playerCarIdx];

  if (!isRanked(playerRank)) return [];

  return order.flatMap((rank, carIdx) => {
    if (carIdx === screen.paceCarIdx || !isRanked(rank) || rank >= playerRank) return [];

    if (isRanked(otherOrder[carIdx])) return [];

    if (screen.isMultiClass && classScreenMiss(screen.carClasses, playerCarIdx, carIdx, true) !== null) return [];

    return [carIdx];
  });
}

/**
 * What became of the approaches a crossing awaited (#1728): the cars whose
 * approach is over, each with whether it ended in a pit entry. `entered` for a
 * car {@link classifyCrossing} finds in the pits, on the tick its entry was
 * confirmed or a later one; not for any other, one held after a tow included,
 * whose crossing keeps the cause it had. A car still on its approach is not in
 * the answer, and with no view no car is. Each car is read as a unit: one
 * whose read throws is not in the answer either, so it is still awaited, and
 * the others are. Writes nothing.
 *
 * @param awaiting - The cars whose crossing awaits a pit entry (`pitCycle.awaiting`)
 * @param runUnit - The translator hands `steps.runUnit`; the default catches nothing, so these tests stay loud
 */
export function settleAwaitedPitEntries(
  awaiting: ReadonlyMap<number, number>,
  facts: CrossingFacts,
  runUnit: UnitRunner = runUnitsDirectly,
): { readonly carIdx: number; readonly entered: boolean }[] {
  const view = facts.carPitPlaces;

  if (view === null) return [];

  const settled: { carIdx: number; entered: boolean }[] = [];

  for (const carIdx of awaiting.keys()) {
    if (view.approaching.includes(carIdx)) continue;

    runUnit<never>(noEmit, () => {
      settled.push({ carIdx, entered: classifyCrossing(carIdx, facts) === "pit" });
    });
  }

  return settled;
}

/** The units here publish nothing. */
const noEmit = (): void => {};

function isRanked(rank: number | undefined): rank is number {
  return typeof rank === "number" && rank > 0;
}
