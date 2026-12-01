/**
 * The one holder of the sim's pause state (#1759).
 *
 * `SDKController` keeps the production instance and the scenario harness's
 * mock controller keeps one, so both run the same rule from the same place.
 * The rule itself stays in the pure functions of `telemetry-features.ts`
 * (`nextPauseState`); this class only sequences it over a held state and
 * reports each change as an edge, which its owner tells its pause listeners.
 */
import { initialPauseState, nextPauseState, type PauseState } from "./telemetry-features.js";
import type { TelemetryData } from "./types.js";

/** A change of the pause state: `paused` is the new value, `atMs` when it was decided. */
export interface PauseEdge {
  readonly paused: boolean;
  readonly atMs: number;
}

export class PauseStateTracker {
  private state: PauseState = initialPauseState();

  /**
   * Steps the rule with one poll's read, as `nextPauseState` does: the
   * telemetry it read, or null when the read returned nothing, and `live`
   * whether the poll's debounced replay state reads live. Out of the live
   * view the rule decides no pause and ends one (amended 2026-11-30). The
   * real controller steps on every poll of a connected SDK that reads, in the
   * one view that poll commits: after stepping its replay state with a fresh
   * read, and for a null one in the view as last committed, unless the exit
   * grace has since run out, in which case the poll commits the return to the
   * live view and steps with the last fresh read, as the first read back in
   * the view, so the threshold counts from the return (#1759 review). Always
   * before its `SessionTick` dedupe, before it re-delivers an older read for
   * a null one, and at the connect-time delivery. Returns the edge when the
   * state changed, else null. `nowMs` is the poll's wall time.
   */
  step(telemetry: TelemetryData | null, nowMs: number, live: boolean): PauseEdge | null {
    const wasPaused = this.state.paused;

    this.state = nextPauseState(this.state, telemetry, nowMs, live);

    return this.state.paused === wasPaused ? null : { paused: this.state.paused, atMs: nowMs };
  }

  /** The state as of the last step. Paused only ever changes on a step or a reset, never with the clock alone. */
  read(): PauseState {
    return this.state;
  }

  /**
   * Back to running with nothing read, which is what a lost connection means.
   * Returns the edge when that ended a pause, else null.
   */
  reset(nowMs: number = Date.now()): PauseEdge | null {
    const wasPaused = this.state.paused;

    this.state = wasPaused ? { ...initialPauseState(), sinceMs: nowMs } : initialPauseState();

    return wasPaused ? { paused: false, atMs: nowMs } : null;
  }
}
