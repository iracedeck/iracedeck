import { UNKNOWN_REPLAY } from "@iracedeck/sim-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { pressReplayCommand } from "./replay-command-gate.js";
import { fakeReplay, type FakeReplay } from "./replay-command-gate.test-support.js";
import { engineLogger } from "./replay-engine-env.js";
import { resetEngine } from "./replay-engine-reset.test-support.js";
import { pressReplayKey, pressReplaySpeed } from "./replay-key-presses.js";
import { queueReplaySearch } from "./replay-search-queue.js";
import { REPLAY_SPEED_HOLD_MS } from "./replay-speed-state.js";
import { createReplayStateGroup } from "./replay-state-group.js";

const RACE = { SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: "Race" }] } };
const PRACTICE = { SessionInfo: { Sessions: [{ SessionNum: 0, SessionType: "Practice" }] } };
const by = { origin: "key-1" };

let sim: FakeReplay;
let sessionInfo: unknown;
let isOnScreen: boolean;
const ticks = new Set<() => void>();

const group = () =>
  createReplayStateGroup({
    onTick: (listener) => {
      ticks.add(listener);

      return () => ticks.delete(listener);
    },
  });

/** One update of the sim. */
function tick(): void {
  for (const listener of ticks) listener();
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  sim = fakeReplay({ speed: { speed: 1, slowMotion: false } });
  sessionInfo = null;
  isOnScreen = true;
  ticks.clear();
  resetEngine({
    replay: () => sim.replay,
    readTelemetry: () => sim.telemetry(),
    inReplay: () => isOnScreen,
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

    expect(group().capture()()).toEqual({ ...UNKNOWN_REPLAY, isOnScreen: true, resumeSpeed: 1 });
  });

  it("has the speed as a signed number", () => {
    sim.replay.setPlaySpeed(-4, true);
    tick();

    expect(group().capture()()).toMatchObject({ speed: -0.25 });
  });

  it.each([
    ["with a race", RACE, true],
    ["with none", PRACTICE, false],
    ["with no session listed", null, null],
  ])("says whether the event has a race: %s", (_name, info, hasRace) => {
    sessionInfo = info;
    tick();

    expect(group().capture()()).toMatchObject({ hasRace });
  });

  it("has a speed set from iRacing's own bar that no tick has told of", () => {
    const provider = group();

    tick();
    sim.replay.pause();

    expect(provider.capture()()).toMatchObject({ speed: 0 });
  });

  it("is of the same moment until the sim or the engine moves on", () => {
    const { signal } = group();
    const seen = vi.spyOn(sim, "telemetry").mockReturnValue(sim.telemetry());
    const first = signal.moment();

    expect(signal.moment()).toBe(first);

    pressReplaySpeed(4, by);

    const second = signal.moment();

    expect(second).not.toBe(first);

    seen.mockReturnValue({ ...sim.telemetry() });
    expect(signal.moment()).not.toBe(second);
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
  /** Every speed told of that differs from the one before, from a group listened to since its first tick. */
  function listen(): { told: (number | null)[]; end: () => void } {
    const provider = group();
    const told: (number | null)[] = [];

    tick();

    const first = provider.capture()().speed;
    const end = provider.signal.onChange(() => {
      const { speed } = provider.capture()();

      if (speed !== (told.at(-1) ?? first)) told.push(speed);
    });

    return { told, end };
  }

  it("tells of a speed set from iRacing's own bar", () => {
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

  /** How often a group that is listened to has told of a change. */
  function listenTo(provider = group()): ReturnType<typeof vi.fn<() => void>> {
    const listener = vi.fn<() => void>();

    provider.signal.onChange(listener);

    return listener;
  }

  it("tells of every tick while a replay is on screen, and of its end", () => {
    const listener = listenTo();

    vi.advanceTimersByTime(17);
    tick();
    expect(listener).toHaveBeenCalledTimes(1);

    isOnScreen = false;
    vi.advanceTimersByTime(17);
    tick();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("tells of no tick live, where the sim's own update brings the rest", () => {
    sim.leave();
    isOnScreen = false;

    const listener = listenTo();

    vi.advanceTimersByTime(17);
    tick();
    vi.advanceTimersByTime(17);
    tick();
    expect(listener).not.toHaveBeenCalled();
  });

  it("tells when a paused replay will play the other way", async () => {
    sim.replay.pause();

    const provider = group();
    const listener = listenTo(provider);

    await pressReplayKey("reverse", { ...by, isDial: true });

    expect(listener).toHaveBeenCalled();
    expect(provider.capture()()).toMatchObject({ speed: 0, resumeSpeed: -1 });
  });

  it("tells of a dial's frame step on a paused replay, with no tick and nobody reading", () => {
    sim.replay.pause();

    const provider = group();

    listenTo(provider);

    const { frame } = provider.signal.moment().position!;
    const seen: (number | undefined)[] = [];

    provider.signal.onChange(() => seen.push(provider.signal.moment().position?.frame));
    vi.advanceTimersByTime(5_000);
    seen.length = 0;
    // As a turn does, with no origin that the gate would tell.
    pressReplayCommand({ kind: "step", direction: 1 }, { by: "dial-frame" });
    vi.advanceTimersByTime(100);

    expect(seen).toContain(frame + 1);
  });

  it("tells of another car on camera in a paused replay, with no tick", () => {
    sim.replay.pause();

    const listener = listenTo(group());
    const telemetry = { ...sim.telemetry(), CamCarIdx: 9 };

    vi.advanceTimersByTime(1_000);
    listener.mockClear();
    vi.spyOn(sim, "telemetry").mockReturnValue(telemetry);
    vi.advanceTimersByTime(100);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("logs a paused replay's move once however many listen", () => {
    sim.replay.pause();

    const provider = group();

    listenTo(provider);
    listenTo(provider);
    tick();

    const debug = vi.spyOn(engineLogger("ReplayTrace"), "debug");
    const before = debug.mock.calls.length;

    vi.spyOn(sim, "telemetry").mockReturnValue({ ...sim.telemetry(), ReplayFrameNum: 123 });
    tick();
    expect(debug.mock.calls.length - before).toBe(1);
  });

  it("follows a jump on a paused replay to its landing with no tick, and stops looking once it plays", () => {
    sim.replay.pause();

    const provider = group();
    const listener = listenTo(provider);

    pressReplayCommand({ kind: "jump", frame: 900_000 }, { by: "marker" });
    // Where the jump leads, at once.
    expect(provider.capture()().time).not.toBeNull();
    listener.mockClear();
    vi.advanceTimersByTime(10_000);

    expect(sim.frame()).toBe(900_000);
    expect(listener).toHaveBeenCalled();
    expect(provider.signal.moment().position).toMatchObject({ frame: 900_000, seeking: false });
    sim.replay.setPlaySpeed(1, false);
    vi.advanceTimersByTime(1_000);
    listener.mockClear();
    // Its ticks tell from here on.
    vi.advanceTimersByTime(10_000);
    expect(listener).not.toHaveBeenCalled();
  });

  it("says what iRacing's search is still working for", () => {
    const provider = group();
    const listener = listenTo(provider);

    queueReplaySearch({ target: "incident", ticks: -3, origin: "dial-1", owner: "dial" });

    expect(listener).toHaveBeenCalled();
    expect(provider.capture()().search).toEqual({ for: "incident", stepsLeft: expect.any(Number) });
  });
});

describe("where the replay is", () => {
  it("stays as it was through a reading that can't say, and goes when the replay is left", () => {
    const provider = group();
    const midSeek = { ...sim.telemetry(), IsReplayPlaying: false, ReplayFrameNum: 0, ReplaySessionTime: 0 };
    const seen = vi.spyOn(sim, "telemetry").mockReturnValue({
      ...sim.telemetry(),
      ReplaySessionTime: 83.5,
      ReplaySessionNum: 0,
    });

    sessionInfo = RACE;
    expect(provider.capture()()).toMatchObject({ time: 83.5, sessionName: "Race" });

    seen.mockReturnValue(midSeek);
    expect(provider.capture()()).toMatchObject({ isOnScreen: true, time: 83.5, sessionName: "Race" });

    const midSeekRead = provider.capture();

    isOnScreen = false;
    expect(provider.capture()()).toMatchObject({ isOnScreen: false, time: null, sessionName: null });
    // Captured before the end, so it says what was so then.
    expect(midSeekRead()).toMatchObject({ isOnScreen: true, time: 83.5, sessionName: "Race" });
  });

  it("is forgotten once nobody listens, since the replay may be left and another opened unseen", () => {
    const provider = group();
    const stop = provider.signal.onChange(() => {});
    const seen = vi.spyOn(sim, "telemetry").mockReturnValue({
      ...sim.telemetry(),
      ReplaySessionTime: 83.5,
      ReplaySessionNum: 0,
    });

    tick();
    expect(provider.capture()()).toMatchObject({ time: 83.5 });

    stop();
    seen.mockReturnValue({ ...sim.telemetry(), IsReplayPlaying: false, ReplayFrameNum: 0, ReplaySessionTime: 0 });
    tick();

    expect(provider.capture()()).toMatchObject({ isOnScreen: true, time: null });
  });

  it("is the later of two states', whichever is read first", () => {
    const provider = group();
    const seen = vi.spyOn(sim, "telemetry");
    const at = (ReplaySessionTime: number): ReturnType<typeof provider.capture> => {
      seen.mockReturnValue({ ...telemetry, ReplaySessionTime });

      return provider.capture();
    };
    const telemetry = sim.telemetry();
    const first = at(83.5);
    const second = at(90);

    first();
    second();
    seen.mockReturnValue({ ...telemetry, IsReplayPlaying: false, ReplayFrameNum: 0, ReplaySessionTime: 0 });

    expect(provider.capture()().time).toBe(90);
  });

  it("is not taken from a state of the replay before, first read once that one is left", () => {
    const provider = group();
    const midSeek = { ...sim.telemetry(), IsReplayPlaying: false, ReplayFrameNum: 0, ReplaySessionTime: 0 };
    const seen = vi.spyOn(sim, "telemetry").mockReturnValue({ ...sim.telemetry(), ReplaySessionTime: 83.5 });
    const readLate = provider.capture();

    isOnScreen = false;
    provider.capture()();
    expect(readLate().time).toBe(83.5);

    isOnScreen = true;
    seen.mockReturnValue(midSeek);
    expect(provider.capture()()).toMatchObject({ isOnScreen: true, time: null });
  });
});
