/**
 * How far each key's or dial's command has come (#714), from the two places in
 * the replay engine where one can wait or take a while: the replay command
 * gate (#1430), the one judge of when a jump or a search has landed, and the
 * camera-switch waiter (#1467). A sender adds what neither of them knows, that
 * a press came to nothing ({@link reportFailedPress}).
 */
import {
  getReplayGateView,
  isCameraSwitchWaitingFor,
  type ReplayGateEndReason,
  type ReplayGateFactEnd,
  subscribeCameraSwitchWaits,
  subscribeReplayGate,
} from "@iracedeck/replay-engine";
import type { ProgressChange, SimCommander } from "@iracedeck/sim-contract";

/**
 * Leaving the replay or losing the sim says the press stopped mattering, not
 * that it failed: Jump to Live ends its own search by leaving the replay.
 */
const NO_LONGER_MATTERS: ReadonlySet<ReplayGateEndReason> = new Set(["replay-left", "disconnected"]);

const isFailure = (end: ReplayGateFactEnd): boolean => end.class === "gave-up" && !NO_LONGER_MATTERS.has(end.reason);

const failedPressListeners = new Set<(change: ProgressChange) => void>();

export const COMMAND_PROGRESS: Pick<SimCommander, "progressOf" | "onProgress"> = {
  progressOf: (contextId) => {
    const { waiting, underWay } = getReplayGateView(contextId);

    return {
      isWaiting: waiting !== null || isCameraSwitchWaitingFor(contextId),
      underWaySince: underWay?.since ?? null,
    };
  },
  onProgress: (listener) => {
    const tell = (contextId: string, hasFailed: boolean): void =>
      listener({ contextId, progress: COMMAND_PROGRESS.progressOf(contextId), hasFailed });
    const stops = [
      subscribeReplayGate(({ origin, ended }) => tell(origin, ended.some(isFailure))),
      subscribeCameraSwitchWaits(({ origin, hasGivenUp }) => tell(origin, hasGivenUp)),
    ];

    failedPressListeners.add(listener);

    return () => {
      failedPressListeners.delete(listener);

      for (const stop of stops) stop();
    };
  },
};

/** Says that a press of that key or dial came to nothing, for one the replay engine keeps no trace of. */
export function reportFailedPress(contextId: string): void {
  const change = { contextId, progress: COMMAND_PROGRESS.progressOf(contextId), hasFailed: true };

  for (const listener of failedPressListeners) listener(change);
}
