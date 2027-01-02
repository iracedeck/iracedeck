/**
 * Next / Previous Incident of one car (#1641), over the gate's own fake replay:
 * what a press sends and when the camera moves. Which incident it goes to is
 * `replay-record-step.test.ts`'s.
 */
import { getReplaySessionStore, isReplaySessionStoreInitialized, type ReplayIncident } from "@iracedeck/replay-store";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { fakeReplay, type FakeReplay } from "./replay-command-gate.test-support.js";
import { pressReplay } from "./replay-dial-turns.js";
import { resetEngine } from "./replay-engine-reset.test-support.js";
import { spyLogger, type SpyLogger } from "./replay-engine.test-support.js";
import { incidentsAt, MY_CAR_IDX, recordSource } from "./replay-place.test-support.js";

vi.mock("@iracedeck/replay-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/replay-store")>()),
  isReplaySessionStoreInitialized: vi.fn(),
  getReplaySessionStore: vi.fn(),
}));

const FROM = 100_000;
const VIEWED_CAR_IDX = 4;
const SESSION_INFO = {
  DriverInfo: {
    DriverCarIdx: MY_CAR_IDX,
    Drivers: [MY_CAR_IDX, VIEWED_CAR_IDX].map((CarIdx) => ({ CarIdx, CarNumberRaw: 100 + CarIdx })),
  },
};
const key = { origin: "key-1" };
const turn = (steps: number) => ({ origin: "dial-1", isDial: true, repeat: true, steps });
const landing = (frame: number): number => frame + 59 - 300;

let sim: FakeReplay;
let isInReplay: boolean;
let switchNum: ReturnType<typeof vi.fn>;
let logger: SpyLogger;

function recorded(incidents: ReplayIncident[]): void {
  vi.mocked(isReplaySessionStoreInitialized).mockReturnValue(true);
  vi.mocked(getReplaySessionStore).mockReturnValue(recordSource(null, null, VIEWED_CAR_IDX, incidents).store!);
}

const land = () => vi.advanceTimersByTimeAsync(5_000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  isInReplay = true;
  sim = fakeReplay({ frame: FROM });
  logger = spyLogger();
  switchNum = vi.fn(() => {
    sim.calls.push("switchNum");

    return true;
  });
  recorded([
    ...incidentsAt(VIEWED_CAR_IDX, [50_000, 150_000, 250_000]),
    ...incidentsAt(MY_CAR_IDX, [120_000, 220_000]),
  ]);
  resetEngine({
    replay: () => sim.replay,
    camera: () => ({ switchNum }) as never,
    readTelemetry: () => ({ ...sim.telemetry(), CamCarIdx: VIEWED_CAR_IDX }),
    inReplay: () => isInReplay,
    connected: () => true,
    now: () => Date.now(),
    logger: { ...spyLogger(), createScope: () => logger },
    controller: {
      getSessionInfo: () => SESSION_INFO,
      getReplayState: () => ({
        inReplay: isInReplay,
        cursorFrame: isInReplay ? sim.frame() : null,
        frame: sim.frame(),
      }),
    } as never,
  });
});

afterEach(() => {
  resetEngine();
  vi.useRealTimers();
});

describe("the viewed car's incidents", () => {
  it.each([
    ["next-viewed-car-incident", 150_000],
    ["prev-viewed-car-incident", 50_000],
  ] as const)("%s jumps to it and leaves the camera", async (command, incident) => {
    expect(await pressReplay(command, key)).toEqual({ kind: "sent", ok: true });
    await land();

    expect(sim.frame()).toBe(landing(incident));
    expect(sim.replay.setPlayPosition).toHaveBeenCalledOnce();
    expect(switchNum).not.toHaveBeenCalled();
    expect(sim.replay.nextIncident).not.toHaveBeenCalled();
    expect(sim.replay.prevIncident).not.toHaveBeenCalled();
  });

  it("waits for the press before to land, and goes on from there", async () => {
    const presses = [pressReplay("next-viewed-car-incident", key), pressReplay("next-viewed-car-incident", key)];

    await land();
    await Promise.all(presses);
    await land();

    expect(sim.frame()).toBe(landing(250_000));
    expect(sim.thrown).toBe(0);
  });

  it("takes a dial's turn as one jump", async () => {
    expect(await pressReplay("next-viewed-car-incident", turn(2))).toEqual({ kind: "sent", ok: true });
    await land();

    expect(sim.frame()).toBe(landing(250_000));
    expect(sim.replay.setPlayPosition).toHaveBeenCalledOnce();
  });
});

describe("the driver's own incidents", () => {
  it.each([
    ["a key", key],
    ["a dial", turn(1)],
  ])("bring the camera onto the driver's car once %s's jump has landed", async (_by, press) => {
    expect(await pressReplay("next-my-incident", press)).toEqual({ kind: "sent", ok: true });
    expect(switchNum).not.toHaveBeenCalled();
    await land();

    expect(sim.frame()).toBe(landing(120_000));
    expect(switchNum).toHaveBeenCalledExactlyOnceWith(100 + MY_CAR_IDX, 0, 0);
    expect(sim.thrown).toBe(0);
  });

  it("are gone to even when the camera won't move, which is logged", async () => {
    switchNum.mockReturnValue(false);
    await pressReplay("next-my-incident", key);
    await land();

    expect(sim.frame()).toBe(landing(120_000));
    expect(logger.warn).toHaveBeenCalledExactlyOnceWith("Next incident of my car: camera switch failed");
  });
});

describe("with none to go to", () => {
  it("sends nothing, no search either, and logs why", async () => {
    recorded([]);

    expect(await pressReplay("next-viewed-car-incident", key)).toEqual({
      kind: "not-sent",
      reason: expect.any(String),
    });
    await land();

    expect(sim.calls).toEqual([]);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringMatching(/^Next incident of the viewed car: .+; nothing sent$/),
    );
  });

  it("sends nothing from the car", async () => {
    isInReplay = false;
    sim.leave();

    expect(await pressReplay("next-my-incident", key)).toMatchObject({ kind: "not-sent" });
    expect(sim.calls).toEqual([]);
  });
});
