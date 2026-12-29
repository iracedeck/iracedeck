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

/** Where the group reads telemetry: the translator's, so every group stands for the same tick. */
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
 * A paused replay may deliver no tick at all, so the reading also follows what
 * the engine sends, and is taken afresh once iRacing has had its time to show
 * a speed (`REPLAY_SPEED_HOLD_MS`): a speed it ignored goes away then, with no
 * tick to say so.
 */
export function createReplayStateGroup({ latestTelemetry, onTick }: ReplayStateReads): StateGroupProvider<"replay"> {
  /** The tick {@link sampled} and `hasRace` were last read from. */
  let tick: TelemetryData | null = null;
  let sampled: ReplaySpeed | null = null;
  let reading: ReplayState = { speed: null, hasRace: null };

  const sample = (telemetry: TelemetryData | null): void => {
    sampled = telemetry && replaySpeedFromTelemetry(telemetry);
  };

  /** The reading now: the same object while nothing in it has changed. */
  const read = (): ReplayState => {
    const latest = latestTelemetry();
    let { hasRace } = reading;

    if (latest !== tick) {
      tick = latest;
      sample(latest);
      hasRace = readHasRace(readSessionInfo());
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
        const checkAfresh = (): void => {
          sample(engineReads().readTelemetry());
          check();
        };

        const ends = [
          onTick(check),
          subscribeReplayGate(check),
          onReplaySpeedChanged(() => {
            clearTimeout(lapse);
            lapse = setTimeout(checkAfresh, HOLD_LAPSED_MS);
            lapse.unref();
            checkAfresh();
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
