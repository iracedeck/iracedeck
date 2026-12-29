import type { ReplayGateNotice, ReplayGateView } from "@iracedeck/replay-engine";
import { describe, expect, it, vi } from "vitest";

import { REPLAY_PROGRESS } from "./replay-progress.js";

const gate = vi.hoisted(() => ({
  view: { underWay: null, waiting: null } as ReplayGateView,
  tell: (_notice: ReplayGateNotice): void => {},
}));

vi.mock("@iracedeck/replay-engine", () => ({
  getReplayGateView: () => gate.view,
  subscribeReplayGate: (listener: (notice: ReplayGateNotice) => void) => {
    gate.tell = listener;

    return () => {
      gate.tell = () => {};
    };
  },
}));

const REST: ReplayGateView = { underWay: null, waiting: null };

describe("REPLAY_PROGRESS", () => {
  it("reads the gate's view of the key", () => {
    gate.view = REST;
    expect(REPLAY_PROGRESS.progressOf("key")).toEqual({ isWaiting: false, underWaySince: null });

    gate.view = { underWay: { since: 40, seen: false }, waiting: { since: 50 } };
    expect(REPLAY_PROGRESS.progressOf("key")).toEqual({ isWaiting: true, underWaySince: 40 });
  });

  it.each([
    ["gave-up", "ceiling", true],
    ["gave-up", "replay-left", false],
    ["gave-up", "disconnected", false],
    ["completed", "read-back", false],
    ["superseded", "replaced", false],
    ["gave-up", "off-target", true],
  ])("says of an end that is %s for %s that it failed: %s", (kind, reason, hasFailed) => {
    const listener = vi.fn();
    const stop = REPLAY_PROGRESS.onProgress(listener);
    const ended = [{ fact: "underWay", class: kind, reason }] as unknown as ReplayGateNotice["ended"];

    gate.tell({ origin: "key", view: REST, ended });
    expect(listener).toHaveBeenCalledExactlyOnceWith({
      contextId: "key",
      progress: { isWaiting: false, underWaySince: null },
      hasFailed,
    });

    stop();
    gate.tell({ origin: "key", view: REST, ended });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("says it failed when one end of several is a failure", () => {
    const listener = vi.fn();
    const stop = REPLAY_PROGRESS.onProgress(listener);

    gate.tell({
      origin: "key",
      view: REST,
      ended: [
        { fact: "underWay", class: "gave-up", reason: "replay-left" },
        { fact: "waiting", class: "gave-up", reason: "off-target" },
      ],
    });
    stop();

    expect(listener).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ hasFailed: true }));
  });
});
