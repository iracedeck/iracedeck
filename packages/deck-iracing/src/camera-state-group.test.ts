import type { ReplayMoment, ReplayStateGroup } from "@iracedeck/replay-engine";
import { UNKNOWN_CAMERA } from "@iracedeck/sim-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createCameraStateGroup } from "./camera-state-group.js";

const SESSION = {
  DriverInfo: {
    DriverCarIdx: 2,
    Drivers: [
      { CarIdx: 0, CarNumber: "0", CarNumberRaw: 0, CarIsPaceCar: 1 },
      { CarIdx: 1, CarNumber: "7", CarNumberRaw: 7 },
      { CarIdx: 2, CarNumber: "07", CarNumberRaw: 2007 },
      { CarIdx: 3, CarNumber: "12", CarNumberRaw: 12 },
    ],
  },
};

/** Car 1 is second and between car 3 behind it and car 2 ahead. */
const TELEMETRY = {
  CamCarIdx: 1,
  CarIdxLapDistPct: [0.9, 0.5, 0.6, 0.4],
  CarIdxTrackSurface: [3, 3, 3, 3],
  CarIdxPosition: [0, 2, 1, 3],
};

const ON_CAMERA = {
  carNumber: "7",
  position: 2,
  canShowMyCar: true,
  group: null,
  groups: null,
  subCamera: null,
  subCamerasBeside: null,
  beside: {
    onTrack: { behind: "12", ahead: "07" },
    byNumber: { previous: "12", next: "07" },
    byPosition: { previous: 1, current: 2, next: 3 },
  },
};

const at = (seeking = false) => ({ frame: 100, time: 5, endFrame: 9_000, seeking });

let moment: ReplayMoment;
let tick: () => void;
let replayChanged: () => void;

function see(values: object, telemetry: object | null = {}): void {
  moment = {
    telemetry: telemetry && { ...TELEMETRY, ...telemetry },
    sessionInfo: SESSION,
    isOnScreen: false,
    isSavedReplay: false,
    position: null,
    ...values,
  } as unknown as ReplayMoment;
}

const replay = {
  signal: {
    moment: () => moment,
    onChange: (listener: () => void) => {
      replayChanged = listener;

      return () => {
        replayChanged = () => {};
      };
    },
  },
} as unknown as ReplayStateGroup;

function createGroup(racePositions: () => readonly number[] | null = () => null) {
  return createCameraStateGroup({
    replay,
    racePositions,
    onTick: (listener) => {
      tick = listener;

      return () => {
        tick = () => {};
      };
    },
  });
}

beforeEach(() => see({}));

describe("the camera group", () => {
  it("says which car is on camera and which are beside it", () => {
    expect(createGroup().capture()()).toEqual(ON_CAMERA);
  });

  it("goes by the order the plugin ranks before iRacing's own", () => {
    expect(createGroup(() => [0, 3, 2, 1]).capture()().position).toBe(3);
  });

  describe("outside a race", () => {
    const withSession = (type: string) => ({
      ...SESSION,
      SessionInfo: {
        Sessions: [
          { SessionNum: 0, SessionType: type },
          { SessionNum: 1, SessionType: "Race" },
        ],
      },
    });
    /** By laps driven the car on camera is third; the sim has it second. */
    const byLaps = () => [0, 3, 2, 1];

    it("tells the sim's standings, and steps through the order all the same", () => {
      see({ sessionInfo: withSession("Open Qualify") }, { SessionNum: 0 });

      expect(createGroup(byLaps).capture()()).toMatchObject({
        position: 2,
        beside: { byPosition: { previous: 2, current: 3, next: 1 } },
      });

      see({ sessionInfo: withSession("Race") }, { SessionNum: 0 });
      expect(createGroup(byLaps).capture()().position).toBe(3);
    });

    it("goes by the session the replay is in", () => {
      const inReplay = { sessionInfo: withSession("Practice"), isOnScreen: true, isSavedReplay: true, position: at() };

      see(inReplay, { SessionNum: 1, ReplaySessionNum: 0 });
      expect(createGroup(byLaps).capture()().position).toBe(2);

      see(inReplay, { SessionNum: 0, ReplaySessionNum: 1 });
      expect(createGroup(byLaps).capture()().position).toBe(3);
    });

    it("knows no place for a car without one in the standings", () => {
      see({ sessionInfo: withSession("Practice") }, { SessionNum: 0, CarIdxPosition: [0, 0, 0, 0] });

      expect(createGroup(byLaps).capture()().position).toBeNull();
    });
  });

  it("knows no car with none on camera, and still where a step enters the order", () => {
    see({}, { CamCarIdx: -1 });

    expect(createGroup().capture()()).toMatchObject({
      carNumber: null,
      position: null,
      canShowMyCar: true,
      beside: { onTrack: null, byPosition: null },
    });

    // The pace car, which has no place.
    see({}, { CamCarIdx: 0 });
    expect(createGroup().capture()()).toMatchObject({
      position: null,
      beside: { byPosition: { previous: 3, current: null, next: 1 } },
    });
  });

  it("knows nothing with no session", () => {
    see({ sessionInfo: null }, null);

    expect(createGroup().capture()()).toEqual({
      ...UNKNOWN_CAMERA,
      carNumber: null,
      position: null,
      canShowMyCar: false,
      beside: { onTrack: null, byNumber: null, byPosition: null },
    });
  });

  it("says nothing of the other cars in a replay scrubbed back in a live session", () => {
    see({ isOnScreen: true, position: at() }, { ReplayFrameNumEnd: 50_000 });

    expect(createGroup().capture()()).toMatchObject({
      carNumber: "7",
      position: null,
      beside: { onTrack: null, byNumber: {}, byPosition: null },
    });

    see({ isOnScreen: true, isSavedReplay: true, position: at() }, { ReplayFrameNumEnd: 50_000 });
    expect(createGroup().capture()().position).toBe(2);
  });

  it("keeps everything on a tick read mid-seek", () => {
    const group = createGroup();

    see({ isOnScreen: true, isSavedReplay: true, position: at() });

    const before = group.capture()();

    see({ isOnScreen: true, isSavedReplay: true }, { CamCarIdx: 3 });
    expect(group.capture()()).toEqual(before);
  });

  it("knows no car on a tick read mid-seek with nothing seen before", () => {
    see({ isOnScreen: true, isSavedReplay: true }, { CamCarIdx: 3 });

    expect(createGroup().capture()()).toEqual({
      ...UNKNOWN_CAMERA,
      carNumber: null,
      position: null,
      canShowMyCar: true,
      beside: { onTrack: null, byNumber: null, byPosition: null },
    });
  });

  it("forgets the car once nobody listens, since the replay may be left and another opened unseen", () => {
    const group = createGroup();
    const stop = group.signal.onChange(() => {});

    see({ isOnScreen: true, isSavedReplay: true, position: at() });
    expect(group.capture()().carNumber).toBe("7");
    stop();
    see({ isOnScreen: true, isSavedReplay: true });

    expect(group.capture()().carNumber).toBeNull();
  });

  it("keeps the later of two states through a move, whichever is read first", () => {
    const group = createGroup();

    see({ isOnScreen: true, isSavedReplay: true, position: at() });
    const first = group.capture();
    see({ isOnScreen: true, isSavedReplay: true, position: at() }, { CamCarIdx: 3 });
    const second = group.capture();

    first();
    second();
    see({ isOnScreen: true, isSavedReplay: true });

    expect(group.capture()().carNumber).toBe("12");
  });

  it("keeps the place of the same car while the replay is on its way, but not its neighbours on the track", () => {
    const group = createGroup();

    see({ isOnScreen: true, isSavedReplay: true, position: at() });
    group.capture()();
    see({ isOnScreen: true, isSavedReplay: true, position: at(true) }, { CarIdxPosition: [0, 3, 2, 1] });
    expect(group.capture()()).toMatchObject({
      position: 2,
      beside: { onTrack: null, byPosition: ON_CAMERA.beside.byPosition },
    });

    see({ isOnScreen: true, isSavedReplay: true, position: at(true) }, { CamCarIdx: 3 });
    expect(group.capture()()).toMatchObject({ carNumber: "12", position: null, beside: { byPosition: null } });
  });

  it("keeps no place from before a change that nobody read", () => {
    const group = createGroup();
    const stop = group.signal.onChange(() => {});

    see({ isOnScreen: true, isSavedReplay: true, position: at() });
    expect(group.capture()().position).toBe(2);

    // Another page is up: the car loses a place, and then a jump begins.
    see({ isOnScreen: true, isSavedReplay: true, position: at() }, { CarIdxPosition: [0, 3, 2, 1] });
    replayChanged();
    see({ isOnScreen: true, isSavedReplay: true, position: at(true) }, { CarIdxPosition: [0, 3, 2, 1] });
    replayChanged();
    expect(group.capture()().position).toBeNull();
    stop();
  });

  it("keeps no place from a state that is first read after a change", () => {
    const group = createGroup();
    const stop = group.signal.onChange(() => {});

    see({ isOnScreen: true, isSavedReplay: true, position: at() });
    const readLate = group.capture();

    see({ isOnScreen: true, isSavedReplay: true, position: at() }, { CarIdxPosition: [0, 3, 2, 1] });
    replayChanged();
    expect(readLate().position).toBe(2);
    see({ isOnScreen: true, isSavedReplay: true, position: at(true) }, { CarIdxPosition: [0, 3, 2, 1] });
    replayChanged();
    expect(group.capture()().position).toBeNull();
    stop();
  });

  it("holds what it was captured from", () => {
    const read = createGroup().capture();

    see({}, { CamCarIdx: 3 });
    expect(read().carNumber).toBe("7");
  });

  it("holds the place it kept through a move, whatever is read after", () => {
    const group = createGroup();
    const inReplay = { isOnScreen: true, isSavedReplay: true };

    see({ ...inReplay, position: at() });
    group.capture()();
    see({ ...inReplay, position: at(true) });

    const onItsWay = group.capture();

    see({ ...inReplay, position: at() }, { CarIdxPosition: [0, 3, 2, 1] });
    expect(group.capture()().position).toBe(3);
    expect(onItsWay().position).toBe(2);
  });

  it("follows the order the plugin ranks after the replay has told of the tick", () => {
    let ranked = [0, 3, 2, 1];
    const group = createGroup(() => ranked);
    let read = group.capture();
    const stop = group.signal.onChange(() => {
      read = group.capture();
    });

    see({ isOnScreen: true, isSavedReplay: true, position: at() });
    replayChanged();
    expect(read().position).toBe(3);

    // The same telemetry, so the replay has nothing more to tell.
    ranked = [0, 1, 2, 3];
    tick();
    expect(read().position).toBe(1);
    stop();
  });

  it("tells of every tick and of every change of the replay", () => {
    const listener = vi.fn();
    const stop = createGroup().signal.onChange(listener);

    tick();
    expect(listener).toHaveBeenCalledTimes(1);

    see({ isOnScreen: true, position: at() });
    tick();
    expect(listener).toHaveBeenCalledTimes(2);
    replayChanged();
    expect(listener).toHaveBeenCalledTimes(3);

    stop();
    see({});
    tick();
    replayChanged();
    expect(listener).toHaveBeenCalledTimes(3);
  });
});

describe("the camera itself", () => {
  const CAMERAS = {
    ...SESSION,
    CameraInfo: {
      Groups: [
        { GroupNum: 3, GroupName: "Pit Lane2", Cameras: [{ CameraNum: 1, CameraName: "Lane" }] },
        {
          GroupNum: 2,
          GroupName: "TV1",
          Cameras: [
            { CameraNum: 3, CameraName: "C" },
            { CameraNum: 1, CameraName: "A" },
            { CameraNum: 2, CameraName: "B" },
          ],
        },
      ],
    },
  };
  const seeCamera = (CamGroupNumber: number, CamCameraNumber: number, sessionInfo: object = CAMERAS) =>
    see({ sessionInfo }, { CamGroupNumber, CamCameraNumber });

  it("is named by the session, its groups in iRacing's order", () => {
    seeCamera(2, 3);
    expect(createGroup().capture()()).toMatchObject({
      group: "TV1",
      groups: ["TV1", "Pit Lane 2"],
      subCamera: "C",
      subCamerasBeside: { previous: "B", next: "A" },
    });
  });

  it("has none beside it in a group of one, and the ends of the list when the list lacks it", () => {
    seeCamera(3, 1);
    expect(createGroup().capture()()).toMatchObject({
      group: "Pit Lane 2",
      subCamera: "Lane",
      subCamerasBeside: null,
    });

    seeCamera(2, 9);
    expect(createGroup().capture()()).toMatchObject({
      subCamera: null,
      subCamerasBeside: { previous: "C", next: "A" },
    });
  });

  it("is unknown for a group the session does not list", () => {
    seeCamera(8, 1);
    expect(createGroup().capture()()).toMatchObject({ group: null, subCamera: null, subCamerasBeside: null });
  });

  it("keeps the name of a group already named while the list can't be read, for as long as the camera stays on it", () => {
    const group = createGroup();
    const end = group.signal.onChange(() => {});

    seeCamera(2, 1);
    group.capture()();
    tick();
    seeCamera(2, 1, SESSION);
    expect(group.capture()()).toMatchObject({ group: "TV1", groups: null });
    tick();
    seeCamera(3, 1, SESSION);
    expect(group.capture()().group).toBeNull();

    seeCamera(2, 1);
    group.capture()();
    end();
    seeCamera(2, 1, SESSION);
    expect(group.capture()().group).toBeNull();
  });

  it("forgets the name of the group once the sim has gone, since the next session may number them otherwise", () => {
    const group = createGroup();

    group.signal.onChange(() => {});
    seeCamera(2, 1);
    group.capture()();
    see({ sessionInfo: null }, null);
    tick();
    seeCamera(2, 1, SESSION);

    expect(group.capture()().group).toBeNull();
  });
});
