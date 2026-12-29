/**
 * How far each key's or dial's replay command has come (#714), from the replay
 * command gate's view of it (#1430), the one judge of when a jump or a search
 * has landed.
 */
import {
  getReplayGateView,
  type ReplayGateEndReason,
  type ReplayGateFactEnd,
  type ReplayGateView,
  subscribeReplayGate,
} from "@iracedeck/replay-engine";
import type { CommandProgress, SimCommander } from "@iracedeck/sim-contract";

const progressIn = ({ waiting, underWay }: ReplayGateView): CommandProgress => ({
  isWaiting: waiting !== null,
  underWaySince: underWay?.since ?? null,
});

/**
 * Leaving the replay or losing the sim says the press stopped mattering, not
 * that it failed: Jump to Live ends its own search by leaving the replay.
 */
const NO_LONGER_MATTERS: ReadonlySet<ReplayGateEndReason> = new Set(["replay-left", "disconnected"]);

const isFailure = (end: ReplayGateFactEnd): boolean => end.class === "gave-up" && !NO_LONGER_MATTERS.has(end.reason);

export const REPLAY_PROGRESS: Pick<SimCommander, "progressOf" | "onProgress"> = {
  progressOf: (contextId) => progressIn(getReplayGateView(contextId)),
  onProgress: (listener) =>
    subscribeReplayGate(({ origin, view, ended }) =>
      listener({ contextId: origin, progress: progressIn(view), hasFailed: ended.some(isFailure) }),
    ),
};
