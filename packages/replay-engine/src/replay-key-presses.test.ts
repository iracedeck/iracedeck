/**
 * One press of each replay command (#714), over the gate's own fake replay.
 * What a lap or session step finds in the record is `replay-record-step.test.ts`'s,
 * and how long it waits for a search `replay-record-walk.test.ts`'s.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pressReplayCommand } from "./replay-command-gate.js";
import { fakeReplay, type FakeReplay, type FakeReplayOptions } from "./replay-command-gate.test-support.js";
import { resetEngine } from "./replay-engine-reset.test-support.js";
import type { ReplaySpeed } from "./replay-jump-speed.js";
import { pressReplayKey, pressReplaySpeed, recordStepSource, type ReplayKeyCommand } from "./replay-key-presses.js";

const speed = (value: number, slowMotion = false): ReplaySpeed => ({ speed: value, slowMotion });
const by = { origin: "key-1" };

let sim: FakeReplay;
const leftForLive = vi.fn();

function playing(options: FakeReplayOptions, inReplay = true): void {
  sim = fakeReplay(options);
  resetEngine({
    replay: () => sim.replay,
    readTelemetry: () => sim.telemetry(),
    inReplay: () => inReplay,
    connected: () => true,
    now: () => Date.now(),
    leftForLive,
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  vi.clearAllMocks();
});

afterEach(() => {
  resetEngine();
  vi.useRealTimers();
});

describe("a press that changes the speed", () => {
  it.each<[ReplayKeyCommand, ReplaySpeed, string]>([
    ["play-pause", speed(0), "play"],
    ["play-pause", speed(-4), "pause"],
    ["play-backward", speed(0), "setPlaySpeed -1 false"],
    ["play-backward", speed(1), "pause"],
    ["stop", speed(8), "pause"],
    ["fast-forward", speed(1), "setPlaySpeed 2 false"],
    ["fast-forward", speed(4), "setPlaySpeed 5 false"],
    ["fast-forward", speed(4, true), "setPlaySpeed 2 false"],
    ["rewind", speed(4), "setPlaySpeed -2 false"],
    ["rewind", speed(-16), "setPlaySpeed -16 false"],
    ["slow-motion", speed(1), "setPlaySpeed 2 true"],
    ["slow-motion", speed(4, true), "setPlaySpeed 5 true"],
    ["slow-motion-rewind", speed(-4, true), "setPlaySpeed -5 true"],
    ["speed-increase", speed(0), "play"],
    ["speed-increase", speed(3, true), "setPlaySpeed 2 true"],
    ["speed-increase", speed(2, true), "setPlaySpeed 1 false"],
    ["speed-increase", speed(-2), "setPlaySpeed -3 false"],
    ["speed-decrease", speed(0), "setPlaySpeed 2 true"],
    ["speed-decrease", speed(-1), "setPlaySpeed -2 true"],
    ["speed-decrease", speed(2), "setPlaySpeed 1 false"],
  ])("%s from %j sends %s", async (command, from, sent) => {
    playing({ speed: from });

    expect(await pressReplayKey(command, by)).toEqual({ kind: "sent", ok: true });
    expect(sim.calls).toEqual([sent]);
  });

  it("steps as far as asked, no further than 16x", async () => {
    playing({ speed: speed(4) });
    await pressReplayKey("fast-forward", { ...by, steps: 4 });
    await pressReplayKey("fast-forward", { ...by, steps: 20 });

    expect(sim.calls).toEqual(["setPlaySpeed 8 false", "setPlaySpeed 16 false"]);
  });

  // iRacing's own bar reaches 1/17x, one slower than it takes by command.
  it("never speeds a slower motion up", async () => {
    playing({ speed: speed(17, true) });
    await pressReplayKey("slow-motion", by);

    expect(sim.calls).toEqual(["setPlaySpeed 17 true"]);
  });

  it.each<[ReplayKeyCommand, ReplaySpeed, string]>([
    ["speed-increase", speed(16), "16x"],
    ["speed-decrease", speed(16, true), "1/16x"],
  ])("%s at the end of the ladder sends nothing", async (command, from, at) => {
    playing({ speed: from });

    expect(await pressReplayKey(command, by)).toEqual({ kind: "not-sent", reason: `already at ${at}` });
    expect(sim.calls).toEqual([]);
  });

  it("goes on from a speed just sent that telemetry does not show yet", async () => {
    playing({ speed: speed(1), speedLagMs: 100 });
    await pressReplayKey("fast-forward", by);
    await pressReplayKey("fast-forward", by);

    expect(sim.calls).toEqual(["setPlaySpeed 2 false", "setPlaySpeed 3 false"]);
  });

  it("behind a jump waits, and is nothing sent into it", async () => {
    playing({ speed: speed(1) });
    pressReplayCommand({ kind: "jump", frame: 900_000 }, { by: "marker" });

    expect(await pressReplayKey("fast-forward", by)).toEqual({ kind: "held" });
    expect(sim.thrown).toBe(0);
  });
});

describe("a press of Set Speed", () => {
  it.each([
    [4, "setPlaySpeed 4 false"],
    [-0.25, "setPlaySpeed -4 true"],
    [0, "pause"],
  ])("at %s sends %s", (multiplier, sent) => {
    playing({ speed: speed(1) });

    expect(pressReplaySpeed(multiplier, by)).toEqual({ kind: "sent", ok: true });
    expect(sim.calls).toEqual([sent]);
  });
});

describe("a press that moves the replay", () => {
  it.each<[ReplayKeyCommand, string]>([
    ["frame-forward", "nextFrame"],
    ["frame-backward", "prevFrame"],
    ["jump-to-beginning", "goToStart"],
    ["jump-to-live", "goToEnd"],
    ["next-incident", "nextIncident"],
    ["prev-incident", "prevIncident"],
  ])("%s sends %s", async (command, sent) => {
    playing({ speed: speed(0) });
    await pressReplayKey(command, by);

    expect(sim.calls).toEqual([sent]);
  });

  it("only a jump to live that went out leaves the replay for the car", async () => {
    playing({ speed: speed(0) });
    await pressReplayKey("jump-to-beginning", by);
    expect(leftForLive).not.toHaveBeenCalled();

    playing({ speed: speed(0) });
    vi.mocked(sim.replay.goToEnd).mockReturnValue(false);
    await pressReplayKey("jump-to-live", by);
    expect(leftForLive).not.toHaveBeenCalled();

    playing({ speed: speed(0) });
    await pressReplayKey("jump-to-live", by);
    expect(leftForLive).toHaveBeenCalledTimes(1);
  });

  it("a lap step from the car sends nothing", async () => {
    playing({ speed: speed(0) }, false);

    expect(await pressReplayKey("next-lap", by)).toEqual({ kind: "not-sent", reason: "not in a replay" });
    expect(sim.calls).toEqual([]);
  });

  it("a lap step with no record is iRacing's own search", async () => {
    sim = fakeReplay({ speed: speed(0) });
    resetEngine({
      replay: () => sim.replay,
      readTelemetry: () => sim.telemetry(),
      now: () => Date.now(),
      controller: {
        getReplayState: () => ({ inReplay: true, cursorFrame: 100_000 }),
        getSessionInfo: () => null,
        getConnectionStatus: () => true,
        noteReplaySeekHold: () => {},
      } as never,
    });

    expect(await pressReplayKey("next-lap", by)).toEqual({ kind: "sent", ok: true });
    expect(sim.calls).toEqual(["nextLap"]);
  });
});

it("a record step reads no store, scope or session where there is none", () => {
  playing({});

  expect(recordStepSource(null)).toMatchObject({
    store: null,
    scope: undefined,
    camCarIdx: undefined,
    lastSessionNum: null,
  });
});
