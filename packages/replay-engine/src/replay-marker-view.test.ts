/**
 * Whose moment a marker is, over the gate's own fake replay (#2023): what an
 * Add stores, and when a jump moves the camera. What a stored view comes to is
 * `replay-store`'s `marker-view.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { type CameraSwitchOptions, isCameraSwitchWaiting, requestCameraSwitch } from "./camera-switch-waiter.js";
import { pressAddMarker, pressMarkerStep } from "./replay-marker-presses.js";
import { endMarkersSim, type MarkersSim, startMarkersSim } from "./replay-markers-deck.test-support.js";

const PAUSED = { speed: 0, slowMotion: false };
const AT_1X = { speed: 1, slowMotion: false };
const KEY = { origin: "marker-key" };
const DIAL = { origin: "marker-dial", isDial: true, repeat: true };

const OWN = 2;
const PACE_CAR = 4;
const SPECTATOR = 5;
const SESSION = {
  DriverInfo: {
    DriverCarIdx: OWN,
    Drivers: [
      { CarIdx: OWN, CarNumber: "07", CarNumberRaw: 2007 },
      { CarIdx: 3, CarNumber: "42", CarNumberRaw: 42 },
      { CarIdx: PACE_CAR, CarNumber: "0", CarNumberRaw: 0, CarIsPaceCar: 1 },
      { CarIdx: SPECTATOR, CarNumber: "99", CarNumberRaw: 99, IsSpectator: 1 },
      { CarIdx: 6, CarNumber: "8", CarNumberRaw: 8 },
    ],
  },
};
const GROUPS = { names: ["Cockpit", "TV1", "Chase"], numbers: [10, 11, 20] };

const CAR_42 = { carIdx: 3, carNumberRaw: 42, cameraGroup: "TV1" };
const CAR_8 = { carIdx: 6, carNumberRaw: 8, cameraGroup: "Chase" };

type Options = Parameters<typeof startMarkersSim>[0];

function start(options: Options = {}, ...markers: Parameters<typeof startMarkersSim>[1][]): MarkersSim {
  const deck = startMarkersSim({ frame: 12_000, speed: PAUSED, ...options }, ...markers);

  deck.sessionInfo = SESSION;
  deck.groups = GROUPS;
  deck.camera = { CamCarIdx: 6, CamGroupNumber: 10 };

  return deck;
}

const land = () => vi.advanceTimersByTimeAsync(5_000);

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }));
afterEach(endMarkersSim);

describe("what an Add stores", () => {
  const added = (deck: MarkersSim) => {
    pressAddMarker(0);

    const { carIdx, carNumberRaw, cameraGroup } = deck.store.markers.list()[0];

    return { carIdx, carNumberRaw, cameraGroup };
  };
  const NONE = { carIdx: undefined, carNumberRaw: undefined, cameraGroup: undefined };

  /** Live: the replay's own state then reads as out of it. */
  function startLive(camera: MarkersSim["camera"]): MarkersSim {
    const deck = start();

    deck.sim.leave();
    vi.advanceTimersByTime(10_000);
    deck.camera = { CamCarIdx: 3, CamGroupNumber: 11, ...camera };

    return deck;
  }

  it("is the car on camera and the camera group's name in a replay, though the car is on track", () => {
    const deck = start();

    deck.camera = { CamCarIdx: 3, CamGroupNumber: 11, IsOnTrack: true };

    expect(added(deck)).toEqual(CAR_42);
  });

  it("is the driver's own car and no camera while they drive", () => {
    expect(added(startLive({ IsOnTrack: true }))).toEqual({ ...NONE, carIdx: OWN, carNumberRaw: 2007 });
  });

  it("is the car on camera and no camera while spectating", () => {
    expect(added(startLive({ IsOnTrack: false }))).toEqual({ ...CAR_42, cameraGroup: undefined });
  });

  it("has no camera in the garage, which iRacing reports as a replay at its live end, but has one at a saved replay's", () => {
    const deck = start();

    deck.camera = { CamCarIdx: 3, CamGroupNumber: 11, IsOnTrack: false, ReplayFrameNumEnd: 1 };
    expect(added(deck)).toEqual({ ...CAR_42, cameraGroup: undefined });

    endMarkersSim();
    vi.useFakeTimers();

    const saved = start();

    saved.isSavedReplay = true;
    saved.camera = deck.camera;
    expect(added(saved)).toEqual(CAR_42);
  });

  it("has no camera just after the replay was left for the car, while it still counts as one", () => {
    const deck = start();

    deck.sim.leave();
    deck.camera = { CamCarIdx: 3, CamGroupNumber: 11, IsOnTrack: true };
    vi.advanceTimersByTime(100);

    expect(added(deck).cameraGroup).toBeUndefined();
  });

  it.each([
    ["no car", 255],
    ["a negative index", -1],
    ["the pace car", PACE_CAR],
    ["a spectator", SPECTATOR],
    ["a car the session doesn't list", 30],
  ])("has no car with %s on camera", (_what, CamCarIdx) => {
    const deck = start();

    deck.camera = { CamCarIdx, CamGroupNumber: 11 };

    expect(added(deck)).toEqual({ ...NONE, cameraGroup: "TV1" });
  });

  it("has no camera when the group isn't in the session's list, or there is none", () => {
    const deck = start();

    deck.camera = { CamCarIdx: 3, CamGroupNumber: 99 };
    expect(added(deck).cameraGroup).toBeUndefined();

    endMarkersSim();
    vi.useFakeTimers();

    const other = start();

    other.groups = null;
    expect(added(other)).toEqual({ carIdx: 6, carNumberRaw: 8, cameraGroup: undefined });
  });
});

describe.each([
  ["a key", KEY],
  ["a dial", DIAL],
])("a jump by %s", (_by, by) => {
  it("leaves the camera under Keep current", async () => {
    const deck = start({}, { frame: 15_000, ...CAR_42 });

    await pressMarkerStep("next", by);
    await land();

    expect(deck.sim.frame()).toBe(15_000);
    expect(deck.showView).not.toHaveBeenCalled();
  });

  it.each([
    ["car", null],
    ["car-camera", 11],
  ] as const)("under %s shows the car once it has landed, before playback goes on", async (view, groupNum) => {
    const deck = start({ speed: AT_1X }, { frame: 15_000, ...CAR_42 });

    deck.view = view;
    await pressMarkerStep("next", by);
    await land();

    expect(deck.showView).toHaveBeenCalledExactlyOnceWith(42, groupNum);

    const at = deck.sim.calls.indexOf(`showView 42 ${groupNum}`);

    expect(deck.sim.calls[at - 1]).toMatch(/^setPlayPosition /);
    expect(deck.sim.calls.slice(at + 1)).toEqual(["setPlaySpeed 1 false"]);
    expect(deck.sim.thrown).toBe(0);
  });

  it("switches once in a fast turn, to the last marker's view", async () => {
    const deck = start({ speed: AT_1X }, { frame: 15_000, ...CAR_42 }, { frame: 25_000, ...CAR_8 });

    deck.view = "car-camera";
    await pressMarkerStep("next", by);
    await pressMarkerStep("next", by);
    await land();

    expect(deck.sim.frame()).toBeGreaterThanOrEqual(25_000);
    expect(deck.showView).toHaveBeenCalledExactlyOnceWith(8, 20);
  });

  it("leaves the camera when the last marker has no car", async () => {
    const deck = start({ speed: AT_1X }, { frame: 15_000, ...CAR_42 }, { frame: 25_000 });

    deck.view = "car-camera";
    await pressMarkerStep("next", by);
    await pressMarkerStep("next", by);
    await land();

    expect(deck.showView).not.toHaveBeenCalled();
  });
});

describe("the jump's camera step", () => {
  it("keeps the group when the session lacks the marker's", async () => {
    const deck = start({}, { frame: 15_000, ...CAR_42, cameraGroup: "Blimp" });

    deck.view = "car-camera";
    await pressMarkerStep("next", KEY);
    await land();

    expect(deck.showView).toHaveBeenCalledExactlyOnceWith(42, null);
  });

  it("sends nothing when the landing shows the view, and changes the group of the same car when it doesn't", async () => {
    const deck = start({}, { frame: 15_000, ...CAR_42 });

    deck.view = "car-camera";
    deck.camera = { CamCarIdx: 3, CamGroupNumber: 11 };
    await pressMarkerStep("next", KEY);
    await land();
    expect(deck.showView).not.toHaveBeenCalled();

    deck.camera = { CamCarIdx: 3, CamGroupNumber: 20 };
    await pressMarkerStep("previous", KEY);
    await land();
    deck.store.markers.add({ frame: 20_000, sessionNum: 0, sessionTimeMs: 0, ...CAR_42 });
    await pressMarkerStep("next", KEY);
    await land();
    expect(deck.showView).toHaveBeenCalledExactlyOnceWith(42, 11);
  });

  it("goes out though the landing shows the view while the director picks the cars, who would move on", async () => {
    const deck = start({}, { frame: 15_000, ...CAR_42 });

    deck.view = "car";
    deck.isDirectorChoosing = true;
    deck.camera = { CamCarIdx: 3, CamGroupNumber: 11 };
    await pressMarkerStep("next", KEY);
    await land();

    expect(deck.showView).toHaveBeenCalledExactlyOnceWith(42, null);
  });

  it("leaves the camera when another car has the index now, and says so", async () => {
    const deck = start({}, { frame: 15_000, ...CAR_42, carNumberRaw: 43 });

    deck.view = "car";
    await pressMarkerStep("next", KEY);
    await land();

    expect(deck.showView).not.toHaveBeenCalled();
    expect(deck.logged.debug).toContainEqual(expect.stringContaining("no longer the marker's car"));
  });

  it("goes on playing after a switch that was refused, which it warns of", async () => {
    const deck = start({ speed: AT_1X }, { frame: 15_000, ...CAR_42 });

    deck.view = "car";
    deck.showView.mockReturnValue(false);
    await pressMarkerStep("next", KEY);
    await land();

    expect(deck.logged.warn).toEqual(["Marker view: camera switch failed"]);
    expect(deck.sim.calls.at(-1)).toBe("setPlaySpeed 1 false");
  });

  it("is not taken when the jump never lands", async () => {
    const deck = start({ unlandable: new Set([15_000]) }, { frame: 15_000, ...CAR_42 });

    deck.view = "car";
    await pressMarkerStep("next", KEY);
    await vi.advanceTimersByTimeAsync(300_000);

    expect(deck.showView).not.toHaveBeenCalled();
  });
});

describe("a camera pick around the jump", () => {
  const ask = (deck: MarkersSim, name: string, options: Partial<CameraSwitchOptions> = {}) =>
    requestCameraSwitch(() => deck.sim.calls.push(name), {
      by: "test",
      label: "Test",
      name,
      asked: "a test",
      surface: "the key",
      stillValid: () => true,
      ...options,
    });
  const cameraCalls = ({ sim }: MarkersSim) => sim.calls.filter((call) => !call.startsWith("setPlay"));

  it("made during it follows it, so the user's pick wins", async () => {
    const deck = start({ speed: AT_1X }, { frame: 15_000, ...CAR_42 });

    deck.view = "car-camera";
    await pressMarkerStep("next", KEY);
    void ask(deck, "pick");
    await land();

    expect(cameraCalls(deck)).toEqual(["showView 42 11", "pick"]);
  });

  const ANGLE = { interruptsWalks: false };
  const AUTO = { interruptsWalks: false, yields: true };

  it.each([
    ["a car", {}, "car", false],
    ["a car", {}, "car-camera", false],
    ["an angle", ANGLE, "car", true],
    ["an angle", ANGLE, "car-camera", false],
    ["Auto Group's", AUTO, "car", true],
    ["Auto Group's", AUTO, "car-camera", false],
    ["a car", {}, "keep", true],
    ["Auto Group's", AUTO, "keep", true],
  ] as const)("still waiting from before it, %s (%j), under %s: kept is %s", async (_what, options, view, kept) => {
    const deck = start({ speed: AT_1X }, { frame: 15_000 }, { frame: 25_000, ...CAR_42 });

    deck.view = view;
    await pressMarkerStep("next", KEY);
    void ask(deck, "pick", options);
    expect(isCameraSwitchWaiting()).toBe(true);

    await pressMarkerStep("next", KEY);
    expect(isCameraSwitchWaiting()).toBe(kept);
    await land();

    const own = view === "keep" ? [] : [view === "car" ? "showView 42 null" : "showView 42 11"];

    expect(cameraCalls(deck)).toEqual([...own, ...(kept ? ["pick"] : [])]);
  });

  it("is kept when the marker has no car to bring", async () => {
    const deck = start({ speed: AT_1X }, { frame: 15_000, ...CAR_42 }, { frame: 25_000 });

    deck.view = "car-camera";
    await pressMarkerStep("next", KEY);
    void ask(deck, "pick");
    await pressMarkerStep("next", KEY);
    await land();

    expect(cameraCalls(deck)).toEqual(["pick"]);
  });

  it("of Auto Group's, for a car change from before the landing, gives way to the marker's camera", async () => {
    const deck = start({ speed: AT_1X }, { frame: 15_000, ...CAR_42 });

    deck.view = "car-camera";
    await pressMarkerStep("next", KEY);
    void ask(deck, "pick", { ...AUTO, triggeredMsAgo: 0 });
    await land();

    expect(cameraCalls(deck)).toEqual(["showView 42 11"]);
  });

  it.each([
    ["car-camera", 11, false, []],
    ["car", 11, false, ["pick"]],
    ["car", 11, true, ["showView 42 null", "pick"]],
    ["car-camera", 20, false, ["showView 42 11"]],
  ] as const)(
    "of Auto Group's, for a change to the marker's own car seen late, under %s with group %i on screen, a director choosing: %s",
    async (view, CamGroupNumber, isDirectorChoosing, calls) => {
      const deck = start({ speed: AT_1X }, { frame: 15_000, ...CAR_42 });

      deck.isDirectorChoosing = isDirectorChoosing;

      deck.view = view;
      deck.camera = { CamCarIdx: 3, CamGroupNumber };
      await pressMarkerStep("next", KEY);
      void ask(deck, "pick", { ...AUTO, triggeredMsAgo: 0, earliestTriggerMsAgo: 200 });
      await land();

      expect(cameraCalls(deck)).toEqual(calls);
    },
  );
});
