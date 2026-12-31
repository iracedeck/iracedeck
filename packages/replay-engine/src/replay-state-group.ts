/**
 * The replay as every button reads it (#714): the neutral state's `replay`
 * group, filled from telemetry and from what the engine has just sent, so a
 * key shows a speed at the press rather than when iRacing reports it, and a
 * dial the lap a jump is headed for.
 */
import { type ReplayState, type StateGroupProvider, type StateSignal, UNKNOWN_REPLAY } from "@iracedeck/sim-contract";

import { getReplayGateRecord, subscribeReplayGate } from "./replay-command-gate.js";
import { recordStepSource } from "./replay-key-presses.js";
import { createReplayMomentReader, type ReplayMoment } from "./replay-moment.js";
import { type ReplayPlace, replayPlaceAt } from "./replay-place.js";
import { onReplaySearchChange } from "./replay-search-queue.js";
import { onReplaySpeedChanged, REPLAY_SPEED_HOLD_MS } from "./replay-speed-state.js";
import { createPausedFrameTrace } from "./replay-trace.js";

/** The ticks the group follows: the translator's. */
export interface ReplayStateReads {
  /** Calls `listener` after every tick. Returns what ends it. */
  onTick(listener: () => void): () => void;
}

/** When the replay can have changed, and all that was known of it then. */
export interface ReplaySignal extends StateSignal {
  moment(): ReplayMoment;
}

/** The `replay` group, whose signal another group that changes with the replay shares. */
export interface ReplayStateGroup extends StateGroupProvider<"replay"> {
  readonly signal: ReplaySignal;
}

/** How long after a send its hold has surely lapsed. */
const HOLD_LAPSED_MS = REPLAY_SPEED_HOLD_MS + 10;

/** How often a move on its way is looked at (ms): the replay it lands in may be paused, and then no tick tells. */
const FOLLOW_MS = 50;

/** Whether what a button shows can differ between the two. Live, a tick changes nothing of the replay. */
function hasNews(before: ReplayMoment, after: ReplayMoment): boolean {
  return (
    before.isOnScreen ||
    after.isOnScreen ||
    before.speed !== after.speed ||
    before.resumeSpeed !== after.resumeSpeed ||
    before.hasRace !== after.hasRace ||
    before.searchFor !== after.searchFor ||
    before.searchStepsLeft !== after.searchStepsLeft
  );
}

/**
 * The provider of the `replay` group. Its moment is a whole reading, replaced
 * only when a value in it differs, and it tells of a change only when there is
 * one to show: outside a replay the translator's own update brings the rest.
 *
 * A paused replay delivers no tick but the one that shows the pause, so nothing
 * is read from the last one: every reading takes the telemetry as it is now,
 * which costs nothing while iRacing has written none since. It also follows
 * what the engine sends. It looks again once iRacing has had its time to show
 * a speed (`REPLAY_SPEED_HOLD_MS`), since one it ignored goes away then, and
 * every {@link FOLLOW_MS} while a move is on its way or a press waits for one.
 *
 * Where the replay is stays as it was through a tick read mid-seek, which can't
 * say: a dial turned fast would blink otherwise.
 */
export function createReplayStateGroup({ onTick }: ReplayStateReads): ReplayStateGroup {
  const read = createReplayMomentReader();
  /** Where the replay was last seen to be, until it is left. */
  let lastPlace: ReplayPlace | null = null;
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

    if (!latest.isOnScreen) lastPlace = null;

    if (latest.position?.seeking || getReplayGateRecord().waiting !== null) checkSoon();

    return latest;
  };

  const placeOf = (at: ReplayMoment): Partial<ReplayPlace> => {
    if (!at.isOnScreen) return {};

    if (at.position !== null) lastPlace = replayPlaceAt(at, at.position, recordStepSource(at.telemetry), lastPlace);

    return lastPlace ?? {};
  };

  return {
    signal: {
      moment,
      onChange: (listener) => {
        const trace = createPausedFrameTrace();
        let told = moment();
        let lapse: NodeJS.Timeout | undefined;

        const check = (): void => {
          const latest = moment();
          const isNews = latest !== told && hasNews(told, latest);

          told = latest;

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
          },
        ];

        return () => {
          for (const end of ends) end();
        };
      },
    },
    capture: () => {
      const at = moment();

      return (): ReplayState => ({
        ...structuredClone(UNKNOWN_REPLAY),
        ...placeOf(at),
        isOnScreen: at.isOnScreen,
        speed: at.speed,
        hasRace: at.hasRace,
        resumeSpeed: at.resumeSpeed,
        search: at.searchFor && { for: at.searchFor, stepsLeft: at.searchStepsLeft },
      });
    },
  };
}
