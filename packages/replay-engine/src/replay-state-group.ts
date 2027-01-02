/**
 * The replay as every button reads it (#714): the neutral state's `replay`
 * group, filled from telemetry and from what the engine has just sent, so a
 * key shows a speed at the press rather than when iRacing reports it, and a
 * dial the lap a jump is headed for.
 */
import { type ReplayState, type StateGroupProvider, type StateSignal, UNKNOWN_REPLAY } from "@iracedeck/sim-contract";

import { getReplayGateRecord, subscribeReplayGate } from "./replay-command-gate.js";
import { recordStepSource } from "./replay-key-presses.js";
import { onMarkersChange } from "./replay-marker-presses.js";
import { markersState } from "./replay-markers-view.js";
import { createReplayMomentReader, isMidSeek, isMoving, isPausedReplay, type ReplayMoment } from "./replay-moment.js";
import { type ReplayPlace, replayPlaceAt } from "./replay-place.js";
import { onReplaySearchChange } from "./replay-search-queue.js";
import { onReplaySpeedChanged, REPLAY_SPEED_HOLD_MS } from "./replay-speed-state.js";
import { createPausedFrameTrace } from "./replay-trace.js";

/** The ticks the group follows: the translator's. */
export interface ReplayStateReads {
  /** Calls `listener` after every tick. Returns what ends it. */
  onTick(listener: () => void): () => void;
}

/** When the replay can have changed, and the reading of it then, without the record of its laps and sessions. */
export interface ReplaySignal extends StateSignal {
  moment(): ReplayMoment;
}

/** The `replay` group, whose signal another group that changes with the replay shares. */
export interface ReplayStateGroup extends StateGroupProvider<"replay"> {
  readonly signal: ReplaySignal;
}

/** How long after a send its hold has surely lapsed. */
const HOLD_LAPSED_MS = REPLAY_SPEED_HOLD_MS + 10;

/** How often a paused replay and a move on its way are looked at (ms): no tick tells of either. */
const FOLLOW_MS = 50;

/**
 * Whether what a button shows can differ between the two. Not asked of what
 * moves with the live end of the recording, such as how far a marker is: the
 * translator's own update brings that.
 */
function hasNews(before: ReplayMoment, after: ReplayMoment): boolean {
  return (
    before.isOnScreen ||
    after.isOnScreen ||
    before.speed !== after.speed ||
    before.resumeSpeed !== after.resumeSpeed ||
    before.hasRace !== after.hasRace ||
    before.searchFor !== after.searchFor ||
    before.searchStepsLeft !== after.searchStepsLeft ||
    before.markers?.markers !== after.markers?.markers
  );
}

/**
 * The provider of the `replay` group. Its moment is a whole reading, replaced
 * only when a value in it differs, and it tells of a change only when there is
 * one to show: outside a replay the translator's own update brings the rest.
 *
 * A paused replay delivers no tick but the one that shows the pause, and still
 * its frame moves with a step and its camera with a switch, so nothing is read
 * from the last tick: every reading takes the telemetry as it is now, which
 * costs nothing while iRacing has written none since. It looks every
 * {@link FOLLOW_MS} while the replay is paused, a move is on its way or a press
 * waits for one, and once iRacing has had its time to show a speed
 * (`REPLAY_SPEED_HOLD_MS`), since one it ignored goes away then.
 *
 * Where the replay is stays as it was through a tick read mid-seek, which can't
 * say: a dial turned fast would blink otherwise.
 */
export function createReplayStateGroup({ onTick }: ReplayStateReads): ReplayStateGroup {
  const read = createReplayMomentReader();
  const trace = createPausedFrameTrace();
  /** Where the replay was when it was last asked for, until it is known to be elsewhere. */
  let last: { readonly place: ReplayPlace; readonly at: ReplayMoment } | null = null;
  /** How many states were taken, and up to which of them `last` speaks: one read late must not put back what has gone since. */
  let captures = 0;
  let spokenFor = 0;
  const forget = (): void => {
    last = null;
    spokenFor = captures;
  };
  /** How many listen, and what looks again soon for them. */
  let checks: readonly (() => void)[] = [];
  let follow: NodeJS.Timeout | undefined;

  const checkSoon = (): void => {
    if (follow !== undefined || checks.length === 0) return;

    follow = setTimeout(() => {
      follow = undefined;

      for (const check of checks) check();
    }, FOLLOW_MS);
    follow.unref();
  };

  const moment = (): ReplayMoment => {
    const latest = read();

    if (!latest.isOnScreen) forget();

    if (isPausedReplay(latest) || isMoving(latest) || getReplayGateRecord().waiting !== null) checkSoon();

    return latest;
  };

  /** Where the replay was at `at`, `before` standing in for what a reading mid-seek can't say. */
  const placeOf = (at: ReplayMoment, before: typeof last, order: number): Partial<ReplayPlace> => {
    if (!at.isOnScreen) return {};

    if (at.position === null) return before?.place ?? {};

    const place = replayPlaceAt(at, at.position, recordStepSource(at.telemetry), before?.place);

    if (order > spokenFor) {
      last = { place, at };
      spokenFor = order;
    }

    return place;
  };

  return {
    signal: {
      moment,
      onChange: (listener) => {
        let told = moment();
        let lapse: NodeJS.Timeout | undefined;

        const check = (): void => {
          const latest = moment();
          const isNews = latest !== told && hasNews(told, latest);

          told = latest;

          // It has arrived somewhere nobody asked for yet, so what was said before is no longer near.
          if (last !== null && last.at !== latest && !isMidSeek(latest) && !isMoving(latest)) forget();

          if (isNews) listener();
        };

        const checkOnceLapsed = (): void => {
          clearTimeout(lapse);
          lapse = setTimeout(check, HOLD_LAPSED_MS);
          lapse.unref();
        };

        checks = [...checks, check];
        // For a speed sent just before, and a move.
        checkOnceLapsed();
        moment();

        const ends = [
          onTick(() => {
            trace(moment());
            check();
          }),
          subscribeReplayGate(check),
          onReplaySearchChange(check),
          onMarkersChange(check),
          onReplaySpeedChanged(() => {
            checkOnceLapsed();
            check();
          }),
          () => clearTimeout(lapse),
          () => {
            checks = checks.filter((other) => other !== check);

            if (checks.length > 0) return;

            clearTimeout(follow);
            follow = undefined;
            // Nobody looks from now on, so the replay may be left and another opened unseen.
            forget();
          },
        ];

        return () => {
          for (const end of ends) end();
        };
      },
    },
    capture: () => {
      const at = moment();
      const before = last;
      const order = ++captures;

      return (): ReplayState => ({
        ...structuredClone(UNKNOWN_REPLAY),
        ...placeOf(at, before, order),
        isOnScreen: at.isOnScreen,
        speed: at.speed,
        hasRace: at.hasRace,
        resumeSpeed: at.resumeSpeed,
        search: at.searchFor && { for: at.searchFor, stepsLeft: at.searchStepsLeft },
        markers: at.markers && markersState(at.markers),
      });
    },
  };
}
