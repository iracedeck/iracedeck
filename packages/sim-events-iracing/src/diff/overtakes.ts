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
 * same order, `resolveClassNeighbors` (`gap-utils.ts`, the one the gap diff
 * uses, the pace car excluded): `behindIdx` for a gain, `aheadIdx` for a loss.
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
 * **Pit cycles (issue #943).** Every car that crosses the player in the order
 * gets a cause from `classifyCrossing` (`diff/crossing-cause.ts`): `pit`,
 * `retirement` or `racing`. A pending gain or loss collects the crossings in
 * its direction from the tick it opens (the `pitCycle` slice), and the
 * confirmation is decided from them:
 *
 *   - A gain with a `pit` crossing and no `racing` one is a **pit-cycle
 *     gain**: no `overtake.completed`. The first opens a **burst**, which
 *     nets the places of every pit-cycle gain and loss until the player is
 *     past the pit lane, and then publishes one `position.pittedCarsPassed`
 *     when the net is at least one place ({@link closeBurstWhenDue}). A
 *     pit-cycle gain back to the last announced position opens no burst
 *     (#597).
 *   - A gain with any `racing` crossing, or with none recorded, is published
 *     as before.
 *   - A loss whose every crossing is a `pit` one, or a car counted into the
 *     open burst less than {@link PIT_CYCLE_RECROSS_MS} before it crossed
 *     back, is a **pit-cycle loss**: no `overtake.lost`, and its places come
 *     off an open burst. The burst never waits for a re-cross: once it has
 *     closed, a counted car coming back past is an ordinary `overtake.lost`,
 *     however soon.
 *
 * While a burst is open, the round-trip rule (#597) measures an ordinary gain
 * or loss from the position the burst will announce, `lastCalledPosition`
 * less the burst's places counted since it was said ({@link roundTripBaseline}),
 * not from the last position said: with P8 said and a pit-cycle gain to P7 in
 * the burst, a racing car back past to P8 is published as `overtake.lost`
 * (and moves `lastCalledPosition` as usual), and the burst still publishes
 * its own places when it closes. That publish said the live position, so the
 * places before it are no longer owed; a burst netted to zero or below
 * announces nothing, so the rule is then unchanged, as it is with no burst
 * open.
 *
 * `lastCalledPosition` moves only on a publish, the burst's included. Pit
 * road, a caution, the time before the green and every reset drop the
 * collected crossings and the burst silently. The diff returns the crossings
 * a confirmation on this tick consumed, for #942. A pending change opens on a
 * tick only when none in its direction confirmed on it: the confirmation has
 * already carried that tick's places, and a second pending for them would
 * count them into the burst twice. Decision record:
 * `docs/superpowers/specs/2026-11-22-issue-943-pitted-car-gains.md`.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import {
  Flags,
  hasFlag,
  isPreGreen,
  readLapFraction,
  resolveClassNeighbors,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import { normalizePitLanePct, type PitLaneResolvedLandmark } from "@iracedeck/track-data";

import type { CanonicalOrderSource } from "../race-order.js";
import { createOvertakesState, type OvertakesState, type PitCycleState, type SettledPositions } from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import type { CarPitPlaceTick } from "./car-pit-place.js";
import {
  type ConsumedCrossing,
  type Crossing,
  type CrossingFacts,
  detectCrossings,
  settleAwaitedPitEntries,
} from "./crossing-cause.js";
import { classScreenMiss, playerLiveStanding, starterOrder, startingSlot } from "./standings.js";
import type { StartGridView } from "./start-grid.js";
import type { EmitFn } from "./types.js";

export const OVERTAKE_HOLD_MS = 3000;
/**
 * The longest a pending change waits, from the crossing, for a car in it to
 * settle an approach whose pit entry is not confirmed yet (#1728). An approach
 * confirms within about 100 m, some 4 to 6 s for a car slowing to pit speed;
 * a car that stops or disappears in the zone settles nothing, and the change
 * is then judged without it.
 */
export const OVERTAKE_PIT_ENTRY_WAIT_MS = 10_000;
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
 * How long after a car was counted into a pit-cycle gain its crossing back
 * past the player is still part of the pit cycle (issue #943): the car passed
 * in the exit lane at the pit speed limit, coming back past on fresh tires.
 * Only while the burst it was counted into is open: the burst closes when the
 * player is past the pits, and a re-pass after its line is said is a loss.
 */
export const PIT_CYCLE_RECROSS_MS = 15_000;
/**
 * Without learned pit-lane landmarks, how long after its last pit-cycle gain a
 * burst closes (issue #943). Ten seconds covers the far ends of a long pit
 * lane at racing speed.
 */
export const PIT_CYCLE_QUIET_MS = 10_000;
/** A burst closes this long after it opened, whatever else holds (issue #943), so none stays open indefinitely. */
export const PIT_CYCLE_MAX_OPEN_MS = 60_000;

/** The events {@link diffOvertakes} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const OVERTAKES_EVENTS = [
  "overtake.completed",
  "overtake.lost",
  "position.pittedCarsPassed",
] as const satisfies readonly SimEventName[];

/**
 * One learned pit-lane landmark as the burst reads it: where it is, and whether
 * it predates a track rebuild. The learner's own type, narrowed to what the
 * burst reads, so a change to its shape reaches this reader too.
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
const NO_CROSSINGS: readonly ConsumedCrossing[] = Object.freeze([]);
const NO_CARS: readonly number[] = Object.freeze([]);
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
  /** The pace car's index (`resolvePaceCarIdx`), left out of the class neighbours; `null` when unknown. */
  paceCarIdx: number | null;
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
   * on a tick a burst is open and could close, as the traffic pit-exit
   * detector reads its own.
   */
  readPitLaneLandmarks: () => PitCycleLandmarks | null;
};

/**
 * Detect a held position gain or loss and publish it.
 *
 * @param slice - The diff's own state, the `overtakes` slice
 * @param pitCycle - Its pit-cycle state (issue #943), the `pitCycle` slice: dropped wherever `slice` is reset or silently rolled
 * @param isMultiClass - Whether the race has more than one class: `true` detects in class space, `false` or `null` overall
 * @param trackLengthMeters - The track length (the `trackLength` slice's), `null` when unknown: the gap gate then lets the emission through
 * @param positions - The tick's canonical order (`race-positions.md`), frozen and shared: never written, kept as `previousOrder`
 * @param runUnit - Runs each car's crossing check, and a burst's landmark read, as a unit (#1559): the translator hands `steps.runUnit`, so one car's throw costs that car's crossing only, and a landmark read's throw is the quiet rule for that tick. Defaults to {@link runUnitsDirectly}, which catches nothing
 * @returns The crossings a confirmation on this tick was decided from, with direction and cause; empty on a tick with no confirmation. Valid for this tick only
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
): readonly ConsumedCrossing[] {
  const onPitRoad = telemetry.OnPitRoad ?? false;

  if (!isRaceSession || onPitRoad || values.heldForPitStop) {
    if (slice.initialized || slice.gridSeedArmed) resetOvertakeState(slice);

    // The collected crossings and an open burst go with the reset itself
    // (issue #943, decision 4), on every tick of this branch: whatever sends
    // a tick here drops them, with no test of its own.
    dropPitCycle(pitCycle);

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
    dropPitCycle(pitCycle);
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
    // Nothing is counted under a caution or before the green (issue #943,
    // decision 4): the crossings and an open burst go silently.
    dropPitCycle(pitCycle);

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
      values.paceCarIdx,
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
  // tick the diff completed, each with its cause. An open pending change
  // takes the ones in its direction before it is judged below, so a gain that
  // deepens on its confirmation tick is decided with that tick's crossings.
  pruneRecentMembers(pitCycle, now);

  const crossings = detectCrossings(
    slice.previousOrder,
    positions,
    playerCarIdx,
    { paceCarIdx: values.paceCarIdx, carClasses, isMultiClass: classSpace },
    facts,
    runUnit,
  );

  // The cars of the open pending gain before this tick's crossings net it:
  // if the gain is given back on this tick, they are the cars that returned it.
  const openGainCars = slice.pendingGainPos > 0 ? pitCycle.pendingGainCrossings.map((c) => c.carIdx) : NO_CARS;
  // The mirror: if the pending loss is given back on this tick, its cars.
  const openLossCars = slice.pendingLossPos > 0 ? pitCycle.pendingLossCrossings.map((c) => c.carIdx) : NO_CARS;

  if (slice.pendingGainPos > 0) collectGained(pitCycle, crossings);

  if (slice.pendingLossPos > 0) collectLost(pitCycle, crossings);

  // A car crossed on its way into the pits whose entry is confirmed only now
  // (#1728) makes its crossing a pit one, before the change is judged below.
  settleAwaitedPitEntries(pitCycle.pendingGainCrossings, facts);
  settleAwaitedPitEntries(pitCycle.pendingLossCrossings, facts);

  let consumed: readonly ConsumedCrossing[] = NO_CROSSINGS;
  let gainConfirmed = false;
  let lossConfirmed = false;
  // The position a pending gain given back on this tick was measured from:
  // a loss opening on the same tick starts at the given-back position, which
  // nothing counted, and a pit-cycle loss takes its places only from here.
  let givenBackFrom: SettledPositions | null = null;
  let givenBackCars: readonly number[] = NO_CARS;
  // The mirror on the gain side: the positions a pending loss given back on
  // this tick was measured from, and its cars.
  let lossGivenBackFrom: SettledPositions | null = null;
  let lossGivenBackCars: readonly number[] = NO_CARS;

  // ── Confirm pending GAIN ──────────────────────────────────────────────
  if (slice.pendingGainPos > 0) {
    if (currentPos <= slice.pendingGainPos) {
      if (judging && isHoldOver(slice.pendingGainTime, pitCycle.pendingGainCrossings, now)) {
        const carBehindIdx = classSpace
          ? resolveClassNeighbors(positions, carClasses, playerCarIdx, values.paceCarIdx).behindIdx
          : findCarIdxAtPosition(positions, currentPos + 1);
        const gapBehindMeters = computeGapMeters(telemetry, playerCarIdx, carBehindIdx, trackLengthMeters);

        if (gapBehindMeters === undefined || gapBehindMeters >= OVERTAKE_MIN_GAP_M) {
          // Round-trip suppression (issue #597): when the confirmed position
          // equals the last position we actually announced, the net change
          // since the last callout is zero — e.g. P10 → P9 → P10 where the
          // intermediate P9 never sustained long enough to be announced. Clear
          // the pending without emitting so a round-trip back to the called
          // position speaks neither a gain nor a loss.
          //
          // The gain is decided from its own crossings (issue #943): with a
          // pit crossing and no racing one it is a pit-cycle gain, which is
          // counted into the burst and never published as a pass. A
          // retirement crossing rides along. With a burst open it counts
          // whatever the position, as the pit-cycle losses do; the one that
          // would open a burst obeys the round-trip rule first.
          const gained = pitCycle.pendingGainCrossings;

          if (isPitCycleGain(gained)) {
            // Counted from no further back than a loss given back as this
            // gain opened (`pendingGainCeiling`): those places nothing counted.
            const ceiling = pitCycle.pendingGainCeiling;
            const from =
              ceiling === null
                ? { overall: slice.pendingGainPrevPos, inClass: slice.pendingGainPrevClassPos }
                : { overall: ceiling.previousPosition, inClass: ceiling.previousClassPosition };
            const previousEffective = classSpace ? slice.pendingGainPrevClassPos : slice.pendingGainPrevPos;
            const fromEffective = classSpace ? from.inClass : from.overall;
            const settledPlaces = Math.max(0, Math.min(previousEffective, fromEffective) - currentPos);

            if (
              (pitCycle.burst !== null || currentPos !== slice.lastCalledPosition) &&
              (settledPlaces > 0 || pitCycle.burst !== null)
            ) {
              pitCycle.burst ??= {
                openedAt: now,
                lastGainAt: now,
                places: 0,
                withheld: 0,
                previousPosition: from.overall,
                previousClassPosition: from.inClass,
              };
              pitCycle.burst.places += settledPlaces;
              pitCycle.burst.withheld += settledPlaces;
              pitCycle.burst.lastGainAt = now;

              for (const crossing of gained) rememberMember(pitCycle, crossing.carIdx, now);
            }
          } else if (currentPos !== roundTripBaseline(slice, pitCycle)) {
            // An ordinary pass. With a burst open the round trip is measured
            // from the position the burst will announce, not from the last
            // one said ({@link roundTripBaseline}).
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

            // Its readout says the live position, the burst's places with it.
            if (pitCycle.burst !== null) pitCycle.burst.withheld = 0;
          }

          // The pending closes: its crossings are consumed, and handed on as
          // this tick's value.
          consumed = gained.slice();
          gainConfirmed = true;
          clearPendingGain(slice, pitCycle);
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
      // Player gave the spot back — drop the pending gain, its crossings with it.
      //
      // A known limit (issue #943): only the settled boundary is handed on,
      // not the crossings still net. So after two reversals inside the hold, a
      // racing pass made before the first one is lost: past racing car 3, car
      // 4 by from the pit lane, then car 4 and pitted car 2 passed reads as two
      // pitted-car places, not as a pass. The position said stays right; only
      // the kind of line is wrong. The loss side below has the mirror. A ledger
      // carried through reversals (f92e241d5) fixed it, but was reverted: it
      // changed callouts with one reversal or none, and its cancel was not
      // idempotent when a throw re-runs this step against one baseline
      // (#1559), which the returned-cars skip is.
      // From its settled boundary: its own ceiling, if it opened on a loss given back.
      givenBackFrom = pitCycle.pendingGainCeiling ?? {
        previousPosition: slice.pendingGainPrevPos,
        previousClassPosition: slice.pendingGainPrevClassPos,
      };
      givenBackCars = openGainCars;
      clearPendingGain(slice, pitCycle);
    }
  }

  // ── Confirm pending LOSS ──────────────────────────────────────────────
  if (slice.pendingLossPos > 0) {
    if (currentPos >= slice.pendingLossPos) {
      if (judging && isHoldOver(slice.pendingLossTime, pitCycle.pendingLossCrossings, now)) {
        const carAheadIdx = classSpace
          ? resolveClassNeighbors(positions, carClasses, playerCarIdx, values.paceCarIdx).aheadIdx
          : findCarIdxAtPosition(positions, currentPos - 1);
        const gapAheadMeters = computeGapMeters(telemetry, playerCarIdx, carAheadIdx, trackLengthMeters);

        if (gapAheadMeters === undefined || gapAheadMeters >= OVERTAKE_MIN_GAP_M) {
          // Round-trip suppression (issue #597) — mirror of the gain side: a
          // loss back to the last announced position is a no-op since the last
          // callout, so suppress it.
          //
          // A pit-cycle loss (issue #943): every crossing in it is a car in
          // the pit lane getting past, or a car just counted into a pit-cycle
          // gain coming back past. Never published; its places come off an
          // open burst.
          const lost = pitCycle.pendingLossCrossings;

          const previousEffective = classSpace ? slice.pendingLossPrevClassPos : slice.pendingLossPrevPos;
          // The places this loss takes off a burst, counted from the settled
          // position: a loss that opened on a gain given back gives back first
          // the places nothing counted (`pendingLossFloor`). A mixed loss is an
          // ordinary one, but its places lost to cars in the pit lane, or to a
          // member coming back past, still come off the burst's count.
          const floor = pitCycle.pendingLossFloor;
          const floorEffective = floor === null ? 0 : classSpace ? floor.previousClassPosition : floor.previousPosition;
          const settledPlaces = Math.max(0, currentPos - Math.max(previousEffective, floorEffective));
          const pitPart = Math.min(pitCycleCrossingCount(lost), settledPlaces);

          if (isPitCycleLoss(lost)) {
            if (pitCycle.burst !== null) {
              pitCycle.burst.places -= settledPlaces;
              pitCycle.burst.withheld -= settledPlaces;
            }
          } else if (currentPos !== roundTripBaseline(slice, pitCycle)) {
            // An ordinary loss, measured like the gain side: P8 said, a
            // pit-cycle gain to P7 withheld in the burst, and a racing car
            // back past to P8 is a place lost from P7, published as one.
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

            // Its readout says the live position, so nothing the burst holds is owed.
            if (pitCycle.burst !== null) {
              pitCycle.burst.places -= pitPart;
              pitCycle.burst.withheld = 0;
            }
          } else if (pitCycle.burst !== null) {
            // A round trip, said nothing: its pit-cycle places still come off.
            pitCycle.burst.places -= pitPart;
            pitCycle.burst.withheld -= pitPart;
          }

          consumed = consumed.concat(lost.map(({ carIdx, direction, cause }) => ({ carIdx, direction, cause })));
          forgetRecrossedMembers(pitCycle, lost);
          lossConfirmed = true;
          clearPendingLoss(slice, pitCycle);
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
      // Player won the spot back — drop the pending loss, its crossings with it.
      // The mirror of the known limit at the gain side's give-back above.
      // From its settled boundary: its own floor, if it opened on a gain given back.
      lossGivenBackFrom = pitCycle.pendingLossFloor ?? {
        previousPosition: slice.pendingLossPrevPos,
        previousClassPosition: slice.pendingLossPrevClassPos,
      };
      lossGivenBackCars = openLossCars;
      clearPendingLoss(slice, pitCycle);
    }
  }

  // ── Detect NEW gain ───────────────────────────────────────────────────
  // Compare the detection position against its baseline, but record the
  // overall + class "previous" values so the payload stays accurate in both
  // spaces.
  const lastEffective = classSpace ? slice.lastClassPosition : slice.lastPosition;

  // Not on a tick a gain confirmed (issue #943): the confirmation carried
  // this tick's places and consumed its crossings, and a second pending for
  // the same places would count them again. The loss side mirrors it.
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
      pitCycle.pendingGainCrossings.length = 0;
      pitCycle.pendingGainCeiling = lossGivenBackFrom;
      pitCycle.pendingGainReturnedCars = [...lossGivenBackCars];
      collectGained(pitCycle, crossings);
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
      pitCycle.pendingLossCrossings.length = 0;
      pitCycle.pendingLossFloor = givenBackFrom;
      pitCycle.pendingLossReturnedCars = [...givenBackCars];
      collectLost(pitCycle, crossings);
    }
  }

  // ── Close the burst ───────────────────────────────────────────────────
  if (judging && pitCycle.burst !== null) {
    closeBurstWhenDue(
      slice,
      pitCycle,
      pitCycle.burst,
      telemetry,
      playerCarIdx,
      now,
      values.readPitLaneLandmarks,
      runUnit,
      emit,
      {
        overallPos,
        classPos,
        currentPos,
        isMultiClass,
        classSpace,
      },
    );
  }

  // The baselines, written last (#1559): this tick's positions, and the order
  // the diff saw for the next tick's retirement classifier (issue #603).
  slice.lastPosition = overallPos;
  slice.lastClassPosition = classPos;
  slice.previousOrder = positions;

  return consumed;
}

/**
 * The position an ordinary gain or loss is a round trip back to (#597), in
 * the detection space: the last position said, or, while a burst is open that
 * will announce (issue #943, net places at least one), the position it will
 * announce: the last one said less the places counted since it was said
 * (`withheld`). The burst's places are withheld, not unsaid: the driver hears
 * them when it closes, so a change is measured from where they will have been
 * told they are. An ordinary change published while the burst is open said
 * the live position, those places included, so only the places after it are
 * owed; a burst netted to nothing or below announces nothing, so the last
 * position said stands.
 */
function roundTripBaseline(slice: OvertakesState, pitCycle: PitCycleState): number {
  const burst = pitCycle.burst;

  return burst === null || burst.places < 1 ? slice.lastCalledPosition : slice.lastCalledPosition - burst.withheld;
}

/**
 * Whether a pending change has been held long enough to be judged: for
 * {@link OVERTAKE_HOLD_MS}, and while one of its cars is on an approach whose
 * pit entry is not confirmed yet (#1728), until that settles, for
 * {@link OVERTAKE_PIT_ENTRY_WAIT_MS} from its crossing at the most.
 */
function isHoldOver(since: number, crossings: readonly Crossing[], now: number): boolean {
  const awaiting = crossings.some(
    ({ awaitingPitEntrySince: madeAt }) => madeAt !== undefined && now - madeAt < OVERTAKE_PIT_ENTRY_WAIT_MS,
  );

  return !awaiting && now - since >= OVERTAKE_HOLD_MS;
}

/** A confirmed gain with a pit crossing and no racing one (issue #943, decision 2); a retirement crossing rides along. */
function isPitCycleGain(gained: readonly Crossing[]): boolean {
  let pit = false;

  for (const crossing of gained) {
    if (crossing.cause === "racing") return false;

    if (crossing.cause === "pit") pit = true;
  }

  return pit;
}

/**
 * A confirmed loss whose every crossing is a car in the pit lane, or a car
 * counted into a pit-cycle gain shortly before it crossed back (issue #943,
 * decision 2). A loss with no crossing recorded is never one, so a gap in the
 * record falls back to `overtake.lost`.
 */
function isPitCycleLoss(lost: PitCycleState["pendingLossCrossings"]): boolean {
  return lost.length > 0 && lost.every(isPitCycleLossCrossing);
}

/** A lost crossing a pit-cycle loss is made of: a car in the pit lane, or a recent member coming back past. */
function isPitCycleLossCrossing(crossing: PitCycleState["pendingLossCrossings"][number]): boolean {
  return crossing.cause === "pit" || crossing.recross;
}

/** How many of a loss's crossings are pit-cycle ones, each a place. */
function pitCycleCrossingCount(lost: PitCycleState["pendingLossCrossings"]): number {
  return lost.filter(isPitCycleLossCrossing).length;
}

/**
 * Add this tick's gained crossings to the pending gain's list. A car already
 * in it is not added again, so a tick the diff runs twice against one
 * baseline (a throw before the baselines were written, #1559) collects each
 * crossing once; a later racing crossing of the same car replaces a milder
 * cause, since one racing crossing makes the gain a pass. A car in the list
 * that crosses back ahead of the player is taken out of it: the gain no
 * longer includes it, so it cannot make the gain a pass or a pit-cycle one.
 * A car that took a loss given back on the tick the gain opened
 * (`pendingGainReturnedCars`) is skipped: the place it gave back was never
 * counted. (A pending gain and a pending loss are never open together: a loss opens
 * only above the last position, which is at or above the pending gain's,
 * and a position above the pending gain gives the gain back.)
 */
function collectGained(pitCycle: PitCycleState, crossings: readonly Crossing[]): void {
  for (const crossing of crossings) {
    if (crossing.direction !== "gained") {
      dropCrossing(pitCycle.pendingGainCrossings, crossing.carIdx);
      continue;
    }

    if (pitCycle.pendingGainReturnedCars.includes(crossing.carIdx)) continue;

    const at = pitCycle.pendingGainCrossings.findIndex((held) => held.carIdx === crossing.carIdx);

    if (at < 0) pitCycle.pendingGainCrossings.push(crossing);
    else if (crossing.cause === "racing") pitCycle.pendingGainCrossings[at] = crossing;
  }
}

/**
 * Add this tick's lost crossings to the pending loss's list, the mirror of
 * {@link collectGained}, a car that crosses back behind the player taken out
 * of it the same way. A car that returned a gain given back on the tick the
 * loss opened (`pendingLossReturnedCars`) is skipped: the place it took back
 * was never counted. Whether a crossing is a re-cross is decided here, on
 * the tick of the crossing: the car was counted into a pit-cycle gain less
 * than {@link PIT_CYCLE_RECROSS_MS} ago ({@link pruneRecentMembers} has
 * already dropped the older ones on this tick).
 */
function collectLost(pitCycle: PitCycleState, crossings: readonly Crossing[]): void {
  for (const crossing of crossings) {
    if (crossing.direction !== "lost") {
      dropCrossing(pitCycle.pendingLossCrossings, crossing.carIdx);
      continue;
    }

    if (pitCycle.pendingLossReturnedCars.includes(crossing.carIdx)) continue;

    const recross = pitCycle.recentMembers.some((member) => member.carIdx === crossing.carIdx);
    const at = pitCycle.pendingLossCrossings.findIndex((held) => held.carIdx === crossing.carIdx);

    if (at < 0) pitCycle.pendingLossCrossings.push({ ...crossing, recross });
    else if (crossing.cause === "racing" && !recross) pitCycle.pendingLossCrossings[at] = { ...crossing, recross };
  }
}

/** Take a car out of a pending crossing list, in place. */
function dropCrossing(list: Array<{ readonly carIdx: number }>, carIdx: number): void {
  const at = list.findIndex((held) => held.carIdx === carIdx);

  if (at >= 0) list.splice(at, 1);
}

/**
 * Forget the members a confirmed loss re-crossed: the car came back past and
 * that place has been taken off, so a later pass by it is a pass, not a
 * second re-cross of the same pit cycle.
 */
function forgetRecrossedMembers(pitCycle: PitCycleState, lost: PitCycleState["pendingLossCrossings"]): void {
  for (const crossing of lost) {
    if (crossing.recross) dropCrossing(pitCycle.recentMembers, crossing.carIdx);
  }
}

/**
 * End the re-cross rule with the burst it belongs to (issue #943): forget the
 * members, and mark no crossing a pending loss holds as a re-cross, so a loss
 * still pending when the burst closed at its cap is judged as an ordinary one
 * against the position the burst said.
 */
function endRecrossWindow(pitCycle: PitCycleState): void {
  pitCycle.recentMembers.length = 0;

  const lost = pitCycle.pendingLossCrossings;

  for (let i = 0; i < lost.length; i++) {
    const crossing = lost[i];

    if (crossing?.recross) lost[i] = { ...crossing, recross: false };
  }
}

/** Record a car counted into a pit-cycle gain at `now`, for the re-cross rule; one entry per car, the latest. */
function rememberMember(pitCycle: PitCycleState, carIdx: number, now: number): void {
  const member = pitCycle.recentMembers.find((held) => held.carIdx === carIdx);

  if (member) member.time = now;
  else pitCycle.recentMembers.push({ carIdx, time: now });
}

/** Drop the members counted {@link PIT_CYCLE_RECROSS_MS} or longer ago, in place. */
function pruneRecentMembers(pitCycle: PitCycleState, now: number): void {
  const members = pitCycle.recentMembers;

  if (members.length === 0) return;

  let kept = 0;

  for (const member of members) {
    if (now - member.time < PIT_CYCLE_RECROSS_MS) members[kept++] = member;
  }

  members.length = kept;
}

/** Close the pending gain, with its crossing list. */
function clearPendingGain(slice: OvertakesState, pitCycle: PitCycleState): void {
  slice.pendingGainPos = -1;
  slice.pendingGainPrevPos = 0;
  slice.pendingGainPrevClassPos = 0;
  slice.pendingGainFromRetirement = false;
  pitCycle.pendingGainCrossings.length = 0;
  pitCycle.pendingGainCeiling = null;
  pitCycle.pendingGainReturnedCars = [];
}

/** Close the pending loss, with its crossing list. */
function clearPendingLoss(slice: OvertakesState, pitCycle: PitCycleState): void {
  slice.pendingLossPos = -1;
  slice.pendingLossPrevPos = 0;
  slice.pendingLossPrevClassPos = 0;
  pitCycle.pendingLossCrossings.length = 0;
  pitCycle.pendingLossFloor = null;
  pitCycle.pendingLossReturnedCars = [];
}

/**
 * Drop everything the pit cycle holds, in place and silently (issue #943,
 * decision 4): the pending crossing lists, the recent members and an open
 * burst. Nothing is published for a dropped burst.
 */
function dropPitCycle(pitCycle: PitCycleState): void {
  pitCycle.pendingGainCrossings.length = 0;
  pitCycle.pendingLossCrossings.length = 0;
  pitCycle.pendingLossFloor = null;
  pitCycle.pendingLossReturnedCars = [];
  pitCycle.pendingGainCeiling = null;
  pitCycle.pendingGainReturnedCars = [];
  pitCycle.recentMembers.length = 0;
  pitCycle.burst = null;
}

/**
 * Close the open burst once the player is past the pits (issue #943, decision
 * 3), and publish it when it netted at least one place.
 *
 * It closes {@link PIT_CYCLE_MAX_OPEN_MS} after it opened whatever else holds,
 * and then announces the position before any change still pending, which is
 * judged against it once it confirms. Before that it stays open while a
 * pending gain or loss is open (either may still join it, and the position it
 * announces is a settled one), and then closes on the first tick that:
 *
 * - with both landmarks learned under the track's current geometry, the
 *   player's `CarIdxLapDistPct`, read through `readLapFraction` (#1742: a
 *   fraction a hair below zero is the line, -1 is no reading), lies outside
 *   the forward span from `approachStart` to `blendEnd`: every pitted car the
 *   player can pass sits inside it. A landmark kept from before a track rebuild (`source:
 *   "previous"`) does not count;
 * - without that pair, {@link PIT_CYCLE_QUIET_MS} have passed since the
 *   burst's last pit-cycle gain.
 *
 * `position.pittedCarsPassed` is the burst's one publish, and moves
 * `lastCalledPosition` to the position it closes at (#597). A burst that
 * netted nothing closes silently and moves nothing. Either way the re-cross
 * window ends with it ({@link endRecrossWindow}). The landmark read runs as a
 * unit (`runUnit`): one that throws is the quiet rule for that tick.
 */
function closeBurstWhenDue(
  slice: OvertakesState,
  pitCycle: PitCycleState,
  burst: NonNullable<PitCycleState["burst"]>,
  telemetry: TelemetryData,
  playerCarIdx: number,
  now: number,
  readPitLaneLandmarks: () => PitCycleLandmarks | null,
  runUnit: UnitRunner,
  emit: EmitFn<(typeof OVERTAKES_EVENTS)[number]>,
  live: { overallPos: number; classPos: number; currentPos: number; isMultiClass: boolean | null; classSpace: boolean },
): void {
  if (now - burst.openedAt < PIT_CYCLE_MAX_OPEN_MS) {
    if (slice.pendingGainPos > 0 || slice.pendingLossPos > 0) return;

    // Read as a unit (#1559): a throw is reported and reads as no landmarks,
    // so this tick still writes its baselines and a gain it confirmed into
    // the burst is never counted again on the next.
    const read: { landmarks: PitCycleLandmarks | null } = { landmarks: null };

    runUnit<never>(noEmit, () => {
      read.landmarks = readPitLaneLandmarks();
    });

    const span = usablePitLaneSpan(read.landmarks);

    if (span === null) {
      if (now - burst.lastGainAt < PIT_CYCLE_QUIET_MS) return;
    } else {
      const playerPct = readLapFraction((telemetry.CarIdxLapDistPct as readonly unknown[] | undefined)?.[playerCarIdx]);

      if (playerPct === null || inForwardSpan(playerPct, span)) return;
    }
  }

  pitCycle.burst = null;
  endRecrossWindow(pitCycle);

  if (burst.places < 1) return;

  const settled = settledPosition(slice, pitCycle, live);
  const data: {
    places: number;
    previousPosition: number;
    position: number;
    previousClassPosition?: number;
    classPosition?: number;
    isMultiClass?: boolean;
  } = { places: burst.places, previousPosition: burst.previousPosition, position: settled.overallPos };

  if (burst.previousClassPosition > 0) data.previousClassPosition = burst.previousClassPosition;

  if (settled.classPos > 0) data.classPosition = settled.classPos;

  if (live.isMultiClass !== null) data.isMultiClass = live.isMultiClass;

  emit({ event: "position.pittedCarsPassed", data });

  slice.lastCalledPosition = settled.currentPos;
}

/** A position a closing burst announces: overall, in class (`0` unknown), and in the detection space. */
type BurstPosition = { overallPos: number; classPos: number; currentPos: number };

/**
 * The position a closing burst announces (issue #943): the live one, or, with
 * a gain or loss still pending (only at the cap), the settled position before
 * it, so that change is judged against what was said once it confirms rather
 * than folded into the line unconfirmed. A pending change that opened on one
 * given back counts from the boundary it carries (`pendingGainCeiling`,
 * `pendingLossFloor`), not from the transient position it opened at.
 */
function settledPosition(
  slice: OvertakesState,
  pitCycle: PitCycleState,
  live: BurstPosition & { classSpace: boolean },
): BurstPosition {
  const before = (overallPos: number, classPos: number): BurstPosition => ({
    overallPos,
    classPos,
    currentPos: live.classSpace ? classPos : overallPos,
  });

  if (slice.pendingGainPos > 0) {
    const ceiling = pitCycle.pendingGainCeiling;

    return ceiling === null
      ? before(slice.pendingGainPrevPos, slice.pendingGainPrevClassPos)
      : before(ceiling.previousPosition, ceiling.previousClassPosition);
  }

  if (slice.pendingLossPos > 0) {
    const floor = pitCycle.pendingLossFloor;

    return floor === null
      ? before(slice.pendingLossPrevPos, slice.pendingLossPrevClassPos)
      : before(floor.previousPosition, floor.previousClassPosition);
  }

  return live;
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
  paceCarIdx: number | null,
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
    if (i === playerCarIdx || i === paceCarIdx) continue;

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
 * - **A caution after the green** resets the slice and drops the pit cycle
 *   (issue #943): the pending changes and
 *   the race-start seed go, and the next tick that places the player on a
 *   green flag seeds live, silently. A baseline kept from before the caution
 *   would otherwise measure the field's shuffle under it as a pass or a loss.
 * - **Before the green** it drops the pending changes and the pit cycle, and decides the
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
    dropPitCycle(pitCycle);
  } else if (underCaution) {
    resetOvertakeState(slice);
    dropPitCycle(pitCycle);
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
