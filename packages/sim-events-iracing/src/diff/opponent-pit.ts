/**
 * Opponent pit-entry callouts (issues #622, #1728), read from iRacing for
 * `@iracedeck/race-model`'s `stepOpponentPit`, which decides which entries are
 * called (#2108), and published as `opponentPit.entered`.
 *
 * **Confirmed entries only (#1728).** Reaching `TrkLoc.AproachingPits` is not
 * a pit entry by itself: at some tracks the racing line clips that zone (Oran
 * Park), and iRacing reports it on the way OUT of the pits too (#1212). The
 * pit-place tracker (`car-pit-place.ts`) confirms an entry at the pit-road
 * line, after 100 m in the zone, or at the stall. Its step runs directly before
 * this diff and hands its view in; a `null` view (its seed tick, a tick without
 * the surface array, or a throw in the step) is a tick with no entries.
 *
 * **Effective positions.** Ranks come from the canonical frozen order
 * (`calculateFrozenRacePositions`, threaded in by the translator, the
 * `diffOvertakes` slot) per `race-positions.md`. The class screen, the
 * class-space projection (#588) and the same-lap test are the shared
 * standings check (`resolveStanding` in `standings.ts`, #950), which
 * opponent-flags reads too: a readable class that differs from the player's
 * never qualifies, even while `isMultiClass` reads false for want of session
 * info (#1274's rule).
 *
 * **Open in a race, past the green, before the finish** (the `diffPitsOpen`
 * precedent): grid shuffles produce meaningless positions (#647), and the whole
 * field pits after the checkered. No replay term: a replay tick, a saved
 * replay included, never reaches this diff since #1324.
 *
 * **Each car is a unit** (#1559), run through the `runUnit` the translator hands
 * in: a car whose classification throws is left out of the tick, judged again
 * on the next one, and the rest of the field is still called.
 */
import type { SimEventName } from "@iracedeck/event-bus";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { type OpponentPitState, type OpponentStanding, stepOpponentPit } from "@iracedeck/race-model";

import { runUnitsDirectly, type UnitRunner } from "../tick-steps.js";
import type { CarPitPlaceTick } from "./car-pit-place.js";
import { carProgressThisTick, type ProgressReadings } from "./car-progress.js";
import { type PlayerStanding, resolvePlayerStanding, resolveStanding } from "./standings.js";
import type { EmitFn } from "./types.js";

/** The events {@link diffOpponentPit} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const OPPONENT_PIT_EVENTS = ["opponentPit.entered"] as const satisfies readonly SimEventName[];

/**
 * @param slice - The diff's own slice, `TranslatorState.opponentPit`
 * @param view - The pit-place tracker's view of this tick (`stepCarPitPlaces`); `null` = no arrivals this tick
 * @param sessionTime - `SessionTime` (s); anything but a finite number leaves the model's clock standing
 * @param confirmWaitS - The longest a pit entry takes to be confirmed (`pitEntryConfirmWaitS`): a car the player passed within it is not called
 * @param runUnit - Runs each car's part as a unit (#1559): the translator's step runner, so one car's throw costs that car only. Defaults to {@link runUnitsDirectly}, which catches nothing
 * @param readings - The live line-progress step's readings for THIS telemetry (#1742): the in-world screen and the same-lap test read them. `null` or omitted = none, and both read the plain sum through the same core (`carProgressThisTick`)
 */
export function diffOpponentPit(
  slice: OpponentPitState,
  view: CarPitPlaceTick | null,
  telemetry: TelemetryData,
  playerCarIdx: number,
  paceCars: ReadonlySet<number>,
  isRaceSession: boolean,
  preGreen: boolean,
  postRace: boolean,
  isMultiClass: boolean,
  frozenPositions: readonly number[],
  sessionTime: number | undefined,
  confirmWaitS: number,
  emit: EmitFn<(typeof OPPONENT_PIT_EVENTS)[number]>,
  runUnit: UnitRunner = runUnitsDirectly,
  readings: ProgressReadings | null = null,
): void {
  // The same for every car on a tick: resolved at most once, and only on a tick
  // with an entry. A throw leaves it for the next car to retry.
  let player: PlayerStanding | null = null;

  const standingOf = (carIdx: number): OpponentStanding | null => {
    // In the world when it has a race-progress reading this tick (#1742).
    if (carProgressThisTick(telemetry, carIdx, readings) === null) return null;

    player ??= resolvePlayerStanding(telemetry, frozenPositions, playerCarIdx, isMultiClass, readings);

    const standing = resolveStanding(telemetry, frozenPositions, player, playerCarIdx, carIdx, isMultiClass, readings);

    return { position: standing.carPos, placesAhead: standing.reason === null ? standing.placesAhead : null };
  };

  const calls = stepOpponentPit(
    slice,
    {
      sessionTime: typeof sessionTime === "number" && Number.isFinite(sessionTime) ? sessionTime : null,
      places: view,
      playerCarIdx,
      excluded: paceCars,
      isOpen: isRaceSession && !preGreen && !postRace,
      justPassedS: confirmWaitS,
      positions: frozenPositions,
      standingOf,
    },
    (unit) => runUnit(emit, unit),
  );

  for (const call of calls) {
    emit({ event: "opponentPit.entered", data: call.relation === "others" ? call : { ...call, isMultiClass } });
  }
}
