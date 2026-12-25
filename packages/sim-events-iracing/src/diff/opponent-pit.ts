/**
 * Opponent pit-entry callouts (issues #622, #1728).
 *
 * Reads each car's confirmed pit entry off the pit-place tracker
 * (`enteredPitLane`, `car-pit-place.ts`) and emits `opponentPit.entered` for
 * the cars that matter: the (class) leader, and same-lap cars within ±2
 * effective positions of the player.
 *
 * **Confirmed entries only (#1728).** Reaching `TrkLoc.AproachingPits` is not
 * a pit entry by itself: at some tracks the racing line clips that zone (Oran
 * Park). The tracker opens an approach episode there and confirms it at the
 * pit-road line, after 100 m in the zone, or at the stall, and everything
 * published (the gates, the cooldown and the aggregation window) runs on the
 * confirming tick, so a clip is never announced. The one thing taken earlier
 * is what the car IS to the player: a pitting car slows, so a rival right
 * behind passes it before the line, and judged there the leader would be "the
 * car behind". Its standing is kept from the first tick of its approach it had
 * one on (`approachStandings`), and judged on the confirming tick only for a
 * car without one.
 *
 * **Arrivals only (#1212).** iRacing reports the pit lane as `AproachingPits`
 * on the way OUT as well as in, so a car leaving its stall makes an
 * `InPitStall → AproachingPits` edge that is not a pit entry. The tracker
 * opens an episode only for a car last seen on the circuit, and a
 * `NotInWorld` tick never overwrites where it was last seen, so a remote car
 * blinking out between its stall and the exit, or mid pit lane, still reads as
 * on pit road, and a car towed to its stall (`OnTrack → NotInWorld → InPitStall`) is never announced on the drive
 * out. A car whose last in-world place is unknown (never seen, or
 * `NotInWorld` since the seed) was placed rather than driven in, and stays
 * silent too. The tracker's step runs directly before this diff and hands its
 * view in; a `null` view (its seed tick, a tick without the surface array, or
 * a throw in the step) is a tick with no arrivals.
 *
 * **Effective positions.** Ranks come from the canonical frozen order
 * (`calculateFrozenRacePositions`, threaded in by the translator — the
 * `diffOvertakes` slot) per `race-positions.md`. The class screen, the
 * class-space projection (#588) and the same-lap test are the shared
 * standings check (`resolveStanding` in `standings.ts`, #950), which
 * opponent-flags reads too: a readable class that differs from the player's
 * never qualifies, even while `isMultiClass` reads false for want of session
 * info (#1274's rule). The leader exemption and the ±2 window stay here.
 *
 * **Aggregation (the oval safety valve).** The incident-burst shape: a rolling
 * list of eligible-entry timestamps pruned to the last 12 s on every tick.
 * While the aggregate hasn't fired this episode, entries below the threshold
 * announce individually; the entry that reaches the threshold emits one
 * `"others"` aggregate, and every later non-leader entry stays silent until
 * the window has been quiet for 12 s (the `aggregateAnnounced`
 * flag, NOT the live window count, gates the silence — pruning old entries
 * below the threshold mid-episode must not resume enumeration). The leader
 * always announces individually and still counts toward the window total;
 * within a tick the leader's emission is ordered first.
 *
 * **Gating in the diff** (the `diffPitsOpen` precedent): race sessions only,
 * pre-green suppressed (#647 — grid shuffles produce meaningless positions),
 * post-race suppressed (the whole
 * field pits after the checkered — announcing that is noise), and an
 * unresolved player carIdx suppresses everything (classification is relative
 * to the player; with `-1` the player's own car could classify as an
 * opponent). The tracker advances every tick, gated or not, and a gated tick
 * drops every pending edge of a car in the world, so a gated transition is
 * absorbed, never replayed when the gate opens; a pending car out of the
 * world on that tick keeps its edge, as its last in-world surface did. No replay term: a replay tick, a saved
 * replay included, never reaches this diff since #1324 (the translator's guard
 * reads the controller's debounced replay state), so the `replayOnlySession`
 * gate it carried from #604 went.
 *
 * **Each car's detection and classification is a unit** (#1559), run through
 * the `runUnit` the translator hands in: a car whose classification throws
 * (one odd telemetry row) is left out of the tick and the rest of the field
 * still announces. The emit loop and the aggregation are field-wide and stay
 * in the step. The tracker's baseline has already moved past this tick's
 * edges, so the slice's pending-edge list carries a missed one to the next
 * tick: settled first, before anything else in the step can throw, it holds
 * every car at an edge this tick, and after the emit loop only the cars whose
 * unit threw. So a car whose unit
 * threw is judged again on the next tick, and a throw in the step itself
 * retries every edge of the tick, as the private baseline this replaced did by
 * advancing last. A pending car is judged while it is still where its entry
 * was confirmed (its previous and current place both "pitLane", or both
 * "stall"), is kept through a `NotInWorld` blink (a gated one included), and
 * is dropped once it is anywhere else.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import type { TelemetryData } from "@iracedeck/iracing-sdk";

import type { OpponentPitStanding, OpponentPitState } from "../state.js";
import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import { type CarPitPlaceTick, enteredPitLane } from "./car-pit-place.js";
import { carProgressThisTick, type ProgressReadings } from "./car-progress.js";
import { type PlayerStanding, resolvePlayerStanding, resolveStanding } from "./standings.js";
import type { EmitFn } from "./types.js";

/** Rolling window for counting near-simultaneous eligible pit entries. */
export const OPPONENT_PIT_AGGREGATE_WINDOW_MS = 12_000;

/** Eligible entries within the window at which enumeration collapses. */
export const OPPONENT_PIT_AGGREGATE_THRESHOLD = 3;

/**
 * Per-car re-announce cooldown — a car crawling back and forth across the
 * pit entry (`OnTrack` ⇄ `AproachingPits`) can't re-announce the same stop. The stall exit does not rely on it since #1212: an arrival must
 * start from the racing surface, however long the stop.
 */
export const OPPONENT_PIT_CAR_COOLDOWN_MS = 30_000;

/**
 * Classify a pit-entering car against the player: the (class) leader always,
 * otherwise a same-lap car within ±2 positions. The class screen, the
 * positions and the same lap are the shared standings check; the leader rule
 * reads the car's position after the class screen and before any check on
 * the player, which is why a miss carries it.
 */
function classify(
  telemetry: TelemetryData,
  positions: readonly number[],
  player: PlayerStanding,
  playerCarIdx: number,
  carIdx: number,
  isMultiClass: boolean,
  readings: ProgressReadings | null,
): OpponentPitStanding | null {
  const s = resolveStanding(telemetry, positions, player, playerCarIdx, carIdx, isMultiClass, readings);

  if (s.carPos <= 0) return null;

  // The (class) leader always qualifies — no player, same-lap or window check.
  if (s.carPos === 1) return { relation: "leader", position: 1, isMultiClass };

  if (s.reason !== null) return null;

  if (s.placesAhead === 1) return { relation: "ahead", position: s.carPos, isMultiClass };

  if (s.placesAhead === -1) return { relation: "behind", position: s.carPos, isMultiClass };

  if (s.placesAhead === 2 || s.placesAhead === -2) return { relation: "nearby", position: s.carPos, isMultiClass };

  return null;
}

/** The events {@link diffOpponentPit} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const OPPONENT_PIT_EVENTS = ["opponentPit.entered"] as const satisfies readonly SimEventName[];

/**
 * Whether a pending car (one whose edge a throw left unjudged) is still at the
 * edge it had: the pit lane, or the stall, its entry was confirmed in, before
 * this tick and on it.
 */
function stillAtPendingEdge(view: CarPitPlaceTick, carIdx: number): boolean {
  const place = view.previous[carIdx];

  return (place === "pitLane" || place === "stall") && view.current[carIdx] === place;
}

/**
 * Whether a pending car blinked out of the world this tick with the pit lane
 * or its stall as its last place: its edge is kept for the tick it is back. An unreadable
 * surface reads the same here, and the tracker clears its place for the next
 * tick, so {@link stillAtPendingEdge} drops it then.
 */
function pendingEdgeBlinked(view: CarPitPlaceTick, carIdx: number): boolean {
  const place = view.previous[carIdx];

  return (place === "pitLane" || place === "stall") && view.current[carIdx] === null;
}

/**
 * @param slice - The diff's own slice, `TranslatorState.opponentPit`
 * @param view - The pit-place tracker's view of this tick (`stepCarPitPlaces`); `null` = no arrivals this tick
 * @param runUnit - Runs each car's detection and classification as a unit (#1559): the translator's step runner, so one car's throw costs that car only. Defaults to {@link runUnitsDirectly}, which catches nothing
 * @param readings - The live line-progress step's readings for THIS telemetry (#1742): the in-world screen and the same-lap test read them. `null` or omitted = none, and both read the plain sum through the same core (`carProgressThisTick`)
 */
export function diffOpponentPit(
  slice: OpponentPitState,
  view: CarPitPlaceTick | null,
  telemetry: TelemetryData,
  playerCarIdx: number,
  paceCarIdx: number | null,
  isRaceSession: boolean,
  preGreen: boolean,
  postRace: boolean,
  isMultiClass: boolean,
  frozenPositions: readonly number[],
  now: number,
  emit: EmitFn<(typeof OPPONENT_PIT_EVENTS)[number]>,
  runUnit: UnitRunner = runUnitsDirectly,
  readings: ProgressReadings | null = null,
): void {
  const gated = !isRaceSession || preGreen || postRace || playerCarIdx < 0;
  // The cars at an arrival edge this tick, to judge below: a fresh one off the
  // tracker, or a pending one still at its edge. `null` (no allocation) on the
  // usual tick, and on every tick with no view or a closed gate.
  let edges: number[] | null = null;
  // The pending cars that blinked out of the world this tick: they keep their
  // edge for the tick they are back, gated or not.
  let kept: number[] | null = null;

  // No view: the tracker seeded, had no surface array, or threw. No arrivals,
  // and the pending edges wait, since the tracker's baseline did not move.
  //
  // With one, the pending list is settled FIRST, before anything below can
  // throw, so a throw anywhere in the rest of the step retries this tick's
  // edges on the next one, as the private baseline this replaced did by
  // advancing last.
  if (view !== null) {
    // The pending cars from the last tick: those still at their edge are
    // judged again, those that blinked out of the world keep it, the rest drop.
    let retry: number[] | null = null;

    for (const carIdx of slice.pendingEdges) {
      if (stillAtPendingEdge(view, carIdx)) (retry ??= []).push(carIdx);
      else if (pendingEdgeBlinked(view, carIdx)) (kept ??= []).push(carIdx);
    }

    // A gated tick absorbs every edge in the world, fresh or pending, never to
    // be replayed once the gate opens; a pending car out of the world keeps its
    // edge through it, as its last in-world surface did in the private baseline.
    if (!gated) {
      // The player and the pace car never qualify.
      const count = view.current.length;

      for (let carIdx = 0; carIdx < count; carIdx++) {
        if (carIdx === playerCarIdx || carIdx === paceCarIdx) continue;

        if (enteredPitLane(view, carIdx) || (retry !== null && retry.includes(carIdx))) (edges ??= []).push(carIdx);
      }
    }

    // Until the tick completes, every edge of it is pending, so a throw in the
    // step retries them all on the next tick. Written only when it changes.
    if (edges !== null || kept !== null || slice.pendingEdges.length > 0) {
      slice.pendingEdges = [...(kept ?? []), ...(edges ?? [])];
    }
  }

  // Prune the aggregation window every tick; a quiet window ends the episode.
  if (slice.recentEntries.length > 0) {
    slice.recentEntries = slice.recentEntries.filter((t) => now - t <= OPPONENT_PIT_AGGREGATE_WINDOW_MS);

    if (slice.recentEntries.length === 0) {
      slice.aggregateAnnounced = false;
    }
  }

  // The player's standing, the same for every car this tick: resolved at
  // most once, and only on a tick with a car on its approach or at its entry.
  // A unit that throws before the assignment leaves it for the next car.
  let player: PlayerStanding | null = null;
  // The car the units below read, set by their loops: one closure each per tick
  // rather than one per car.
  let i = 0;
  const judge = (): OpponentPitStanding | null => {
    player ??= resolvePlayerStanding(telemetry, frozenPositions, playerCarIdx, isMultiClass, readings);

    return classify(telemetry, frozenPositions, player, playerCarIdx, i, isMultiClass, readings);
  };

  if (view !== null && (view.approaching.length > 0 || slice.approachStandings.size > 0)) {
    // Rebuilt from the cars still on their approach or at their entry, so one
    // that ended its approach, or a gated tick, leaves nothing behind.
    const standings = new Map<number, OpponentPitStanding>();
    const keep = (carIdx: number): boolean => {
      const known = slice.approachStandings.get(carIdx);

      if (known !== undefined) standings.set(carIdx, known);

      return known !== undefined;
    };
    const note = (): void => {
      if (carProgressThisTick(telemetry, i, readings) === null) return;

      const c = judge();

      if (c !== null) standings.set(i, c);
    };

    for (const carIdx of slice.pendingEdges) keep(carIdx);

    if (!gated) {
      for (const carIdx of view.approaching) {
        if (carIdx === playerCarIdx || carIdx === paceCarIdx || keep(carIdx)) continue;

        i = carIdx;
        runUnit(emit, note);
      }
    }

    slice.approachStandings = standings;
  }

  if (edges === null) return;

  const qualifying: Array<{ carIdx: number; c: OpponentPitStanding }> = [];
  // The cars whose unit threw this tick: pending again on the next tick.
  // `null` (no allocation) on a tick nothing threw.
  let failed: number[] | null = null;
  // It emits nothing; it qualifies the car or not.
  const detect = (): void => {
    // In-world test: a race-progress reading this tick (#1742, the reading
    // every live reader of progress takes) — blipped/vanished cars skip.
    if (carProgressThisTick(telemetry, i, readings) === null) return;

    if (now < (slice.carCooldownUntil[i] ?? 0)) return;

    const c = slice.approachStandings.get(i) ?? judge();

    if (c) qualifying.push({ carIdx: i, c });
  };

  for (const carIdx of edges) {
    i = carIdx;

    if (!runUnit(emit, detect)) (failed ??= []).push(carIdx);
  }

  // Leader-first within the tick — the leader's individual line must never
  // trail a same-tick aggregate (the docs' promised ordering).
  if (qualifying.length > 1) {
    qualifying.sort((a, b) => Number(b.c.relation === "leader") - Number(a.c.relation === "leader"));
  }

  for (const { carIdx, c } of qualifying) {
    slice.carCooldownUntil[carIdx] = now + OPPONENT_PIT_CAR_COOLDOWN_MS;
    slice.recentEntries.push(now);

    if (c.relation === "leader") {
      // Leader-first: always individual, even mid-aggregation.
      emit({
        event: "opponentPit.entered",
        data: { relation: "leader", carIdx, position: c.position, isMultiClass: c.isMultiClass },
      });
      continue;
    }

    if (slice.aggregateAnnounced) continue;

    if (slice.recentEntries.length < OPPONENT_PIT_AGGREGATE_THRESHOLD) {
      emit({
        event: "opponentPit.entered",
        data: { relation: c.relation, carIdx, position: c.position, isMultiClass: c.isMultiClass },
      });
    } else {
      // Threshold reached: collapse to the aggregate tail, once per episode.
      slice.aggregateAnnounced = true;
      emit({ event: "opponentPit.entered", data: { relation: "others" } });
    }
  }

  // The tick completed: only the cars whose unit threw, and the blinking ones,
  // stay pending.
  slice.pendingEdges = [...(kept ?? []), ...(failed ?? [])];
}
