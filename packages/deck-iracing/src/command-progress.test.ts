import type { ReplayGateNotice, ReplayGateView, subscribeCameraSwitchWaits } from "@iracedeck/replay-engine";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { COMMAND_PROGRESS, reportFailedPress } from "./command-progress.js";

type WaitListener = Parameters<typeof subscribeCameraSwitchWaits>[0];

const gate = vi.hoisted(() => ({
  view: { underWay: null, waiting: null } as ReplayGateView,
  tell: (_notice: ReplayGateNotice): void => {},
}));

const camera = vi.hoisted(() => ({
  waitingFor: null as string | null,
  tell: ((_notice) => {}) as WaitListener,
}));

vi.mock("@iracedeck/replay-engine", () => ({
  isCameraSwitchWaitingFor: (origin: string) => camera.waitingFor === origin,
  subscribeCameraSwitchWaits: (listener: WaitListener) => {
    camera.tell = listener;

    return () => {
      camera.tell = () => {};
    };
  },
  getReplayGateView: () => gate.view,
  subscribeReplayGate: (listener: (notice: ReplayGateNotice) => void) => {
    gate.tell = listener;

    return () => {
      gate.tell = () => {};
    };
  },
}));

const REST: ReplayGateView = { underWay: null, waiting: null };

beforeEach(() => {
  gate.view = REST;
  camera.waitingFor = null;
});

describe("COMMAND_PROGRESS", () => {
  it("counts a camera switch that waits, and tells how it ends", () => {
    const listener = vi.fn();
    const stop = COMMAND_PROGRESS.onProgress(listener);

    camera.waitingFor = "key";
    camera.tell({ origin: "key", isWaiting: true, hasGivenUp: false });
    expect(listener).toHaveBeenLastCalledWith({
      contextId: "key",
      progress: { isWaiting: true, underWaySince: null },
      hasFailed: false,
    });
    expect(COMMAND_PROGRESS.progressOf("other").isWaiting).toBe(false);

    camera.waitingFor = null;
    camera.tell({ origin: "key", isWaiting: false, hasGivenUp: true });
    expect(listener).toHaveBeenLastCalledWith({
      contextId: "key",
      progress: { isWaiting: false, underWaySince: null },
      hasFailed: true,
    });

    stop();
    camera.tell({ origin: "key", isWaiting: true, hasGivenUp: false });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("tells a press that came to nothing, with what the key does otherwise", () => {
    const listener = vi.fn();
    const stop = COMMAND_PROGRESS.onProgress(listener);

    gate.view = { underWay: { since: 40, seen: false }, waiting: null };
    reportFailedPress("key");
    stop();
    reportFailedPress("key");

    expect(listener).toHaveBeenCalledExactlyOnceWith({
      contextId: "key",
      progress: { isWaiting: false, underWaySince: 40 },
      hasFailed: true,
    });
  });

  it("reads the gate's view of the key", () => {
    gate.view = REST;
    expect(COMMAND_PROGRESS.progressOf("key")).toEqual({ isWaiting: false, underWaySince: null });

    gate.view = { underWay: { since: 40, seen: false }, waiting: { since: 50 } };
    expect(COMMAND_PROGRESS.progressOf("key")).toEqual({ isWaiting: true, underWaySince: 40 });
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
    const stop = COMMAND_PROGRESS.onProgress(listener);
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
    const stop = COMMAND_PROGRESS.onProgress(listener);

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
