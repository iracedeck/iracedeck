/**
 * Overtake gain / loss detection (issues #574, #1758).
 *
 * Emits two paired events when the player's race position changes mid-race
 * and the new position holds for the sustainment window:
 *
 *   - `overtake.completed` — gained at least one position
 *   - `overtake.lost`      — dropped at least one position
 *
 * Both events carry the same shape (position / previousPosition / class
 * fields / `isMultiClass` / physical-gap to the relevant neighbour). Same
 * gating in both directions:
 *
 *   1. **Race-only.** Practice / qualifying / replay → no emission, state
 *      reset on entry to those modes so a later race seeds cleanly.
 *   2. **Not on pit road.** Pit entry/exit fires phantom position swings
 *      against cars completing laps at racing speed — gate everything. The
 *      player's own pit stop extends this (issue #1756): while
 *      `heldForPitStop` is true, from the pit-lane entry to ten seconds after
 *      the rejoin, the same path runs, since `position.pitVisitSettled` carries
 *      every place that changed hands in the stop.
 *   2b. **Not pre-green (issue #647).** Grid / warmup / parade-lap shuffling
 *      isn't a caution, so it leaked phantom "Nice pass" / "we lost a
 *      position" callouts before the green flag. Suppress during the
 *      pre-racing states (`isPreGreen` — Invalid / GetInCar / Warmup /
 *      ParadeLaps), rolling the baseline silently like the caution branch so
 *      the first racing tick measures from the settled green-flag order. NOT
 *      `!== Racing`: Checkered / CoolDown stay live (late-race passes still
 *      fire) and a missing `SessionState` defaults to allowed for back-compat.
 *   3. **Not under caution.** Yellow / caution flags freeze the baseline
 *      silently so the recovery wave doesn't surface a chain of swaps as
 *      the field shuffles into formation.
 *   4. **First-tick seed.** Connecting mid-drive captures the current
 *      position as the baseline and emits nothing — without this, the
 *      diff would synthesize a "you just gained 5 positions" callout the
 *      moment the user connects.
 *   5. **Sustainment.** New position must hold for `OVERTAKE_HOLD_MS`
 *      (3000 ms). Filters wheel-to-wheel oscillation that swaps the lead
 *      every corner. Longer while one of its cars is on an approach with no
 *      pit entry confirmed (#1728), `OVERTAKE_PIT_ENTRY_WAIT_MS` at the most;
 *      and nothing is judged while the player is on one.
 *   6. **Sim-glitch filter.** A jump of more than `OVERTAKE_MAX_JUMP`
 *      positions in a single tick is treated as a teleport / tow / DC
 *      and ignored.
 *   7. **Physical-gap gate.** At the emission tick, the gap between the
 *      player and the relevant neighbour (whoever's now immediately
 *      behind for a gain; immediately ahead for a loss) must be at least
 *      `OVERTAKE_MIN_GAP_M` meters. Filters the "3 seconds clean but
 *      still side-by-side" edge case where the sustainment passes but
 *      contact / re-pass is still imminent. When track length isn't
 *      known yet (YAML not parsed), the gap is treated as unknown and
 *      the emission proceeds without the gate (don't punish missing data).
 *
 * **One order, one projection (issue #1758).** Every position the diff reads
 * comes from the canonical order `handleOrderSteps` hands it
 * (`race-positions.md`): the overall position is the order's rank, and the
 * class position is its class projection (`classPositionFromOrder`), the one
 * `getLivePosition()` speaks. No iRacing position counter is read: the
 * official `PlayerCarClassPosition` refreshes at the start/finish line, so
 * detecting on it heard a class pass up to a lap late and missed one made and
 * lost within a lap. Nor is there an official fallback: a detector that
 * switched source between ticks would read the switch as a position change.
 * `isMultiClass` is resolved by the translator from session info and passed
 * through; the diff doesn't poke at `DriverInfo.Drivers` itself.
 *
 * **The detection space (issues #588, #1758).** In a multi-class race the
 * player's OVERALL position churns as other-class cars pass / pit / lap them
 * even while the player holds station in their own class, so detection runs
 * on the CLASS projection when `isMultiClass` is true and on the overall rank
 * otherwise — `standingPosition` (`diff/standings.ts`), the projection the
 * opponent and fastest-lap readers share. The class projection counts only
 * cars of the player's class, so an other-class car moving past never changes
 * it. A multi-class tick on which the projection cannot place the player
 * (`CarIdxClass` missing, without the player, or reading no class id such as
 * the sim's `-1`) is skipped like a tick the order does not rank the player
 * on: nothing moves, a pending change is kept — except under caution or
 * before the green (`standDownUnplaced`): a caution after the green resets
 * the state so the player is seeded live once placed again, and before the
 * green the pending changes are dropped while a grid tick still arms the
 * race-start seed. The space is
 * recorded at the seed; a tick in the other space (`isMultiClass` going from
 * `null` to `true` once session info parses) resets the state and seeds live,
 * silently. The payload carries overall `position` / `previousPosition` and
 * the class projection as `classPosition` / `previousClassPosition` in every
 * race (omitted at `0`); `isLeader` stays overall (#599: leading the race is
 * overall P1).
 *
 * **The gap gate's neighbour.** In class space it is the class neighbour in the
 * same order, `resolveClassNeighbors` (`@iracedeck/race-model`, the one the gap
 * diff uses, the pace car excluded): `behindIdx` for a gain, `aheadIdx` for a loss.
 * In overall space it is the car one rank behind or ahead
 * ({@link findCarIdxAtPosition}), which needs no `CarIdxClass`.
 *
 * **Round-trip suppression (issue #597).** `slice.lastCalledPosition` tracks
 * the position last *announced* by a callout. A confirmed gain/loss is
 * suppressed when the current position equals it — i.e. a round-trip back to
 * the called position (e.g. P10 → P9 → P10) where the intermediate position
 * never sustained long enough to be announced. Without this, only the
 * down-leg of a brief up-down flicker would be spoken ("you lost a position"
 * right after a gain to the same position). It's updated only when a callout
 * is emitted, rolled silently under caution and pre-green, and compared in the
 * detection space.
 *
 * **The race-start seed (issues #599, #1758).** The pre-green branch arms
 * `gridSeedArmed` on a tick whose order source is the qualifying grid; it
 * runs only in a race, off pit road, with the player ranked. The seed
 * consumes the latch and anchors both baselines to the player's starting
 * slot (`startingSlot` over the start-grid view, `diff/start-grid.ts`): their
 * place among the cars that take the start, so a no-show or a pit-lane
 * starter listed ahead is never counted as a place gained after the green.
 * `lastCalledPosition` takes the slot in the detection space, so an early
 * round-trip back to it is suppressed. With no slot (no view, the player not
 * a starter, or a `0` class slot in class space) it seeds live. Nothing else
 * arms: a mid-race connect, a pit-lane start, the first tick after a stop or
 * a tow, and a replay glance all seed from the live position, silently. A
 * caution at the green disarms it, so a race that goes green under caution
 * seeds live at the first green-flag racing tick, not from a grid slot the
 * caution laps have overtaken.
 *
 * **Retirements (issues #603, #697, #1758).** A gain is `fromRetirement` when
 * a car of the player's class ranked ahead last tick is now behind the player
 * (or unranked) and is held at its last place on track (`positionFrozen`) or
 * was released this tick (`positionJustReleased`): a place the player has
 * crossed, never one held car still ahead. In a multi-class race #950's class
 * screen (`classScreenMiss`) leaves other-class cars out; the pace car is left
 * out by its index in every race.
 *
 * **Beside the pits (issues #943, #1990).** Every car that crosses the player
 * in the order gets a cause from `classifyCrossing` (`diff/crossing-cause.ts`):
 * `pit`, `retirement` or `racing`. The first `pit` crossing, in either
 * direction, opens the **quiet window** (the `pitCycle` slice). While it is
 * open nothing is said about places, whatever the cause of a crossing. Once
 * the player is past the pits on an order that has held, the position the diff
 * had settled on before the window is compared with the position now, and the
 * difference is said once ({@link stepQuietWindow}):
 *
 *   - no net change: nothing;
 *   - a net gain on pitted cars, a retirement riding along: one
 *     `position.pittedCarsPassed`, `places` the net gain;
 *   - any other net gain: one `overtake.completed`;
 *   - a net loss only to cars that crossed in the pits: nothing;
 *   - any other net loss: one `overtake.lost`.
 *
 * There is no running count to keep: the places come from the two positions,
 * and the cars from the two orders, so what is said always matches the net
 * change. A change still pending when the window opens was never said, so it is
 * folded in: `pitCycle.settled` is the standing from before it. A tick the jump
 * filter (rule 6) refuses opens no window and drops an open one. A car crossed
 * on its approach is `racing` until its entry is confirmed (#1728): no change is
 * judged while one is awaited, and its confirmation is a pit crossing.
 *
 * `lastCalledPosition` moves to the position the window closes at whether or
 * not a line was said, so the next real pass or loss is measured from there
 * (#1942). Pit road, a caution, the time before the green and every reset drop
 * the window silently. The diff returns the cars behind a change it confirmed
 * on this tick, for #942. Decision records:
 * `docs/superpowers/specs/2026-12-23-issue-1990-one-place-count-past-the-pits.md`
 * and, for the causes and the event,
 * `docs/superpowers/specs/2026-11-22-issue-943-pitted-car-gains.md`.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import { Flags, hasFlag, isPreGreen, readLapFraction, type TelemetryData } from "@iracedeck/iracing-sdk";
import { resolveClassNeighbors } from "@iracedeck/race-model";
import { normalizePitLanePct, type PitLaneResolvedLandmark } from "@iracedeck/track-data";

import type { CanonicalOrderSource } from "../race-order.js";
import {
  createOvertakesState,
  createPlaceReference,
  type OvertakesState,
  type PitCycleState,
  type PitQuietWindow,
  type PlaceReference,
} from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import type { CarPitPlaceTick } from "./car-pit-place.js";
import {
  carsAheadUnrankedIn,
  carsThatChangedSides,
  type Crossing,
  type CrossingFacts,
  type CrossingScreen,
  detectCrossings,
  settleAwaitedPitEntries,
} from "./crossing-cause.js";
import { classScreenMiss, playerLiveStanding, starterOrder, startingSlot } from "./standings.js";
import type { StartGridView } from "./start-grid.js";
import type { EmitFn } from "./types.js";

export const OVERTAKE_HOLD_MS = 3000;
/**
 * The longest a pending change waits, from the crossing, for a car in it to
 * settle an approach whose pit entry is not confirmed yet (#1728). Within about
 * 100 m an approach is confirmed, some 4 to 6 s for a car slowing to pit speed;
 * where the racing line runs through the zone only at the pit-road line (#2227),
 * some 20 s on the longest approach learned so far (502 m, at Misano). A car
 * that only clips the zone settles as it leaves it. One that stops or
 * disappears in the zone settles nothing, and the change is then judged
 * without it.
 */
export const OVERTAKE_PIT_ENTRY_WAIT_MS = 25_000;
/**
 * The largest change in one tick read as a real gain or loss; a bigger jump is
 * a teleport (rule 6 above). The `overtake.lost` catalog doc states this value
 * in words ("more than three places"), since a sim-neutral contract cannot
 * name an iRacing constant: change both together.
 */
export const OVERTAKE_MAX_JUMP = 3;
/**
 * Minimum physical gap (meters) between the player and the relevant
 * neighbour for an `overtake.*` event to emit (issue #574). 10 m
 * approximates "the cars are clear of each other" on both road courses and
 * ovals — a gap below this with the position swap held suggests the cars
 * are still side-by-side and the swap could easily reverse.
 */
export const OVERTAKE_MIN_GAP_M = 10;

/**
 * Without learned pit-lane landmarks, how long after the last pit crossing the
 * quiet window may close (issue #943). Ten seconds covers the far ends of a
 * long pit lane at racing speed.
 */
export const PIT_CYCLE_QUIET_MS = 10_000;
/** The quiet window closes this long after it opened, whatever else holds (issue #943), so none stays open indefinitely. */
export const PIT_CYCLE_MAX_OPEN_MS = 60_000;

/** The events {@link diffOvertakes} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const OVERTAKES_EVENTS = [
  "overtake.completed",
  "overtake.lost",
  "position.pittedCarsPassed",
] as const satisfies readonly SimEventName[];

/**
 * One learned pit-lane landmark as the quiet window reads it: where it is, and whether
 * it predates a track rebuild. The learner's own type, narrowed to what the
 * window reads, so a change to its shape reaches this reader too.
 */
export type PitCycleLandmark = Pick<PitLaneResolvedLandmark, "pct" | "source">;

/**
 * The two pit-lane landmarks whose forward span holds every pitted car the
 * player can pass (issue #943): a remote car reads `AproachingPits` or
 * `InPitStall` only from `approachStart` to `blendEnd`. The learner's whole
 * answer (`resolvePitLaneLandmarks`) fits this shape.
 */
export type PitCycleLandmarks = {
  readonly approachStart: PitCycleLandmark | null;
  readonly blendEnd: PitCycleLandmark | null;
};

/** No crossing consumed: what {@link diffOvertakes} returns on a tick without a confirmation. Shared and frozen. */
const NO_CROSSINGS: readonly Crossing[] = Object.freeze([]);
/** The emit of a unit that publishes nothing. */
const noEmit = (): void => {};

/** What {@link diffOvertakes} reads besides its slice and the tick: other families' facts, as values (issue #1758). */
export type OvertakeTickValues = {
  /**
   * Cars held at their last place on track this tick: `positionFrozen`,
   * written by `updatePositionTracking` (`diff/race-finish.ts`) before the
   * order is read.
   */
  positionFrozen: ReadonlySet<number>;
  /** Cars released from that hold on this tick: `positionJustReleased`, by the same writer. */
  positionJustReleased: ReadonlySet<number>;
  /** The pace cars (`resolvePaceCars`), left out of the class neighbours. */
  paceCars: ReadonlySet<number>;
  /** Which source the tick's canonical order came from (`race-order.ts`); `"grid"` arms the race-start seed. */
  orderSource: CanonicalOrderSource;
  /**
   * The start-grid step's view this tick (`stepStartGrid`, `diff/start-grid.ts`),
   * read by the race-start seed; `null` before any grid tick and when the step
   * threw. Valid for this tick only.
   */
  startGrid: StartGridView | null;
  /**
   * Whether the player's pit-stop window is open this tick (issue #1756):
   * `diffPitStopPosition`'s return (`diff/pit-stop-position.ts`), from the
   * pit-lane entry to the reading ten seconds after the rejoin. While it is
   * true the diff takes the pit-road path (rule 2): it resets and returns, so
   * every place that changes hands in the stop is the stop's, never an
   * overtake, and the first tick after it seeds silently.
   */
  heldForPitStop: boolean;
  /**
   * Whether the player is in the approach zone with no pit entry confirmed
   * (`diffPitApproach`'s return, #1728): the diff then judges and publishes
   * nothing.
   */
  approachUnconfirmed: boolean;
  /**
   * The pit-place tracker's view this tick (`stepCarPitPlaces`,
   * `diff/car-pit-place.ts`), read by the crossing classifier (issue #943);
   * `null` on the tracker's seed tick and when it threw, and no crossing is a
   * pit crossing then. Valid for this tick only.
   */
  carPitPlaces: CarPitPlaceTick | null;
  /**
   * Whether a held car was already held on its last tick in the world
   * (`heldBeforeLeavingWorld`, `diff/race-finish.ts`), read by the crossing
   * classifier (issue #943) for a car out of the world.
   */
  heldBeforeLeavingWorld: (carIdx: number) => boolean;
  /**
   * Reads the learned pit-lane landmarks (issue #943): `null` when the track
   * has none, a `null` member when that landmark is not learned. Called only
   * on a tick the quiet window is open and could close, as the traffic pit-exit
   * detector reads its own.
   */
  readPitLaneLandmarks: () => PitCycleLandmarks | null;
};

/**
 * Detect a held position gain or loss and publish it.
 *
 * @param slice - The diff's own state, the `overtakes` slice
 * @param pitCycle - Its state beside the pits (issue #1990), the `pitCycle` slice: the window is dropped wherever `slice` is reset or silently rolled
 * @param isMultiClass - Whether the race has more than one class: `true` detects in class space, `false` or `null` overall
 * @param trackLengthMeters - The track length (the `trackLength` slice's), `null` when unknown: the gap gate then lets the emission through
 * @param positions - The tick's canonical order (`race-positions.md`), frozen and shared: never written, kept as `previousOrder` and in the pit-cycle references
 * @param runUnit - Runs each car's crossing check, and the quiet window's landmark read, as a unit (#1559): the translator hands `steps.runUnit`, so one car's throw costs that car's crossing only, and a landmark read's throw is the quiet rule for that tick. Defaults to {@link runUnitsDirectly}, which catches nothing
 * @returns The cars behind the change this tick confirmed, or the window it closed compared, on the side of the change, each with its cause; empty on any other tick. Valid for this tick only
 */
export function diffOvertakes(
  slice: OvertakesState,
  pitCycle: PitCycleState,
  telemetry: TelemetryData,
  playerCarIdx: number,
  isRaceSession: boolean,
  isMultiClass: boolean | null,
  trackLengthMeters: number | null,
  now: number,
  emit: EmitFn<(typeof OVERTAKES_EVENTS)[number]>,
  positions: readonly number[],
  values: OvertakeTickValues,
  runUnit: UnitRunner = runUnitsDirectly,
): readonly Crossing[] {
  const onPitRoad = telemetry.OnPitRoad ?? false;

  if (!isRaceSession || onPitRoad || values.heldForPitStop) {
    if (slice.initialized || slice.gridSeedArmed) resetOvertakeState(slice);

    // An open quiet window goes with the reset itself (issue #1990, decision
    // 6), on every tick of this branch: whatever sends a tick here drops it,
    // with no test of its own.
    followBaselines(slice, pitCycle);

    return NO_CROSSINGS;
  }

  const sessionFlags = telemetry.SessionFlags ?? 0;
  const underCaution =
    hasFlag(sessionFlags, Flags.Caution) ||
    hasFlag(sessionFlags, Flags.CautionWaving) ||
    hasFlag(sessionFlags, Flags.Yellow) ||
    hasFlag(sessionFlags, Flags.YellowWaving);

  // Pre-green gate (issue #647): the grid / warmup / parade-lap phases shuffle
  // the field before the green flag, which isn't a caution, so it leaked
  // phantom position callouts. `isPreGreen` is the explicit pre-racing set (NOT
  // `!== Racing`): a missing `SessionState` is `false` (unchanged behaviour for
  // callers that don't supply it) and Checkered / CoolDown stay live. Shared
  // with the Session Info position display so suppression and the displayed
  // grid position agree on when racing has started.
  const preGreen = isPreGreen(telemetry);

  // Detection reads the canonical order (issue #603: towed / finished /
  // left-world cars keep their rank), and the retirement classifier compares
  // it against the order of the last tick the diff completed, so it fires on
  // the tick the player crosses a frozen car's anchor, not just on the tick
  // the car vanished.
  const overallPos = playerCarIdx >= 0 ? positions[playerCarIdx] : -1;

  if (overallPos === undefined || overallPos <= 0) {
    standDownUnplaced(slice, pitCycle, underCaution, preGreen, false, values.orderSource);

    return NO_CROSSINGS;
  }

  const carClasses = telemetry.CarIdxClass as number[] | undefined;
  const classSpace = isMultiClass === true;
  // The detection position (issue #1758): the class projection in a
  // multi-class race, the overall rank otherwise. A player whose class is not
  // a class id is never placed in class (`playerClassPosition`,
  // `diff/standings.ts`), so in a multi-class race the order does not rank
  // them on that tick.
  const live = playerLiveStanding(positions, carClasses, playerCarIdx, classSpace);
  const currentPos = live.effective;

  if (currentPos <= 0) {
    standDownUnplaced(slice, pitCycle, underCaution, preGreen, true, values.orderSource);

    return NO_CROSSINGS;
  }

  // The payload's class fields, in every race: the same projection of the
  // same order (`0` when the player's class cannot place them; omitted then).
  const classPos = live.class;

  // A change of detection space re-initialises silently (issue #1758): a
  // pending change or a called position from one space must never be compared
  // against the other. The seed below then runs on this tick, from the live
  // position.
  if (slice.initialized && slice.classSpace !== classSpace) {
    resetOvertakeState(slice);
    followBaselines(slice, pitCycle);
  }

  if (underCaution || preGreen) {
    // Suppress + silently roll every baseline while the field is shuffling and
    // not racing — under caution (the caution recovery wave) OR pre-green (the
    // grid / warmup / parade-lap formation, issue #647). Leaving `initialized`
    // untouched here means the first racing tick after green seeds cleanly
    // and emits nothing.
    //
    // A pre-green tick whose order is the qualifying grid arms the race-start
    // seed (issue #1758): this branch runs only in a race, off pit road, with
    // the player ranked, so only a start the player takes from the grid arms
    // it. A caution tick after the green disarms it: the field reshuffles
    // under the caution (cars pit, are towed), so by the green the grid slot
    // is no longer where the player starts racing from, and the seed is live.
    // A normal start consumes the latch on its first Racing tick, which
    // carries no caution or yellow bit in any recorded start (the rolling and
    // standing start fixtures in `__fixtures__/`).
    //
    // Every pre-green tick decides afresh: a later pre-green tick whose order
    // is no longer the grid (`QualifyResultsInfo` stopped resolving) disarms
    // it, since the start-grid record it would read was taken on a grid tick
    // that is no longer the last one before the green; a grid tick after it
    // re-arms.
    slice.gridSeedArmed = preGreen && values.orderSource === "grid";

    slice.lastPosition = overallPos;
    slice.lastClassPosition = classPos;
    // Roll the called-position baseline silently too, so a position the field
    // shuffles into during the caution / pre-green doesn't surface as a phantom
    // gain/loss when green flies (issue #597 / #647).
    slice.lastCalledPosition = currentPos;
    slice.pendingGainPos = -1;
    slice.pendingLossPos = -1;
    slice.pendingGainFromRetirement = false;
    slice.previousOrder = positions;
    // Nothing is compared across a caution or the green (issue #1990, decision
    // 6): an open quiet window goes silently.
    followBaselines(slice, pitCycle);

    return NO_CROSSINGS;
  }

  if (!slice.initialized) {
    // The race-start seed (issues #599, #1758): armed by a grid tick, it
    // anchors both baselines to the player's starting slot among the cars that
    // take the start, and the called position to the slot in the detection
    // space, so the first move off the grid is measured from it and an early
    // round-trip back to it is suppressed. Unarmed, or with no slot in the
    // detection space, it seeds from the live position.
    const slot = slice.gridSeedArmed ? startingSlot(values.startGrid, carClasses, playerCarIdx) : null;
    const slotPos = slot === null ? 0 : classSpace ? slot.class : slot.overall;

    if (slot !== null && slotPos > 0 && values.startGrid !== null) {
      slice.lastPosition = slot.overall;
      slice.lastClassPosition = slot.class;
      slice.lastCalledPosition = slotPos;
      // The order the baselines were taken from: the start grid's starters,
      // not this tick's order. A starter that stopped racing ahead of the
      // player before this first ranked tick, and is already behind them on
      // it, is then still "ahead last tick" for the retirement classifier, so
      // the opening gain past it is a retirement, not "Nice pass".
      slice.previousOrder = starterOrder(values.startGrid);
    } else {
      slice.lastPosition = overallPos;
      slice.lastClassPosition = classPos;
      slice.lastCalledPosition = currentPos;
      slice.previousOrder = positions;
    }

    slice.gridSeedArmed = false;
    slice.classSpace = classSpace;
    slice.initialized = true;
    followBaselines(slice, pitCycle);

    return NO_CROSSINGS;
  }

  // The player is on an approach whose entry is not confirmed (#1728): the diff
  // goes on collecting, and judges and publishes nothing. Confirmed, the stop
  // window opens and drops what is pending, so a place lost while slowing into
  // the pits is the stop's; after a clip it is judged a moment later.
  const judging = !values.approachUnconfirmed;
  const facts: CrossingFacts = { ...values, now };

  const fromRetirement = (): boolean =>
    isRetirementGain(
      slice.previousOrder,
      positions,
      playerCarIdx,
      values.positionFrozen,
      values.positionJustReleased,
      carClasses,
      classSpace,
      values.paceCars,
    );

  // Retirement classification (issues #603, #1758): latch the flag while a
  // gain pending is open if some car of the player's class ranked ahead of the
  // player last tick is now behind them and FROZEN (blinked NotInWorld /
  // teleported / disconnected / finished into the garage) or just released
  // from the freeze this tick (a tow-released rival, #697). Re-evaluated each
  // held tick so a real pass that's then deepened by crossing a retired car's
  // anchor is also flagged.
  if (slice.pendingGainPos > 0 && fromRetirement()) slice.pendingGainFromRetirement = true;

  // Crossings (issue #943): every car that crossed the player since the last
  // tick the diff completed, its cause kept by car against the settled
  // reference. The first one in the pits opens the quiet window (issue #1990),
  // and folds a pending change into it: nothing said it, and the reference is
  // the standing from before it.
  const screen: CrossingScreen = { paceCars: values.paceCars, carClasses, isMultiClass: classSpace };
  const crossings = detectCrossings(slice.previousOrder, positions, playerCarIdx, screen, facts, runUnit);
  // A car crossed on its way into the pits whose entry is confirmed only now
  // (#1728). Read before the writes below, so a throw leaves it to be read again.
  const settledEntries = settleAwaitedPitEntries(pitCycle.awaiting, facts, runUnit);
  let pitCrossing = crossings.some((crossing) => crossing.cause === "pit");

  for (const { carIdx, entered } of settledEntries) {
    // Its crossing becomes a pit one, and counts as one made on this tick.
    if (entered && recordPitEntry(pitCycle, carIdx)) pitCrossing = true;

    pitCycle.awaiting.delete(carIdx);
    pitCycle.window?.heldAwaiting.delete(carIdx);
  }

  recordCauses(pitCycle.settled, crossings);

  if (pitCycle.pending !== null) recordCauses(pitCycle.pending, crossings);

  for (const { carIdx, awaitingPitEntrySince } of crossings) {
    if (awaitingPitEntrySince !== undefined) pitCycle.awaiting.set(carIdx, awaitingPitEntrySince);
  }

  // A teleport (rule 6) beside the pits: nothing measured across it means
  // anything, so the window goes silently and the reference starts again here.
  const beforeTick = classSpace ? slice.lastClassPosition : slice.lastPosition;
  const jumped = beforeTick > 0 && Math.abs(currentPos - beforeTick) > OVERTAKE_MAX_JUMP;

  if (jumped && (pitCrossing || pitCycle.window !== null)) {
    clearPendingGain(slice);
    clearPendingLoss(slice);
    slice.lastCalledPosition = currentPos;
    pitCycle.window = null;
    completeTick(slice, pitCycle, overallPos, classPos, positions, false);

    return NO_CROSSINGS;
  }

  // Before the next read that can throw: an entry confirmed on this tick is no
  // longer awaited, so a tick that runs again would not see its crossing.
  if (pitCrossing && pitCycle.window !== null) {
    pitCycle.window.lastPitCrossingAt = now;
  } else if (pitCrossing) {
    clearPendingGain(slice);
    clearPendingLoss(slice);
    pitCycle.pending = null;
    pitCycle.window = openWindow(now, pitCycle.settled);
  }

  if (pitCycle.window !== null) {
    const closed = stepQuietWindow(slice, pitCycle, pitCycle.window, {
      telemetry,
      playerCarIdx,
      isMultiClass,
      trackLengthMeters,
      now,
      emit,
      positions,
      overallPos,
      classPos,
      crossings,
      judging,
      awaitingPitEntry: isAwaitingPitEntry(pitCycle, now),
      screen,
      positionFrozen: values.positionFrozen,
      readPitLaneLandmarks: values.readPitLaneLandmarks,
      runUnit,
    });

    completeTick(slice, pitCycle, overallPos, classPos, positions, isAwaitingPitEntry(pitCycle, now));

    return closed;
  }

  // The cars behind a change confirmed on this tick (#942's input): the ones
  // that are on the other side of the player than before the change opened.
  const carsBehindTheChange = (direction: Crossing["direction"]): readonly Crossing[] =>
    changedSides(pitCycle.pending ?? pitCycle.settled, positions, direction, playerCarIdx, screen, runUnit);

  // Whether a change that has held may be judged on this tick (#1728).
  const mayJudge = judging && !isAwaitingPitEntry(pitCycle, now);

  let consumed: readonly Crossing[] = NO_CROSSINGS;
  let gainConfirmed = false;
  let lossConfirmed = false;

  // ── Confirm pending GAIN ──────────────────────────────────────────────
  if (slice.pendingGainPos > 0) {
    if (currentPos <= slice.pendingGainPos) {
      if (mayJudge && now - slice.pendingGainTime >= OVERTAKE_HOLD_MS) {
        const carBehindIdx = classSpace
          ? resolveClassNeighbors(positions, carClasses, playerCarIdx, values.paceCars).behindIdx
          : findCarIdxAtPosition(positions, currentPos + 1);
        const gapBehindMeters = computeGapMeters(telemetry, playerCarIdx, carBehindIdx, trackLengthMeters);

        if (gapBehindMeters === undefined || gapBehindMeters >= OVERTAKE_MIN_GAP_M) {
          // Round-trip suppression (issue #597): when the confirmed position
          // equals the last position we actually announced, the net change
          // since the last callout is zero — e.g. P10 → P9 → P10 where the
          // intermediate P9 never sustained long enough to be announced. Clear
          // the pending without emitting so a round-trip back to the called
          // position speaks neither a gain nor a loss.
          consumed = carsBehindTheChange("gained");

          if (currentPos !== slice.lastCalledPosition) {
            const data: {
              carIdx: number;
              sustained: number;
              position: number;
              previousPosition: number;
              gapBehindMeters?: number;
              isLeader: boolean;
              classPosition?: number;
              previousClassPosition?: number;
              isMultiClass?: boolean;
              fromRetirement?: boolean;
            } = {
              carIdx: playerCarIdx,
              sustained: now - slice.pendingGainTime,
              position: overallPos,
              previousPosition: slice.pendingGainPrevPos,
              isLeader: overallPos === 1,
            };

            if (gapBehindMeters !== undefined) data.gapBehindMeters = gapBehindMeters;

            if (classPos > 0) data.classPosition = classPos;

            if (slice.pendingGainPrevClassPos > 0) data.previousClassPosition = slice.pendingGainPrevClassPos;

            if (isMultiClass !== null) data.isMultiClass = isMultiClass;

            // The gain came (at least in part) from a car of the player's
            // class ahead leaving the race — readout only, no "Nice pass"
            // (issue #603).
            if (slice.pendingGainFromRetirement) data.fromRetirement = true;

            emit({ event: "overtake.completed", data });

            slice.lastCalledPosition = currentPos;
            slice.lastConfirmedCarIdx = carBehindIdx;
          }

          gainConfirmed = true;
          clearPendingGain(slice);
        }
        // Gap still too small — hold the pending state, re-check next tick.
      }

      // Re-check pendingGainPos > 0 in case the emit above just reset it
      // — `currentPos < -1` is naturally false for any valid position, so this
      // guard is belt-and-braces parallel to the loss side where the inverse
      // comparison would re-establish a phantom pending.
      if (slice.pendingGainPos > 0 && currentPos < slice.pendingGainPos) {
        // Player gained further (e.g. 5 → 4 → 3 within the same hold window).
        // Update the pending pos AND the "previous" baseline stays where it
        // was, so the emit's `previousPosition` still reflects pre-pass.
        slice.pendingGainPos = currentPos;
      }
    } else {
      // Player gave the spot back — drop the pending gain.
      clearPendingGain(slice);
    }
  }

  // ── Confirm pending LOSS ──────────────────────────────────────────────
  if (slice.pendingLossPos > 0) {
    if (currentPos >= slice.pendingLossPos) {
      if (mayJudge && now - slice.pendingLossTime >= OVERTAKE_HOLD_MS) {
        const carAheadIdx = classSpace
          ? resolveClassNeighbors(positions, carClasses, playerCarIdx, values.paceCars).aheadIdx
          : findCarIdxAtPosition(positions, currentPos - 1);
        const gapAheadMeters = computeGapMeters(telemetry, playerCarIdx, carAheadIdx, trackLengthMeters);

        if (gapAheadMeters === undefined || gapAheadMeters >= OVERTAKE_MIN_GAP_M) {
          // Round-trip suppression (issue #597) — mirror of the gain side: a
          // loss back to the last announced position is a no-op since the last
          // callout, so suppress it.
          consumed = carsBehindTheChange("lost");

          if (currentPos !== slice.lastCalledPosition) {
            const data: {
              carIdx: number;
              sustained: number;
              position: number;
              previousPosition: number;
              gapAheadMeters?: number;
              classPosition?: number;
              previousClassPosition?: number;
              isMultiClass?: boolean;
            } = {
              carIdx: playerCarIdx,
              sustained: now - slice.pendingLossTime,
              position: overallPos,
              previousPosition: slice.pendingLossPrevPos,
            };

            if (gapAheadMeters !== undefined) data.gapAheadMeters = gapAheadMeters;

            if (classPos > 0) data.classPosition = classPos;

            if (slice.pendingLossPrevClassPos > 0) data.previousClassPosition = slice.pendingLossPrevClassPos;

            if (isMultiClass !== null) data.isMultiClass = isMultiClass;

            emit({ event: "overtake.lost", data });

            slice.lastCalledPosition = currentPos;
          }

          lossConfirmed = true;
          clearPendingLoss(slice);
        }
        // Gap still too small — hold the pending state, re-check next tick.
      }

      // Re-check pendingLossPos > 0: the emit above resets it to -1, and
      // `currentPos > -1` would otherwise re-establish a phantom pending on
      // the same tick (every valid position is > -1). Without the guard,
      // pendingLossPos rebounds to currentPos and the next tick re-emits.
      if (slice.pendingLossPos > 0 && currentPos > slice.pendingLossPos) {
        // Player lost further ground within the same hold window.
        slice.pendingLossPos = currentPos;
      }
    } else {
      // Player won the spot back — drop the pending loss.
      clearPendingLoss(slice);
    }
  }

  // ── Detect NEW gain ───────────────────────────────────────────────────
  // Compare the detection position against its baseline, but record the
  // overall + class "previous" values so the payload stays accurate in both
  // spaces.
  const lastEffective = classSpace ? slice.lastClassPosition : slice.lastPosition;

  // Not on a tick a gain confirmed (issue #943): the confirmation carried
  // this tick's places, and a second pending would be for the same ones. The
  // loss side mirrors it.
  if (lastEffective > 0 && currentPos < lastEffective && slice.pendingGainPos < 0 && !gainConfirmed) {
    const jump = lastEffective - currentPos;

    if (jump <= OVERTAKE_MAX_JUMP) {
      slice.pendingGainPos = currentPos;
      slice.pendingGainTime = now;
      slice.pendingGainPrevPos = slice.lastPosition;
      slice.pendingGainPrevClassPos = slice.lastClassPosition;
      // Classify at open (issue #603): did the player just cross a car of
      // their class held at its anchor, or one released from a tow this tick
      // (#697)? Latched true on later held ticks too.
      slice.pendingGainFromRetirement = fromRetirement();
      pitCycle.pending = pendingReference(slice, crossings);
    }
  }

  // ── Detect NEW loss ───────────────────────────────────────────────────
  if (lastEffective > 0 && currentPos > lastEffective && slice.pendingLossPos < 0 && !lossConfirmed) {
    const jump = currentPos - lastEffective;

    if (jump <= OVERTAKE_MAX_JUMP) {
      slice.pendingLossPos = currentPos;
      slice.pendingLossTime = now;
      slice.pendingLossPrevPos = slice.lastPosition;
      slice.pendingLossPrevClassPos = slice.lastClassPosition;
      pitCycle.pending = pendingReference(slice, crossings);
    }
  }

  // Across a teleport the reference starts again, an awaited car or not.
  completeTick(slice, pitCycle, overallPos, classPos, positions, !jumped && isAwaitingPitEntry(pitCycle, now));

  return consumed;
}

/**
 * Write the baselines, last on every tick the diff completes (#1559): this
 * tick's positions, and the order the next tick's crossings and retirement
 * classifier compare with (issue #603). The settled reference follows them
 * unless a change is pending, the quiet window is open (issue #1990), or a car
 * that crossed the player still awaits its pit entry (#1728): two cars that
 * swap sides on one tick leave the position level, so no change is pending,
 * yet the window that opens when the entry is confirmed is measured from
 * before them.
 */
function completeTick(
  slice: OvertakesState,
  pitCycle: PitCycleState,
  overallPos: number,
  classPos: number,
  positions: readonly number[],
  awaitingPitEntry: boolean,
): void {
  slice.lastPosition = overallPos;
  slice.lastClassPosition = classPos;
  slice.previousOrder = positions;

  if (pitCycle.window === null && slice.pendingGainPos < 0 && slice.pendingLossPos < 0 && !awaitingPitEntry) {
    followBaselines(slice, pitCycle);
  }
}

/**
 * Drop an open quiet window, silently, and settle the reference on the
 * diff's baselines (issue #1990, decisions 5 and 6): every path that resets or
 * silently rolls the baselines ends here.
 */
function followBaselines(slice: OvertakesState, pitCycle: PitCycleState): void {
  pitCycle.window = null;
  pitCycle.pending = null;
  pitCycle.awaiting.clear();
  pitCycle.settled = baselineReference(slice);
}

/** The diff's baselines as a reference, no crossing since. */
function baselineReference(slice: OvertakesState): PlaceReference {
  return {
    ...createPlaceReference(),
    position: slice.lastPosition,
    classPosition: slice.lastClassPosition,
    order: slice.previousOrder,
  };
}

/** What a change opening on this tick is measured from: the baselines, before this tick writes them, and its crossings. */
function pendingReference(slice: OvertakesState, crossings: readonly Crossing[]): PlaceReference {
  const reference = baselineReference(slice);

  recordCauses(reference, crossings);

  return reference;
}

/** A quiet window opened at `now` from a reference, nothing having held inside it yet. */
function openWindow(now: number, held: PlaceReference): PitQuietWindow {
  return {
    openedAt: now,
    lastPitCrossingAt: now,
    changedAt: now,
    held,
    heldCauses: new Map(),
    heldAwaiting: new Set(),
    heldSince: now,
    heldUntil: null,
  };
}

/**
 * Keep why each car crossed the player against a reference: `pit` for good
 * once a crossing was one, otherwise the latest cause. The same crossing
 * recorded twice (a tick that runs again after a throw, #1559) changes nothing.
 */
function recordCauses(reference: PlaceReference, crossings: readonly Crossing[]): void {
  for (const { carIdx, cause } of crossings) {
    if (reference.causes.get(carIdx) !== "pit") reference.causes.set(carIdx, cause);
  }
}

/**
 * Whether a car that crossed the player is on an approach whose pit entry is
 * not confirmed yet (#1728), for {@link OVERTAKE_PIT_ENTRY_WAIT_MS} from its
 * crossing at the most: whether it was a pitted car is not known until then,
 * so nothing it may be part of is judged.
 */
function isAwaitingPitEntry(pitCycle: PitCycleState, now: number): boolean {
  return [...pitCycle.awaiting.values()].some((madeAt) => now - madeAt < OVERTAKE_PIT_ENTRY_WAIT_MS);
}

/**
 * Make the kept crossing of a car whose pit entry is confirmed only now a pit
 * one (#1728), in every reference that has it.
 *
 * @returns Whether the car had crossed the player since the settled reference: whether this is a pit crossing at all
 */
function recordPitEntry(pitCycle: PitCycleState, carIdx: number): boolean {
  const { settled, pending, window } = pitCycle;

  if (!settled.causes.has(carIdx)) return false;

  settled.causes.set(carIdx, "pit");

  if (pending?.causes.has(carIdx)) pending.causes.set(carIdx, "pit");

  // Inside the window: the change after the held standing, that standing
  // itself, or both, when the car crossed on either side of it.
  if (window?.held.causes.has(carIdx)) window.held.causes.set(carIdx, "pit");

  if (window?.heldAwaiting.has(carIdx)) window.heldCauses.set(carIdx, "pit");

  return true;
}

/** The cars on the other side of the player in `order` than in the reference's, in one direction, with the cause kept for each. */
function changedSides(
  reference: PlaceReference,
  order: readonly number[],
  direction: Crossing["direction"],
  playerCarIdx: number,
  screen: CrossingScreen,
  runUnit: UnitRunner,
): readonly Crossing[] {
  // A car with no cause kept is one whose crossing could not be read on its
  // tick: racing, so a gap in the record falls back to an ordinary change.
  const readCar = (carIdx: number): Pick<Crossing, "cause"> => ({ cause: reference.causes.get(carIdx) ?? "racing" });

  return carsThatChangedSides(reference.order, order, playerCarIdx, screen, readCar, runUnit).filter(
    (car) => car.direction === direction,
  );
}

/** What {@link stepQuietWindow} reads of the tick. */
type QuietWindowTick = {
  telemetry: TelemetryData;
  playerCarIdx: number;
  isMultiClass: boolean | null;
  trackLengthMeters: number | null;
  now: number;
  emit: EmitFn<(typeof OVERTAKES_EVENTS)[number]>;
  positions: readonly number[];
  overallPos: number;
  classPos: number;
  crossings: readonly Crossing[];
  /** Whether the player is on no approach of their own with the entry unconfirmed (#1728): nothing closes otherwise. */
  judging: boolean;
  /** Whether a car that crossed the player still awaits its pit entry (#1728): only the cap closes over one. */
  awaitingPitEntry: boolean;
  screen: CrossingScreen;
  /** Cars held at their last place on track (`OvertakeTickValues.positionFrozen`). */
  positionFrozen: ReadonlySet<number>;
  readPitLaneLandmarks: () => PitCycleLandmarks | null;
  runUnit: UnitRunner;
};

/**
 * One tick of the open quiet window (issue #1990): keep the last standing that
 * held, and close the window once the player is past the pits, with one
 * comparison and at most one event.
 *
 * It never closes while the player is on an approach of their own with no entry
 * confirmed (#1728): the stop drops it, or it closes after a clip. It closes
 * {@link PIT_CYCLE_MAX_OPEN_MS} after it opened whatever else holds, and before
 * that on the first tick on which all of these do:
 *
 * - the player's position has not changed for {@link OVERTAKE_HOLD_MS};
 * - no car that crossed the player still awaits its pit entry (#1728);
 * - the player is past the pits ({@link isPastThePits});
 * - when an `overtake.*` is due, the car now next to the player on the side of
 *   the change is not one of the cars it is about, or is at least
 *   {@link OVERTAKE_MIN_GAP_M} away: that place is still contested otherwise. A
 *   car that only follows closely holds nothing back, and neither the
 *   pitted-cars line nor a silent close waits for a gap, so the reference
 *   follows on time (#1942).
 *
 * What is compared is `pitCycle.settled`, the standing before the window, with
 * the last standing that held inside it: this tick's, except at the cap. A
 * change younger than the hold at the cap is not in the line. It is judged
 * afterwards from the standing the line gave: as an ordinary pending change,
 * or, when one of its crossings was in the pits, in a window of its own.
 *
 * Everything that can throw runs before the publish, and the publish before
 * the first write that closes the window, so a closing tick that throws runs
 * again whole (#1559).
 *
 * @returns The cars on the side of the net change, on the closing tick; empty on any other
 */
function stepQuietWindow(
  slice: OvertakesState,
  pitCycle: PitCycleState,
  window: PitQuietWindow,
  tick: QuietWindowTick,
): readonly Crossing[] {
  const { now, positions, playerCarIdx, screen, runUnit } = tick;
  const classSpace = screen.isMultiClass;
  const inSpace = (reference: PlaceReference): number => (classSpace ? reference.classPosition : reference.position);
  const currentPos = classSpace ? tick.classPos : tick.overallPos;

  if (currentPos !== (classSpace ? slice.lastClassPosition : slice.lastPosition)) window.changedAt = now;

  // Whether the standing held is this tick's.
  const isLive = now - window.changedAt >= OVERTAKE_HOLD_MS;

  if (isLive) {
    window.held = {
      ...createPlaceReference(),
      position: tick.overallPos,
      classPosition: tick.classPos,
      order: positions,
    };
    window.heldCauses = new Map(pitCycle.settled.causes);
    window.heldAwaiting = new Set(pitCycle.awaiting.keys());
    window.heldSince = window.changedAt;
    window.heldUntil = null;
  } else {
    window.heldUntil ??= now;
    recordCauses(window.held, tick.crossings);
  }

  const { held } = window;
  const capped = now - window.openedAt >= PIT_CYCLE_MAX_OPEN_MS;

  if (!tick.judging) return NO_CROSSINGS;

  if (!capped && (!isLive || tick.awaitingPitEntry || !isPastThePits(window, tick))) return NO_CROSSINGS;

  // The causes as of the held standing: at the cap a younger crossing is not
  // part of what is compared.
  const before: PlaceReference = { ...pitCycle.settled, causes: new Map(window.heldCauses) };
  const net = inSpace(before) - inSpace(held);
  const cars =
    net === 0
      ? NO_CROSSINGS
      : changedSides(before, held.order, net > 0 ? "gained" : "lost", playerCarIdx, screen, runUnit);

  // A car that joined the order ahead of the player, or left it from there: not
  // a crossing, and an ordinary change, as it is outside the window.
  const joinedOrLeft =
    net === 0
      ? []
      : net > 0
        ? carsAheadUnrankedIn(held.order, before.order, playerCarIdx, screen)
        : carsAheadUnrankedIn(before.order, held.order, playerCarIdx, screen);

  // The neighbour on the side of the change, on the live order: not read when
  // the cap compares a standing the player has already left.
  const neighbourIdx =
    net === 0 || !isLive ? -1 : findNeighbour(net > 0 ? "behind" : "ahead", tick, currentPos, classSpace);
  const gapMeters = computeGapMeters(tick.telemetry, playerCarIdx, neighbourIdx, tick.trackLengthMeters);

  const pitted = cars.some((car) => car.cause === "pit");
  const racing = joinedOrLeft.length > 0 || cars.some((car) => car.cause === "racing");
  const due: (typeof OVERTAKES_EVENTS)[number] | null =
    net > 0
      ? pitted && !racing
        ? "position.pittedCarsPassed"
        : "overtake.completed"
      : net < 0 && !(pitted && joinedOrLeft.length === 0 && cars.every((car) => car.cause === "pit"))
        ? "overtake.lost"
        : null;
  const contested =
    (due === "overtake.completed" || due === "overtake.lost") &&
    gapMeters !== undefined &&
    gapMeters < OVERTAKE_MIN_GAP_M &&
    (joinedOrLeft.includes(neighbourIdx) || cars.some((car) => car.carIdx === neighbourIdx));

  if (!capped && contested) return NO_CROSSINGS;

  // A car that stopped racing among those passed: the readout only, no "Nice
  // pass" (issue #603). One whose driver left it in its box crossed as a
  // pitted car, and is held.
  const fromRetirement = cars.some(
    (car) => car.cause === "retirement" || (car.cause === "pit" && tick.positionFrozen.has(car.carIdx)),
  );

  // The change since the held standing, at the cap: its cars, read here so
  // nothing after the publish can throw.
  const younger = isLive ? 0 : inSpace(held) - currentPos;
  const youngerFromRetirement =
    younger > 0 &&
    changedSides(held, positions, "gained", playerCarIdx, screen, runUnit).some((car) => car.cause === "retirement");

  const standing = {
    position: held.position,
    previousPosition: before.position,
    ...(held.classPosition > 0 ? { classPosition: held.classPosition } : {}),
    ...(before.classPosition > 0 ? { previousClassPosition: before.classPosition } : {}),
    ...(tick.isMultiClass !== null ? { isMultiClass: tick.isMultiClass } : {}),
  };
  // How long the compared position had held, at the least: until now, or at
  // the cap until the player left it.
  const sustained = (window.heldUntil ?? now) - window.heldSince;

  if (due === "position.pittedCarsPassed") {
    tick.emit({ event: "position.pittedCarsPassed", data: { places: net, ...standing } });
  } else if (due === "overtake.completed") {
    tick.emit({
      event: "overtake.completed",
      data: {
        carIdx: playerCarIdx,
        sustained,
        ...standing,
        isLeader: held.position === 1,
        ...(gapMeters !== undefined ? { gapBehindMeters: gapMeters } : {}),
        ...(fromRetirement ? { fromRetirement: true } : {}),
      },
    });
    slice.lastConfirmedCarIdx = neighbourIdx;
  } else if (due === "overtake.lost") {
    tick.emit({
      event: "overtake.lost",
      data: {
        carIdx: playerCarIdx,
        sustained,
        ...standing,
        ...(gapMeters !== undefined ? { gapAheadMeters: gapMeters } : {}),
      },
    });
  }

  // Closed: every later change is measured from here, said or not (#1942).
  slice.lastCalledPosition = inSpace(held);
  pitCycle.settled = held;
  pitCycle.window = null;

  // A car still awaited whose crossing was in what was just compared is judged.
  for (const carIdx of [...pitCycle.awaiting.keys()]) {
    if (!held.causes.has(carIdx)) pitCycle.awaiting.delete(carIdx);
  }

  if (younger !== 0) {
    if ([...held.causes.values()].includes("pit")) {
      pitCycle.window = {
        ...openWindow(now, held),
        lastPitCrossingAt: window.lastPitCrossingAt,
        changedAt: window.changedAt,
      };
    } else if (younger > 0) {
      pitCycle.pending = held;
      slice.pendingGainPos = currentPos;
      slice.pendingGainTime = window.changedAt;
      slice.pendingGainPrevPos = held.position;
      slice.pendingGainPrevClassPos = held.classPosition;
      slice.pendingGainFromRetirement = youngerFromRetirement;
    } else {
      pitCycle.pending = held;
      slice.pendingLossPos = currentPos;
      slice.pendingLossTime = window.changedAt;
      slice.pendingLossPrevPos = held.position;
      slice.pendingLossPrevClassPos = held.classPosition;
    }
  }

  return cars;
}

/**
 * Whether the player is past the pits, for the quiet window (issue #943,
 * decision 3):
 *
 * - with both landmarks learned under the track's current geometry, the
 *   player's `CarIdxLapDistPct`, read through `readLapFraction` (#1742: a
 *   fraction a hair below zero is the line, -1 is no reading), lies outside
 *   the forward span from `approachStart` to `blendEnd`: every pitted car the
 *   player can pass sits inside it. A landmark kept from before a track
 *   rebuild (`source: "previous"`) does not count;
 * - without that pair, {@link PIT_CYCLE_QUIET_MS} have passed since the last
 *   pit crossing.
 *
 * The landmark read runs as a unit (`runUnit`): one that throws is the quiet
 * rule for that tick.
 */
function isPastThePits(window: PitQuietWindow, tick: QuietWindowTick): boolean {
  const read: { landmarks: PitCycleLandmarks | null } = { landmarks: null };

  tick.runUnit<never>(noEmit, () => {
    read.landmarks = tick.readPitLaneLandmarks();
  });

  const span = usablePitLaneSpan(read.landmarks);

  if (span === null) return tick.now - window.lastPitCrossingAt >= PIT_CYCLE_QUIET_MS;

  const lapFractions = tick.telemetry.CarIdxLapDistPct as readonly unknown[] | undefined;
  const playerPct = readLapFraction(lapFractions?.[tick.playerCarIdx]);

  return playerPct !== null && !inForwardSpan(playerPct, span);
}

/** The car one place behind or ahead of the player in the detection space, `-1` for none: the gap gate's neighbour. */
function findNeighbour(
  side: "behind" | "ahead",
  tick: Pick<QuietWindowTick, "telemetry" | "positions" | "playerCarIdx" | "screen">,
  currentPos: number,
  classSpace: boolean,
): number {
  const { positions, playerCarIdx, screen } = tick;

  if (!classSpace) return findCarIdxAtPosition(positions, currentPos + (side === "behind" ? 1 : -1));

  const neighbours = resolveClassNeighbors(
    positions,
    tick.telemetry.CarIdxClass as number[] | undefined,
    playerCarIdx,
    screen.paceCars,
  );

  return side === "behind" ? neighbours.behindIdx : neighbours.aheadIdx;
}

/** Close the pending gain. */
function clearPendingGain(slice: OvertakesState): void {
  slice.pendingGainPos = -1;
  slice.pendingGainPrevPos = 0;
  slice.pendingGainPrevClassPos = 0;
  slice.pendingGainFromRetirement = false;
}

/** Close the pending loss. */
function clearPendingLoss(slice: OvertakesState): void {
  slice.pendingLossPos = -1;
  slice.pendingLossPrevPos = 0;
  slice.pendingLossPrevClassPos = 0;
}

/** The forward span from `approachStart` to `blendEnd`, as lap fractions; `null` unless both are learned under the current geometry. */
function usablePitLaneSpan(landmarks: PitCycleLandmarks | null): { start: number; end: number } | null {
  const approachStart = landmarks?.approachStart ?? null;
  const blendEnd = landmarks?.blendEnd ?? null;

  if (approachStart === null || blendEnd === null) return null;

  if (approachStart.source === "previous" || blendEnd.source === "previous") return null;

  if (!Number.isFinite(approachStart.pct) || !Number.isFinite(blendEnd.pct)) return null;

  return { start: approachStart.pct, end: blendEnd.pct };
}

/** Whether `pct` lies on the forward stretch from `span.start` to `span.end`, the ends included, across start/finish. */
function inForwardSpan(pct: number, span: { start: number; end: number }): boolean {
  return forwardFraction(span.start, pct) <= forwardFraction(span.start, span.end);
}

/** The lap fraction driven forward from `from` to `to`, in [0, 1): the learner's own wrap (`traffic-pit-exit.ts` reads it the same way). */
function forwardFraction(from: number, to: number): number {
  return normalizePitLanePct(to - from);
}

/**
 * Whether a position gain was caused by a frozen car ahead being passed
 * (retirement / blink / tow / disconnect / finished into the garage) rather
 * than a genuine on-track pass (issues #603, #1758). True when at least one
 * car of the player's class that was ranked ahead of the player in the
 * previous tick's order is now behind the player in `currentPositions` (or
 * unranked), AND is held at its last place on track (`positionFrozen`) or was
 * released from that hold on THIS tick (`positionJustReleased`, issue #697: a
 * towed rival that resumes motion falls back the instant it's released,
 * handing the player a place that isn't a real pass).
 *
 * The crossing test applies to both, by #698's rule (CodeRabbit #698 put it on
 * the released branch; #1758 decision 8 on the held one). A held or released
 * car still AHEAD of the player did not give them this place, so a genuine
 * pass of a DIFFERENT, live car the same tick is not mis-suppressed — before
 * #1758 any held car ranked ahead counted, and a real pass lost its "Nice pass"
 * while a retired car sat ahead. A gain opens on the tick the player's rank
 * crosses the held car's anchor, so the gain is caught when it opens, and the
 * caller's per-held-tick latch catches a retirement that deepens a pass inside
 * the hold. Using the previous frozen ordering — not the raw active one — is
 * what lets the classifier fire on the tick the player CROSSES a frozen car's
 * anchor (which is when the rank actually changes), not just on the tick the
 * car vanished.
 *
 * In a multi-class race the class screen (`classScreenMiss`, #950) applies to
 * every car ahead: a car whose readable class differs from the player's never
 * counts, and neither does one with an unreadable class. Within one class the
 * overall order and the class order agree, so comparing overall ranks of
 * same-class cars compares class positions. A single-class race has one class
 * and takes no screen (#1758 decision 8, amended): a departed car whose
 * `CarIdxClass` reads anything but the player's class (the sim reads −1 for a
 * car with no class, as for the pace car) must still count, or crossing its
 * held place would be "Nice pass". The pace car never counts, in any race,
 * excluded by its index rather than left to its class id: the canonical order
 * carries no pace-car filter, and a class-id convention is not a guarantee
 * (#933), while it leaving the world is never a retirement.
 */
function isRetirementGain(
  prevOrder: readonly number[],
  currentPositions: readonly number[],
  playerCarIdx: number,
  positionFrozen: ReadonlySet<number>,
  justReleased: ReadonlySet<number>,
  carClasses: readonly number[] | undefined,
  isMultiClass: boolean,
  paceCars: ReadonlySet<number>,
): boolean {
  const prevPlayerRank = prevOrder[playerCarIdx];
  const currentPlayerRank = currentPositions[playerCarIdx];

  if (
    typeof prevPlayerRank !== "number" ||
    prevPlayerRank <= 0 ||
    typeof currentPlayerRank !== "number" ||
    currentPlayerRank <= 0
  ) {
    return false;
  }

  for (let i = 0; i < prevOrder.length; i++) {
    if (i === playerCarIdx || paceCars.has(i)) continue;

    const prevRank = prevOrder[i];

    if (typeof prevRank !== "number" || prevRank <= 0 || prevRank >= prevPlayerRank) continue;

    if (isMultiClass && classScreenMiss(carClasses, playerCarIdx, i, true) !== null) continue;

    if (!positionFrozen.has(i) && !justReleased.has(i)) continue;

    const currentRank = currentPositions[i];

    // Crossed (#698's rule, both branches since #1758): now behind the player,
    // or no longer ranked at all.
    if (typeof currentRank !== "number" || currentRank <= 0 || currentRank > currentPlayerRank) return true;
  }

  return false;
}

/**
 * A tick the diff cannot place the player on (issue #1758): the order does not
 * rank them, or in class space their class cannot be read. On a green-flag
 * tick it moves nothing and keeps a pending change (decision 2), so the
 * change can still confirm once the player is placed again. On the ticks the
 * gates silence it does what the caution branch would have done, as far as
 * the tick allows:
 *
 * - **A caution after the green** resets the slice and drops the quiet window
 *   (issue #1990): the pending changes and the race-start seed go, and the next tick that places the player on a
 *   green flag seeds live, silently. A baseline kept from before the caution
 *   would otherwise measure the field's shuffle under it as a pass or a loss.
 * - **Before the green** it drops the pending changes and the quiet window, and decides the
 *   race-start seed afresh as every pre-green tick does: a grid tick still
 *   arms it when the order ranks the player (`ranked`), since the seed reads
 *   the starting slot, not this tick's class; any other tick disarms it.
 */
function standDownUnplaced(
  slice: OvertakesState,
  pitCycle: PitCycleState,
  underCaution: boolean,
  preGreen: boolean,
  ranked: boolean,
  orderSource: CanonicalOrderSource,
): void {
  if (preGreen) {
    slice.pendingGainPos = -1;
    slice.pendingLossPos = -1;
    slice.pendingGainFromRetirement = false;

    slice.gridSeedArmed = ranked && orderSource === "grid";
    followBaselines(slice, pitCycle);
  } else if (underCaution) {
    resetOvertakeState(slice);
    followBaselines(slice, pitCycle);
  }
}

/**
 * Reset all overtake tracking, in place — used when the player leaves an
 * eligible state (race + on track + not in pit) and when the detection space
 * changes. One reset for every field, so the gain and loss trackers, the
 * grid-seed latch and the order baseline can never drift out of sync on a
 * state-exit transition.
 */
function resetOvertakeState(slice: OvertakesState): void {
  Object.assign(slice, createOvertakesState());
}

/**
 * Find the car index whose rank in the calculated race positions array
 * equals `targetRank`. Returns `-1` when no car holds that rank (e.g. the
 * field is smaller than `targetRank`, or the target slot is vacant
 * because the car DCed mid-tick).
 */
function findCarIdxAtPosition(positions: readonly number[], targetRank: number): number {
  for (let i = 0; i < positions.length; i++) {
    if (positions[i] === targetRank) return i;
  }

  return -1;
}

/**
 * Compute the on-track gap in meters between two cars, using
 * `CarIdxLapDistPct` (fractional progress on the current lap) and the
 * parsed track length. Returns `undefined` when any input is unavailable
 * — the caller treats that as "no gap data" and skips the physical-gap
 * gate rather than punishing missing data.
 *
 * The distance wraps around the lap (a player at 0.95 lap pct and a car
 * just behind them at 0.02 lap pct are ~7% of the lap apart, not 93%),
 * so the delta is folded into the shorter direction before scaling.
 */
function computeGapMeters(
  telemetry: TelemetryData,
  idxA: number,
  idxB: number,
  trackLengthMeters: number | null,
): number | undefined {
  if (idxA < 0 || idxB < 0 || trackLengthMeters === null || trackLengthMeters <= 0) return undefined;

  const distPct = telemetry.CarIdxLapDistPct as number[] | undefined;

  if (!Array.isArray(distPct)) return undefined;

  const pctA = distPct[idxA];
  const pctB = distPct[idxB];

  if (typeof pctA !== "number" || typeof pctB !== "number" || pctA < 0 || pctB < 0) return undefined;

  let delta = Math.abs(pctA - pctB);

  if (delta > 0.5) delta = 1 - delta;

  return delta * trackLengthMeters;
}
