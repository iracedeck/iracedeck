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
 *      every corner.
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
 */
import type { SimEventName } from "@iracedeck/event-bus";
import { Flags, hasFlag, isPreGreen, resolveClassNeighbors, type TelemetryData } from "@iracedeck/iracing-sdk";

import type { CanonicalOrderSource } from "../race-order.js";
import { createOvertakesState, type OvertakesState } from "../state.js";
import { classScreenMiss, playerLiveStanding, starterOrder, startingSlot } from "./standings.js";
import type { StartGridView } from "./start-grid.js";
import type { EmitFn } from "./types.js";

export const OVERTAKE_HOLD_MS = 3000;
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

/** The events {@link diffOvertakes} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const OVERTAKES_EVENTS = ["overtake.completed", "overtake.lost"] as const satisfies readonly SimEventName[];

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
};

/**
 * Detect a held position gain or loss and publish it.
 *
 * @param slice - The diff's own state, the `overtakes` slice
 * @param isMultiClass - Whether the race has more than one class: `true` detects in class space, `false` or `null` overall
 * @param trackLengthMeters - The track length (the `trackLength` slice's), `null` when unknown: the gap gate then lets the emission through
 * @param positions - The tick's canonical order (`race-positions.md`), frozen and shared: never written, kept as `previousOrder`
 */
export function diffOvertakes(
  slice: OvertakesState,
  telemetry: TelemetryData,
  playerCarIdx: number,
  isRaceSession: boolean,
  isMultiClass: boolean | null,
  trackLengthMeters: number | null,
  now: number,
  emit: EmitFn<(typeof OVERTAKES_EVENTS)[number]>,
  positions: readonly number[],
  values: OvertakeTickValues,
): void {
  const onPitRoad = telemetry.OnPitRoad ?? false;

  if (!isRaceSession || onPitRoad || values.heldForPitStop) {
    if (slice.initialized || slice.gridSeedArmed) resetOvertakeState(slice);

    return;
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
    standDownUnplaced(slice, underCaution, preGreen, false, values.orderSource);

    return;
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
    standDownUnplaced(slice, underCaution, preGreen, true, values.orderSource);

    return;
  }

  // The payload's class fields, in every race: the same projection of the
  // same order (`0` when the player's class cannot place them; omitted then).
  const classPos = live.class;

  // A change of detection space re-initialises silently (issue #1758): a
  // pending change or a called position from one space must never be compared
  // against the other. The seed below then runs on this tick, from the live
  // position.
  if (slice.initialized && slice.classSpace !== classSpace) resetOvertakeState(slice);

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

    return;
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

    return;
  }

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

  // ── Confirm pending GAIN ──────────────────────────────────────────────
  if (slice.pendingGainPos > 0) {
    if (currentPos <= slice.pendingGainPos) {
      if (now - slice.pendingGainTime >= OVERTAKE_HOLD_MS) {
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

          slice.pendingGainPos = -1;
          slice.pendingGainPrevPos = 0;
          slice.pendingGainPrevClassPos = 0;
          slice.pendingGainFromRetirement = false;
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
      slice.pendingGainPos = -1;
      slice.pendingGainPrevPos = 0;
      slice.pendingGainPrevClassPos = 0;
      slice.pendingGainFromRetirement = false;
    }
  }

  // ── Confirm pending LOSS ──────────────────────────────────────────────
  if (slice.pendingLossPos > 0) {
    if (currentPos >= slice.pendingLossPos) {
      if (now - slice.pendingLossTime >= OVERTAKE_HOLD_MS) {
        const carAheadIdx = classSpace
          ? resolveClassNeighbors(positions, carClasses, playerCarIdx, values.paceCarIdx).aheadIdx
          : findCarIdxAtPosition(positions, currentPos - 1);
        const gapAheadMeters = computeGapMeters(telemetry, playerCarIdx, carAheadIdx, trackLengthMeters);

        if (gapAheadMeters === undefined || gapAheadMeters >= OVERTAKE_MIN_GAP_M) {
          // Round-trip suppression (issue #597) — mirror of the gain side: a
          // loss back to the last announced position is a no-op since the last
          // callout, so suppress it.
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

          slice.pendingLossPos = -1;
          slice.pendingLossPrevPos = 0;
          slice.pendingLossPrevClassPos = 0;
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
      slice.pendingLossPos = -1;
      slice.pendingLossPrevPos = 0;
      slice.pendingLossPrevClassPos = 0;
    }
  }

  // ── Detect NEW gain ───────────────────────────────────────────────────
  // Compare the detection position against its baseline, but record the
  // overall + class "previous" values so the payload stays accurate in both
  // spaces.
  const lastEffective = classSpace ? slice.lastClassPosition : slice.lastPosition;

  if (lastEffective > 0 && currentPos < lastEffective && slice.pendingGainPos < 0) {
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
    }
  }

  // ── Detect NEW loss ───────────────────────────────────────────────────
  if (lastEffective > 0 && currentPos > lastEffective && slice.pendingLossPos < 0) {
    const jump = currentPos - lastEffective;

    if (jump <= OVERTAKE_MAX_JUMP) {
      slice.pendingLossPos = currentPos;
      slice.pendingLossTime = now;
      slice.pendingLossPrevPos = slice.lastPosition;
      slice.pendingLossPrevClassPos = slice.lastClassPosition;
    }
  }

  // The baselines, written last (#1559): this tick's positions, and the order
  // the diff saw for the next tick's retirement classifier (issue #603).
  slice.lastPosition = overallPos;
  slice.lastClassPosition = classPos;
  slice.previousOrder = positions;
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
 * - **A caution after the green** resets the slice: the pending changes and
 *   the race-start seed go, and the next tick that places the player on a
 *   green flag seeds live, silently. A baseline kept from before the caution
 *   would otherwise measure the field's shuffle under it as a pass or a loss.
 * - **Before the green** it drops the pending changes, and decides the
 *   race-start seed afresh as every pre-green tick does: a grid tick still
 *   arms it when the order ranks the player (`ranked`), since the seed reads
 *   the starting slot, not this tick's class; any other tick disarms it.
 */
function standDownUnplaced(
  slice: OvertakesState,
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
  } else if (underCaution) {
    resetOvertakeState(slice);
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
