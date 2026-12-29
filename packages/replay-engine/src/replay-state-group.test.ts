import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pressReplayCommand } from "./replay-command-gate.js";
import { fakeReplay, type FakeReplay } from "./replay-command-gate.test-support.js";
import { resetEngine } from "./replay-engine-reset.test-support.js";
import { pressReplayKey, pressReplaySpeed } from "./replay-key-presses.js";
import { REPLAY_SPEED_HOLD_MS } from "./replay-speed-state.js";
import { createReplayStateGroup } from "./replay-state-group.js";

const RACE = { SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: "Race" }] } };
const PRACTICE = { SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: "Practice" }] } };
const by = { origin: "key-1" };

let sim: FakeReplay;
let latest: TelemetryData | null;
let sessionInfo: unknown;
const ticks = new Set<() => void>();

const group = () =>
  createReplayStateGroup({
    latestTelemetry: () => latest,
    onTick: (listener) => {
      ticks.add(listener);

      return () => ticks.delete(listener);
    },
  });

/** A tick of the replay as it is now. */
function tick(): void {
  latest = sim.telemetry();

  for (const listener of ticks) listener();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  sim = fakeReplay({ speed: { speed: 1, slowMotion: false } });
  latest = null;
  sessionInfo = null;
  ticks.clear();
  resetEngine({
    replay: () => sim.replay,
    readTelemetry: () => sim.telemetry(),
    inReplay: () => true,
    connected: () => true,
    now: () => Date.now(),
    controller: { getSessionInfo: () => sessionInfo } as never,
  });
});

afterEach(() => {
  resetEngine();
  vi.useRealTimers();
});

describe("the replay group's reading", () => {
  it("knows nothing before there is telemetry", () => {
    vi.spyOn(sim, "telemetry").mockReturnValue(null as never);

    expect(group().signal?.moment()).toEqual({ speed: null, hasRace: null });
  });

  it("has the speed as a signed number", () => {
    sim.replay.setPlaySpeed(-4, true);
    tick();

    expect(group().signal?.moment()).toMatchObject({ speed: -0.25 });
  });

  it.each([
    ["with a race", RACE, true],
    ["with none", PRACTICE, false],
    ["with no session listed", null, null],
  ])("says whether the event has a race: %s", (_name, info, hasRace) => {
    sessionInfo = info;
    tick();

    expect(group().signal?.moment()).toMatchObject({ hasRace });
  });

  it("has a speed set from iRacing's own bar that no tick has told of", () => {
    const { signal } = group();

    tick();
    sim.replay.pause();

    expect(signal?.moment()).toMatchObject({ speed: 0 });
  });

  it("is the same object until a value in it changes", () => {
    const { signal } = group();

    tick();

    const first = signal?.moment();

    tick();
    expect(signal?.moment()).toBe(first);

    sim.replay.pause();
    tick();
    expect(signal?.moment()).not.toBe(first);
  });

  it("is captured as it was, a copy each time", () => {
    const provider = group();

    tick();

    const captured = provider.capture();

    sim.replay.pause();
    tick();

    expect(captured()).toMatchObject({ speed: 1 });
    expect(captured()).not.toBe(captured());
  });
});

describe("the replay group's change signal", () => {
  /** Every speed told of, from a group listened to since its first tick. */
  function listen(): { told: (number | null)[]; end: () => void } {
    const provider = group();
    const told: (number | null)[] = [];

    tick();

    const end = provider.signal!.onChange(() => told.push(provider.capture()().speed));

    return { told, end };
  }

  it("tells of a tick only when it changed something", () => {
    const { told } = listen();

    tick();
    tick();
    expect(told).toEqual([]);

    // iRacing's own replay bar.
    sim.replay.setPlaySpeed(4, false);
    tick();
    expect(told).toEqual([4]);
  });

  it("tells of a press at once, with no tick, and only once", () => {
    const { told } = listen();

    pressReplaySpeed(0.5, by);
    expect(told).toEqual([0.5]);

    tick();
    vi.advanceTimersByTime(REPLAY_SPEED_HOLD_MS * 2);
    expect(told).toEqual([0.5]);
  });

  it("takes a speed iRacing ignored back once its hold has run out, with no tick", () => {
    const { told } = listen();

    vi.mocked(sim.replay.setPlaySpeed).mockReturnValue(true);
    pressReplaySpeed(16, by);
    vi.advanceTimersByTime(REPLAY_SPEED_HOLD_MS - 1);
    expect(told).toEqual([16]);

    vi.advanceTimersByTime(20);
    expect(told).toEqual([16, 1]);
  });

  it("takes back a speed sent and ignored just before it was listened to", () => {
    tick();
    vi.mocked(sim.replay.setPlaySpeed).mockReturnValue(true);
    pressReplaySpeed(16, by);

    const { told } = listen();

    vi.advanceTimersByTime(REPLAY_SPEED_HOLD_MS + 20);
    expect(told).toEqual([1]);
  });

  it("tells of a speed that waits for a jump, before it has gone out", () => {
    const { told } = listen();

    pressReplayCommand({ kind: "jump", frame: 900_000 }, { by: "marker" });
    pressReplaySpeed(8, by);

    expect(sim.calls).not.toContain("setPlaySpeed 8 false");
    expect(told.at(-1)).toBe(8);
  });

  it("never goes back to the last tick's speed for a frame step, which sends no speed", async () => {
    const { told } = listen();

    // Telemetry is behind the press, and shows it before the next one, with no tick between.
    const lagging = vi.spyOn(sim, "telemetry").mockReturnValue(sim.telemetry());

    pressReplaySpeed(0, by);
    lagging.mockRestore();
    await pressReplayKey("frame-forward", { origin: "key-2" });

    expect(told).toEqual([0]);
  });

  it("tells nothing once ended, not even of a speed that lapses then", () => {
    const { told, end } = listen();

    vi.mocked(sim.replay.setPlaySpeed).mockReturnValue(true);
    pressReplaySpeed(16, by);
    end();
    vi.advanceTimersByTime(REPLAY_SPEED_HOLD_MS * 2);
    tick();
    pressReplaySpeed(2, by);

    expect(told).toEqual([16]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
