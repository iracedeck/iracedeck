/**
 * What a dial sends (#714), over the gate's own fake replay. How a turn is
 * planned is `replay-frame-move.test.ts`'s and `replay-record-step.test.ts`'s,
 * and how searches are paced `replay-search-queue.test.ts`'s.
 */
import { getReplaySessionStore, isReplaySessionStoreInitialized } from "@iracedeck/replay-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getReplayGateView, pressReplayCommand } from "./replay-command-gate.js";
import { fakeReplay, type FakeReplay, type FakeReplayOptions } from "./replay-command-gate.test-support.js";
import { pressReplay } from "./replay-dial-turns.js";
import { resetEngine } from "./replay-engine-reset.test-support.js";
import type { ReplaySpeed } from "./replay-jump-speed.js";
import { pressReplaySpeed, type ReplayKeyCommand } from "./replay-key-presses.js";
import { recordSource, sessionsAt } from "./replay-place.test-support.js";
import { pendingReplaySearch } from "./replay-search-queue.js";
import { rememberedSpeed } from "./replay-speed-state.js";

vi.mock("@iracedeck/replay-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/replay-store")>()),
  isReplaySessionStoreInitialized: vi.fn(),
  getReplaySessionStore: vi.fn(),
}));

const FROM = 100_000;
const speed = (value: number, slowMotion = false): ReplaySpeed => ({ speed: value, slowMotion });
const turn = (steps = 1) => ({ origin: "dial-1", isDial: true, repeat: true, steps });
const button = { origin: "dial-1", isDial: true };

let sim: FakeReplay;
let isInReplay: boolean;

function playing(options: FakeReplayOptions = {}): void {
  sim = fakeReplay({ frame: FROM, ...options });
  resetEngine({
    replay: () => sim.replay,
    readTelemetry: () => sim.telemetry(),
    inReplay: () => isInReplay,
    connected: () => true,
    now: () => Date.now(),
    controller: {
      getSessionInfo: () => null,
      getReplayState: () => ({
        inReplay: isInReplay,
        cursorFrame: isInReplay ? sim.frame() : null,
        frame: sim.frame(),
      }),
    } as never,
  });
}

/** Has the record hold sessions that start at `frames`, or nothing at all. */
function recorded(frames: number[] | null): void {
  vi.mocked(isReplaySessionStoreInitialized).mockReturnValue(frames !== null);
  vi.mocked(getReplaySessionStore).mockReturnValue(recordSource(null, frames && sessionsAt(frames)).store!);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  isInReplay = true;
  recorded(null);
  playing();
});

afterEach(() => {
  resetEngine();
  vi.useRealTimers();
});

describe("a dial turned through frames", () => {
  it.each<[ReplayKeyCommand, number, string]>([
    ["frame-forward", 1, "nextFrame"],
    ["frame-backward", 1, "prevFrame"],
    ["frame-forward", 7, `setPlayPosition ${FROM + 7}`],
    ["frame-backward", 7, `setPlayPosition ${FROM - 7}`],
  ])("%s of %i sends %s, as one move", async (command, steps, sent) => {
    expect(await pressReplay(command, turn(steps))).toEqual({ kind: "sent", ok: true });
    expect(sim.calls).toHaveLength(1);
    expect(sim.calls[0]).toContain(sent.split(" ")[0]);
    expect(sim.calls[0]).toContain(sent.split(" ")[1] ?? "");
  });

  it("goes on from where the turn before is headed, and never steps into its jump", async () => {
    await pressReplay("frame-forward", turn(400));
    await pressReplay("frame-forward", turn());

    vi.advanceTimersByTime(5_000);
    expect(sim.frame()).toBe(FROM + 401);
    expect(sim.thrown).toBe(0);
  });

  it("pauses a playing replay first, which then resumes as fast as it played", async () => {
    playing({ speed: speed(4) });
    pressReplaySpeed(4, button);
    await pressReplay("frame-forward", turn(20));

    expect(sim.calls.slice(-2)[0]).toBe("pause");
    expect(rememberedSpeed()).toEqual(speed(4));
  });

  it("leaves a pause that has to wait for a search in its place, so the replay ends paused", async () => {
    playing({ speed: speed(1), searches: { nextLap: (from) => from + 5_000 } });
    pressReplayCommand({ kind: "search", search: "nextLap" }, { by: "lap" });
    vi.advanceTimersByTime(50);

    expect(await pressReplay("frame-forward", turn())).toEqual({ kind: "held" });
    expect(await pressReplay("frame-forward", turn())).toEqual({ kind: "held" });

    vi.advanceTimersByTime(5_000);
    expect(sim.calls).toEqual(["nextLap", "pause"]);
  });

  it("moves nothing when the pause is refused", async () => {
    playing({ speed: speed(1) });
    vi.mocked(sim.replay.pause).mockReturnValue(false);

    expect(await pressReplay("frame-forward", turn(20))).toEqual({ kind: "sent", ok: false });
    expect(sim.replay.setPlayPosition).not.toHaveBeenCalled();
  });

  it("sends nothing where the replay's position isn't known", async () => {
    sim.leave();

    expect(await pressReplay("frame-forward", turn())).toMatchObject({ kind: "not-sent" });
    expect(sim.calls).toEqual([]);
  });

  it("puts nothing under the dial's own token, so a spin never shows as working", async () => {
    await pressReplay("frame-forward", turn(400));

    expect(getReplayGateView("dial-1").underWay).toBeFalsy();
  });
});

describe("a dial turned through the record", () => {
  it("jumps as many sessions on as it turned, in one jump", async () => {
    recorded([0, 90_000, 200_000, 300_000, 400_000]);

    expect(await pressReplay("next-session", turn(2))).toEqual({ kind: "sent", ok: true });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(sim.replay.setPlayPosition).toHaveBeenCalledTimes(1);
    // Its landing is two seconds after the recorded start.
    expect(sim.frame()).toBe(300_120);
    expect(sim.replay.nextSession).not.toHaveBeenCalled();
  });

  it("stops at the last it can say, and drops the rest", async () => {
    recorded([0, 90_000, 200_000]);
    await pressReplay("prev-session", turn(9));
    await vi.advanceTimersByTimeAsync(5_000);

    expect(sim.frame()).toBe(120);
  });

  it.each<[ReplayKeyCommand, string, number]>([
    ["next-lap", "lap", 3],
    ["prev-lap", "lap", -3],
    ["next-session", "session", 3],
    ["prev-session", "session", -3],
  ])("leaves %s to iRacing's search with no record", async (command, target, count) => {
    expect(await pressReplay(command, turn(3))).toEqual({ kind: "held" });
    expect(pendingReplaySearch()).toMatchObject({ target, origin: "dial-1" });
    expect(Math.sign(pendingReplaySearch()!.count)).toBe(Math.sign(count));
  });

  it("adds a further turn to the search, and asks the record no more", async () => {
    playing({ searches: { nextLap: (from) => from + 5_000 }, minSeekMs: 2_000 });
    await pressReplay("next-lap", turn(2));

    const before = pendingReplaySearch()!.count;

    recorded([0, 90_000, 200_000]);
    await pressReplay("next-lap", turn(3));

    expect(pendingReplaySearch()).toMatchObject({ target: "lap", count: before + 3 });
  });

  it("sends nothing from the car", async () => {
    isInReplay = false;
    sim.leave();

    expect(await pressReplay("next-lap", turn())).toMatchObject({ kind: "not-sent" });
    expect(sim.calls).toEqual([]);
  });
});

describe("a dial turned through incidents", () => {
  it.each<[ReplayKeyCommand, 1 | -1]>([
    ["next-incident", 1],
    ["prev-incident", -1],
  ])("%s always goes to iRacing's search", async (command, sign) => {
    expect(await pressReplay(command, turn(4))).toEqual({ kind: "held" });
    expect(pendingReplaySearch()).toMatchObject({ target: "incident" });
    expect(Math.sign(pendingReplaySearch()!.count)).toBe(sign);
  });
});

describe("a dial that sets a speed", () => {
  it("has its Play / Pause resume at it, where a key's speed is only the replay's", async () => {
    pressReplaySpeed(-0.25, turn());
    expect(rememberedSpeed()).toEqual(speed(-4, true));

    pressReplaySpeed(8, { origin: "key-1" });
    expect(rememberedSpeed()).toEqual(speed(-4, true));
  });

  it("turns a playing replay round", async () => {
    playing({ speed: speed(2, true) });
    await pressReplay("reverse", button);

    expect(sim.calls).toEqual(["setPlaySpeed -2 true"]);
  });

  it("leaves a paused replay paused, and turns round what it resumes at", async () => {
    await pressReplay("reverse", button);

    expect(sim.calls).toEqual([]);
    expect(rememberedSpeed()).toEqual(speed(-1));
  });
});

describe("any other press", () => {
  it("of a dial's button is a key's", async () => {
    await pressReplay("frame-forward", { ...button, steps: 5 });

    expect(sim.calls).toEqual(["nextFrame"]);
  });

  it("of a held key steps once each time", async () => {
    await pressReplay("frame-forward", { origin: "key-1", repeat: true, steps: 5 });

    expect(sim.calls).toEqual(["nextFrame"]);
  });

  it("waits behind a jump as before", async () => {
    playing({ speed: speed(1) });
    pressReplayCommand({ kind: "jump", frame: 900_000 }, { by: "marker" });

    expect(await pressReplay("fast-forward", button)).toEqual({ kind: "held" });
  });
});
