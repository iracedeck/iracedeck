/**
 * The replay as every button reads it (#714): the neutral state's `replay`
 * group, filled from telemetry and from what the engine has just sent, so a
 * key shows a speed at the press rather than when iRacing reports it.
 */
import { replaySpeedFromTelemetry, type TelemetryData } from "@iracedeck/iracing-sdk";
import type { ReplayState, StateGroupProvider } from "@iracedeck/sim-contract";

import { now } from "./engine-clock.js";
import { isRaceStartUnavailable, lastListedSessionNum } from "./green-flag-target.js";
import { readSessionInfo } from "./lap-press.js";
import { subscribeReplayGate } from "./replay-command-gate.js";
import { engineReads } from "./replay-engine-env.js";
import { type ReplaySpeed, speedMultiplier } from "./replay-jump-speed.js";
import { onReplaySpeedChanged, REPLAY_SPEED_HOLD_MS } from "./replay-speed-state.js";
import { shownReplaySpeed } from "./replay-speed-view.js";

/** The ticks the group follows: the translator's. */
export interface ReplayStateReads {
  /** The latest tick, another object each time, or null with no sim. */
  latestTelemetry(): TelemetryData | null;
  /** Calls `listener` after every tick. Returns what ends it. */
  onTick(listener: () => void): () => void;
}

/** How long after a send its hold has surely lapsed. */
const HOLD_LAPSED_MS = REPLAY_SPEED_HOLD_MS + 10;

/** Whether the event has a race, or null with no session listed. */
function readHasRace(sessionInfo: unknown): boolean | null {
  return lastListedSessionNum(sessionInfo) === null ? null : !isRaceStartUnavailable(sessionInfo);
}

/**
 * The provider of the `replay` group. It keeps one reading, replaced only when
 * a value in it differs, and tells of a change only then: a replay under way
 * ticks 60 times a second and says the same.
 *
 * A paused replay delivers no tick but the one that shows the pause, so the
 * speed is never read from the last one: every reading takes the telemetry as it is now, which costs
 * nothing while iRacing has written none since. It also follows what the
 * engine sends, and is taken again once iRacing has had its time to show a
 * speed (`REPLAY_SPEED_HOLD_MS`): a speed it ignored goes away then, with no
 * tick to say so. Whether there is a race changes with the session, so that
 * waits for a tick.
 */
export function createReplayStateGroup({ latestTelemetry, onTick }: ReplayStateReads): StateGroupProvider<"replay"> {
  /** The tick `hasRace` was last read at. */
  let tick: TelemetryData | null = null;
  /** The telemetry {@link sampled} was last read from. */
  let telemetry: TelemetryData | null = null;
  let sampled: ReplaySpeed | null = null;
  let reading: ReplayState = { speed: null, hasRace: null };

  /** The reading now: the same object while nothing in it has changed. */
  const read = (): ReplayState => {
    const latest = latestTelemetry();
    const fresh = engineReads().readTelemetry();
    let { hasRace } = reading;

    if (latest !== tick) {
      tick = latest;
      hasRace = readHasRace(readSessionInfo());
    }

    if (fresh !== telemetry) {
      telemetry = fresh;
      sampled = fresh && replaySpeedFromTelemetry(fresh);
    }

    const shown = shownReplaySpeed(sampled, now());
    // With nothing sent and nothing reported, "paused" would be a guess.
    const speed = sampled === null && shown.speed === 0 ? null : speedMultiplier(shown);

    if (speed !== reading.speed || hasRace !== reading.hasRace) reading = { speed, hasRace };

    return reading;
  };

  return {
    signal: {
      moment: read,
      onChange: (listener) => {
        let told = read();
        let lapse: NodeJS.Timeout | undefined;

        const check = (): void => {
          const latest = read();

          if (latest === told) return;

          told = latest;
          listener();
        };

        const checkOnceLapsed = (): void => {
          clearTimeout(lapse);
          lapse = setTimeout(check, HOLD_LAPSED_MS);
          lapse.unref();
        };

        // For a speed sent just before.
        checkOnceLapsed();

        const ends = [
          onTick(check),
          subscribeReplayGate(check),
          onReplaySpeedChanged(() => {
            checkOnceLapsed();
            check();
          }),
          () => clearTimeout(lapse),
        ];

        return () => {
          for (const end of ends) end();
        };
      },
    },
    capture: () => {
      const captured = read();

      return () => ({ ...captured });
    },
  };
}
