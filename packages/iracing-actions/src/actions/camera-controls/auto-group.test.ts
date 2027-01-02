import { createIracingCommander } from "@iracedeck/deck-iracing";
import { CAR_CYCLE_BINDING_KEYS } from "@iracedeck/deck-iracing/car-cycle-bindings";
import {
  type CarPickReads,
  noteCameraKeyTap,
  sendCarNumber,
  sendCarNumberStep,
  sendFocusOn,
  sendMarkerView,
  sendMyCar,
  sendSwitchByCarNumber,
  sendSwitchByPosition,
} from "@iracedeck/deck-iracing/car-picks";
import {
  CameraCommand,
  CameraFocusMode,
  type INativeSDK,
  initialReplayState,
  type ReplayState,
  type TelemetryCallback,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import type { CameraSwitchOptions } from "@iracedeck/replay-engine";
import { resetEngine } from "@iracedeck/replay-engine/testing";
import type { SendOptionsFor, SimIntent } from "@iracedeck/sim-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REPLAY_CONTROL_COMMANDS, REPLAY_DIAL_GESTURE_COMMANDS } from "../replay-control/replay-control-commands.js";
import type { AutoGroupPick } from "./auto-group-pick.js";
import {
  _resetAutoGroup,
  AUTO_GROUP_FOCUS_ECHO_MS,
  AUTO_GROUP_HOLD_RETRY_MS,
  AUTO_GROUP_OWN_ECHO_MS,
  AUTO_GROUP_PICK_ECHO_MS,
  AUTO_GROUP_POLL_MS,
  AUTO_GROUP_SUBSCRIBER_ID,
  autoGroupOwner,
  isAutoGroupOwner,
  onAutoGroupChange,
  stopAutoGroup,
  toggleAutoGroup,
  updateAutoGroupSettings,
} from "./auto-group.js";

/** A stand-in SDK controller: one callback per subscriber id, delivered at once on subscribe, as `SDKController` does. */
class FakeController {
  telemetry: TelemetryData | null = null;
  sessionInfo: unknown = null;
  readonly callbacks = new Map<string, TelemetryCallback>();
  readonly subscribe = vi.fn((id: string, callback: TelemetryCallback) => {
    this.callbacks.set(id, callback);
    callback(this.telemetry, this.telemetry !== null);
  });
  readonly unsubscribe = vi.fn((id: string) => {
    this.callbacks.delete(id);
  });
  readonly getCurrentTelemetry = vi.fn(() => this.telemetry);
  readonly getSessionInfo = vi.fn(() => this.sessionInfo);
  /** The debounced replay state's fields a test sets; live by default. */
  replay: Partial<ReplayState> = {};
  readonly getReplayState = vi.fn((): ReplayState => ({ ...initialReplayState(), ...this.replay }));

  /** Sets the camera without a tick, as iRacing does between two deliveries. */
  setCamera(car: number, group: number, extra: Partial<TelemetryData> = {}): void {
    this.telemetry = { CamCarIdx: car, CamGroupNumber: group, ...extra } as TelemetryData;
  }

  /** One delivery to every subscriber. */
  tick(telemetry: TelemetryData | null = this.telemetry): void {
    this.telemetry = telemetry;

    for (const callback of [...this.callbacks.values()]) callback(telemetry, telemetry !== null);
  }

  /** Moves the camera and delivers the tick. */
  camera(car: number, group: number, extra: Partial<TelemetryData> = {}): void {
    this.setCamera(car, group, extra);
    this.tick();
  }
}

type SwitchRequest = { send: () => unknown; options: CameraSwitchOptions };

const { engine, fake, switchNum, switchPos, director } = vi.hoisted(() => {
  const state = {
    /** When false, `requestCameraSwitch` holds each request in `held` instead of sending it. */
    sendAtOnce: true,
    held: [] as SwitchRequest[],
    /** When true, `requestCameraSwitch` is the engine's real waiter (`actual`), recorded all the same. */
    real: false,
    actual: null as ((send: () => unknown, options: CameraSwitchOptions) => Promise<void>) | null,
  };

  return {
    engine: {
      state,
      requestCameraSwitch: vi.fn((send: () => unknown, options: CameraSwitchOptions): Promise<void> => {
        if (state.real && state.actual !== null) return state.actual(send, options);

        if (state.sendAtOnce) send();
        else state.held.push({ send, options });

        return Promise.resolve();
      }),
    },
    fake: {
      controller: null as unknown as FakeController,
      /** When set, `getCommands().camera` is this real `CameraCommand` rather than the stand-in. */
      realCamera: null as unknown,
    },
    switchNum: vi.fn((_carNumberRaw: number, _group: number, _camera: number) => true),
    switchPos: vi.fn((_position: number, _group: number, _camera: number) => true),
    /** What the stand-in's `focusModeInEffect` reads (#1656). */
    director: { focus: null as number | null },
  };
});

// The SDK accessors in their own module, where the action and the shared car picks both read them.
vi.mock("@iracedeck/deck-iracing/sdk-singleton", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getController: () => fake.controller,
  getCommands: () => ({
    camera: fake.realCamera ?? {
      switchNum,
      switchPos,
      focusModeInEffect: () => director.focus,
      noteCarKeyTapped: () => {
        director.focus = null;
      },
    },
  }),
}));

vi.mock("@iracedeck/replay-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/replay-engine")>();

  engine.state.actual = actual.requestCameraSwitch;

  return { ...actual, requestCameraSwitch: engine.requestCameraSwitch };
});

/** The track's camera groups, numbered as the sim numbers them. */
const GROUPS = ["Nose", "Cockpit", "TV1", "TV2", "TV3", "Chase"];
const G = Object.fromEntries(GROUPS.map((name, i) => [name, i + 1])) as Record<string, number>;

/** Every car's `CarNumberRaw` is 100 + its index; car 9 has none. */
function sessionInfo(groups: readonly string[] = GROUPS): unknown {
  return {
    CameraInfo: { Groups: groups.map((GroupName) => ({ GroupNum: G[GroupName] ?? 99, GroupName })) },
    DriverInfo: {
      Drivers: [0, 1, 2, 3, 4, 5, 6, 7, 8].map((CarIdx) => ({
        CarIdx,
        CarNumber: String(100 + CarIdx),
        CarNumberRaw: 100 + CarIdx,
      })),
    },
  };
}

function spyLogger(): ILogger {
  const logger: ILogger = {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    withLevel: () => logger,
    createScope: () => logger,
  };

  return logger;
}

/** Some time passing: long enough for anything sent late, or twice, to show. */
const LATER_MS = 250;
const TVS = ["TV1", "TV2", "TV3"];
let logger: ILogger;
let unsubscribers: Array<() => void>;

function start(owner = "key-a", names: readonly string[] = TVS, pick: AutoGroupPick = "in-order") {
  return toggleAutoGroup({ owner, names, pick, logger });
}

/** Moves the camera to `car` and lets some time pass. */
function landOn(car: number, group = fake.controller.telemetry?.CamGroupNumber ?? G.Nose): void {
  fake.controller.camera(car, group);
  vi.advanceTimersByTime(LATER_MS);
}

/** The groups switched to so far, by name. */
function switchedGroups(): string[] {
  return switchNum.mock.calls.map(([, group]) => GROUPS[group - 1]);
}

/** Has the sim apply each switch the run sent, as iRacing does on the next tick. */
function applySwitches(): void {
  switchNum.mockImplementation((_car, group) => {
    const car = fake.controller.telemetry?.CamCarIdx ?? 0;

    fake.controller.setCamera(car, group);

    return true;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  switchNum.mockImplementation(() => true);
  switchPos.mockImplementation(() => true);
  director.focus = null;
  fake.realCamera = null;
  fake.controller = new FakeController();
  fake.controller.sessionInfo = sessionInfo();
  fake.controller.setCamera(1, G.Nose);
  engine.state.sendAtOnce = true;
  engine.state.held = [];
  engine.state.real = false;
  logger = spyLogger();
  unsubscribers = [];
  _resetAutoGroup();
});

afterEach(() => {
  for (const unsubscribe of unsubscribers) unsubscribe();

  _resetAutoGroup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("auto group triggers", () => {
  it("records the car on start and sends nothing", () => {
    expect(start()).toBe("started");
    expect(fake.controller.subscribe).toHaveBeenCalledWith(AUTO_GROUP_SUBSCRIBER_ID, expect.any(Function));

    vi.advanceTimersByTime(LATER_MS * 10);
    fake.controller.tick();
    vi.advanceTimersByTime(LATER_MS * 10);

    expect(engine.requestCameraSwitch).not.toHaveBeenCalled();
    expect(switchNum).not.toHaveBeenCalled();
  });

  it("sends one switch on the reading that shows a new car, keeping the car", () => {
    start();
    fake.controller.camera(4, G.Nose);

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);

    vi.advanceTimersByTime(LATER_MS * 4);
    expect(switchNum).toHaveBeenCalledTimes(1);
  });

  it("builds the switch from the camera as it is when it goes out", () => {
    engine.state.sendAtOnce = false;
    start();
    fake.controller.camera(4, G.Nose);
    // The group changes while the switch waits: the send reads it fresh.
    fake.controller.setCamera(4, G.TV1);
    engine.state.held[0].send();

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV2, 0);
  });

  describe("a car change no tick delivers (a paused replay's frozen tick)", () => {
    it("is seen by the fresh read, and the switch goes out once, on that read", () => {
      start();
      // iRacing moves the camera under a frozen tick: no delivery.
      fake.controller.setCamera(4, G.Nose);

      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS - 1);
      expect(switchNum).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);

      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS * 20);
      expect(switchNum).toHaveBeenCalledTimes(1);
    });

    it("keeps the car the start saw as the baseline: the first fresh read of it is no change", () => {
      start();
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS * 10);

      expect(fake.controller.getCurrentTelemetry).toHaveBeenCalled();
      expect(engine.requestCameraSwitch).not.toHaveBeenCalled();
    });

    it("sends once when a tick sees the change first and the fresh read sees it again", () => {
      start();
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS - 50);
      // The tick lands 50 ms before the next fresh read.
      fake.controller.camera(4, G.Nose);

      vi.advanceTimersByTime(LATER_MS);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);

      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS * 20);
      expect(switchNum).toHaveBeenCalledTimes(1);
    });

    it("sends once when the fresh read sees the change first and a tick then delivers it", () => {
      start();
      fake.controller.setCamera(4, G.Nose);
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS);
      vi.advanceTimersByTime(100);
      // The delivery of the same car 100 ms on is no new change.
      fake.controller.tick();

      vi.advanceTimersByTime(LATER_MS - 100);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);

      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS * 20);
      expect(switchNum).toHaveBeenCalledTimes(1);
    });

    it("carries on through a replace, recording the car anew for the new owner", () => {
      start("key-a");
      start("key-b");

      // The first read after the replace records the car the camera is on.
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS);
      expect(engine.requestCameraSwitch).not.toHaveBeenCalled();

      fake.controller.setCamera(4, G.Nose);
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS + LATER_MS);

      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it("changes nothing when the fresh read throws, and carries on", () => {
      start();
      fake.controller.getCurrentTelemetry.mockImplementationOnce(() => {
        throw new Error("read failed");
      });
      fake.controller.setCamera(4, G.Nose);

      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS);
      expect(autoGroupOwner()).toBe("key-a");

      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS + LATER_MS);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it.each([
      ["a stop", () => stopAutoGroup()],
      ["a plugin-start reset", () => _resetAutoGroup()],
    ])("is read no more after %s", (_label, end) => {
      start();
      expect(vi.getTimerCount()).toBe(1);

      end();
      expect(vi.getTimerCount()).toBe(0);

      fake.controller.getCurrentTelemetry.mockClear();
      fake.controller.setCamera(4, G.Nose);
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS * 20);

      expect(fake.controller.getCurrentTelemetry).not.toHaveBeenCalled();
      expect(engine.requestCameraSwitch).not.toHaveBeenCalled();
    });

    it("leaves one interval when started again after a stop", () => {
      start();
      stopAutoGroup();
      start();

      expect(vi.getTimerCount()).toBe(1);
    });

    it("starts no interval when the subscription throws", () => {
      fake.controller.subscribe.mockImplementationOnce(() => {
        throw new Error("no SDK");
      });

      expect(() => start()).toThrow("no SDK");
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  it("goes through the replay engine's camera-switch waiter as a yielding switch of the angle only", () => {
    start();
    landOn(4);

    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(1);

    const options = engine.requestCameraSwitch.mock.calls[0][1];

    // The waiter keeps the "a user's switch comes first" rule for a yielding switch (decision 4).
    expect(options).toMatchObject({
      yields: true,
      interruptsWalks: false,
      label: "Camera controls",
      name: "auto group",
      logger,
    });
    expect(options.stillValid()).toBe(true);
  });

  it("says how long ago the latest car change was, so a user's switch since then drops it (second read)", () => {
    start();
    fake.controller.camera(4, G.Nose);
    vi.advanceTimersByTime(100);
    // The car moves again: the trigger is this change, not the first.
    fake.controller.camera(5, G.Nose);

    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(2);
    expect(engine.requestCameraSwitch.mock.calls[1][1].triggeredMsAgo).toBe(0);
    // The earliest it can have been is the last read that still showed the car before it, the tick of car 4.
    expect(engine.requestCameraSwitch.mock.calls[1][1].earliestTriggerMsAgo).toBe(100);
  });

  it("dates a change the fresh read noticed from the read before it that still showed the old car", () => {
    start();
    // The read at 200 still shows car 1.
    vi.advanceTimersByTime(AUTO_GROUP_POLL_MS);
    vi.advanceTimersByTime(20);
    // iRacing moves the camera under a frozen tick; the read at 400 sees it.
    fake.controller.setCamera(4, G.Nose);
    vi.advanceTimersByTime(AUTO_GROUP_POLL_MS - 20 + LATER_MS);

    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(1);

    const options = engine.requestCameraSwitch.mock.calls[0][1];

    expect(options.triggeredMsAgo).toBe(0);
    expect(options.earliestTriggerMsAgo).toBe(AUTO_GROUP_POLL_MS);
  });

  it("keeps the earlier bound on the last read that showed a car: a read with no car moves neither time", () => {
    start();
    vi.advanceTimersByTime(AUTO_GROUP_POLL_MS);
    // iRacing gone for one read: it shows nothing, so the read at 200 stays the last that showed car 1.
    fake.controller.telemetry = null;
    vi.advanceTimersByTime(AUTO_GROUP_POLL_MS);
    fake.controller.setCamera(4, G.Nose);
    vi.advanceTimersByTime(AUTO_GROUP_POLL_MS + LATER_MS);

    const options = engine.requestCameraSwitch.mock.calls[0][1];

    expect(options.triggeredMsAgo).toBe(0);
    expect(options.earliestTriggerMsAgo).toBe(2 * AUTO_GROUP_POLL_MS);
  });

  it("dates the change the send-time read finds from the read before it", () => {
    engine.state.sendAtOnce = false;
    start();
    landOn(4);

    // A tick on car 4, then the camera reaches car 5 unseen; the send-time read finds it 30 ms on.
    fake.controller.tick();
    vi.advanceTimersByTime(30);
    fake.controller.setCamera(5, G.Nose);
    engine.state.held[0].send();
    vi.advanceTimersByTime(LATER_MS);

    const options = engine.state.held[1].options;

    expect(options.triggeredMsAgo).toBe(0);
    expect(options.earliestTriggerMsAgo).toBe(30);
  });

  describe("a user's switch around a car change, against the engine's real waiter", () => {
    beforeEach(() => {
      engine.state.real = true;
      resetEngine({ now: () => Date.now(), inReplay: () => true });
    });

    afterEach(() => {
      resetEngine();
    });

    /** A user's switch through the real waiter: of the angle only (Cycle Camera), or of the car (Next Car). */
    function userSwitch(kind: "angle" | "car", send: () => unknown = () => {}): void {
      void engine.requestCameraSwitch(send, {
        by: kind === "angle" ? "camera-controls cycle-camera" : "camera-controls cycle-track-order",
        interruptsWalks: kind === "angle" ? false : undefined,
        label: "Camera controls",
        name: kind === "angle" ? "next camera" : "next car",
        asked: "key",
        surface: "the key",
        stillValid: () => true,
        logger,
      });
    }

    /**
     * CodeRabbit's timeline on a paused replay, from the read at 200 that
     * still shows car 1: the camera moves to car 4 at +20 (no tick), the
     * user's switch goes out at +100, and the read at 400 sees car 4.
     */
    function pausedReplayTimeline(kind: "angle" | "car"): void {
      start();
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS);

      if (kind === "angle") {
        vi.advanceTimersByTime(20);
        fake.controller.setCamera(4, G.Nose);
        vi.advanceTimersByTime(80);
        userSwitch("angle");
      } else {
        vi.advanceTimersByTime(100);
        // The user's Next Car is what moves the camera, still with no tick.
        userSwitch("car", () => fake.controller.setCamera(4, G.Nose));
      }

      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS - 100);
      // The read at 400 saw car 4, and asked for its switch.
      vi.advanceTimersByTime(LATER_MS);
    }

    it("drops the automatic switch when the user picked an angle after the car changed but before the read saw it", () => {
      pausedReplayTimeline("angle");

      expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(2);
      expect(switchNum).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        "Camera controls: automatic switch dropped (auto group), the next camera switch, of the angle only, went out when what asked for it may already have happened",
      );
    });

    it("still switches the group for a car change the user's own Next Car made in that window", () => {
      pausedReplayTimeline("car");

      expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(2);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it("counts no angle pick from before the last read that showed the old car", () => {
      start();
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS - 50);
      // The user's pick at 150, then the read at 200 still on car 1.
      userSwitch("angle");
      vi.advanceTimersByTime(50 + 20);
      fake.controller.setCamera(4, G.Nose);
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS - 20 + LATER_MS);

      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it("keeps the switch for an angle pick before the last tick that still showed the old car", () => {
      start();
      vi.advanceTimersByTime(50);
      userSwitch("angle");
      vi.advanceTimersByTime(10);
      // A tick 10 ms later still shows car 1, so the pick came before the change.
      fake.controller.tick();
      vi.advanceTimersByTime(16);
      // iRacing's own move, delivered by the next tick.
      fake.controller.camera(4, G.Nose);
      vi.advanceTimersByTime(LATER_MS);

      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it("drops it for an angle pick between that tick and the tick that shows the new car: the change may have come first", () => {
      start();
      vi.advanceTimersByTime(40);
      fake.controller.tick();
      vi.advanceTimersByTime(10);
      userSwitch("angle");
      vi.advanceTimersByTime(16);
      fake.controller.camera(4, G.Nose);
      vi.advanceTimersByTime(LATER_MS);

      expect(switchNum).not.toHaveBeenCalled();
    });

    it("keeps an angle picked after a paused-replay car change that a tick, not the fresh read, delivers on resume", () => {
      start();
      // The read at 200 still shows car 1; the replay is paused, so no tick.
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS);
      vi.advanceTimersByTime(20);
      // iRacing moves the camera to car 4 at 220, unseen.
      fake.controller.setCamera(4, G.Nose);
      vi.advanceTimersByTime(80);
      // The user picks an angle at 300, for car 4.
      userSwitch("angle");
      vi.advanceTimersByTime(50);
      // Playback resumes: a tick at 350, before the read at 400, sees car 4.
      fake.controller.tick();
      vi.advanceTimersByTime(LATER_MS);

      expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(2);
      expect(switchNum).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        "Camera controls: automatic switch dropped (auto group), the next camera switch, of the angle only, went out when what asked for it may already have happened",
      );
    });

    it("switches the group for a change the user's Next Car made that the next tick delivered", () => {
      start();
      vi.advanceTimersByTime(50);
      userSwitch("car", () => fake.controller.setCamera(4, G.Nose));
      vi.advanceTimersByTime(16);
      fake.controller.tick();
      vi.advanceTimersByTime(LATER_MS);

      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it("drops it for any user's switch after a tick-delivered change, as before", () => {
      // Held for the replay exit, the switch is still to come when the user's goes out.
      director.focus = CameraFocusMode.FocusAtExiting;
      fake.controller.replay = { inReplay: true, tickReplayPlaying: false };
      start();
      fake.controller.camera(4, G.Nose);
      vi.advanceTimersByTime(100);
      userSwitch("car");
      director.focus = null;
      vi.advanceTimersByTime(AUTO_GROUP_HOLD_RETRY_MS);

      expect(switchNum).not.toHaveBeenCalled();
      expect(switchPos).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        "Camera controls: automatic switch dropped (auto group), the next car switch went out after what asked for it",
      );
    });
  });

  it("measures the age of the car change when a held switch is asked for again", () => {
    director.focus = CameraFocusMode.FocusAtExiting;
    fake.controller.replay = { inReplay: true, tickReplayPlaying: false };
    start();
    fake.controller.camera(4, G.Nose);
    // The run's clock runs on while the retry is late to fire.
    const clock = performance.now.bind(performance);

    vi.spyOn(performance, "now").mockImplementation(() => clock() + 40);
    vi.advanceTimersByTime(AUTO_GROUP_HOLD_RETRY_MS);

    expect(engine.requestCameraSwitch.mock.calls[1][1].triggeredMsAgo).toBe(AUTO_GROUP_HOLD_RETRY_MS + 40);
  });

  describe("a wall-clock step while a run is on (#1805)", () => {
    it.each([
      ["back", -3_600_000],
      ["forward", 3_600_000],
    ])("a step %s moves neither age of the car change: they are measured on a monotonic clock", (_name, step) => {
      start();
      vi.advanceTimersByTime(100);
      fake.controller.camera(4, G.Nose);
      vi.setSystemTime(Date.now() + step);
      vi.advanceTimersByTime(LATER_MS);

      const options = engine.requestCameraSwitch.mock.calls[0][1];

      expect(options.triggeredMsAgo).toBe(0);
      expect(options.earliestTriggerMsAgo).toBe(100);
    });
  });

  it("asks once per change, however long the switch then waits in the engine", () => {
    engine.state.sendAtOnce = false;
    start();
    landOn(4);
    vi.advanceTimersByTime(LATER_MS * 40);

    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(1);
    expect(engine.state.held).toHaveLength(1);
  });

  it("answers each car of a burst with one switch of its own (#1989)", () => {
    applySwitches();
    start();

    for (const car of [2, 3, 4]) {
      fake.controller.camera(car, fake.controller.telemetry?.CamGroupNumber ?? G.Nose);
      vi.advanceTimersByTime(20);
    }

    vi.advanceTimersByTime(LATER_MS * 10);
    expect(switchNum.mock.calls).toEqual([
      [102, G.TV1, 0],
      [103, G.TV2, 0],
      [104, G.TV3, 0],
    ]);
  });

  it("never triggers itself: the switch it sent keeps the car", () => {
    applySwitches();
    start();
    landOn(4);

    expect(fake.controller.telemetry).toMatchObject({ CamCarIdx: 4, CamGroupNumber: G.TV1 });

    for (let i = 0; i < 5; i++) {
      fake.controller.tick();
      vi.advanceTimersByTime(LATER_MS);
    }

    expect(switchNum).toHaveBeenCalledTimes(1);
  });

  it("does not trigger on a change of group alone", () => {
    start();
    fake.controller.camera(1, G.Chase);
    vi.advanceTimersByTime(LATER_MS * 4);

    expect(switchNum).not.toHaveBeenCalled();
  });

  it.each([
    ["a key or the sim, live", {}],
    ["a car change in a replay", { IsReplayPlaying: true }],
    ["the replay paused", { IsReplayPlaying: false, ReplayFrameNum: 1200 }],
  ] as Array<[string, Partial<TelemetryData>]>)("follows a car change from any source: %s", (_label, extra) => {
    start();
    fake.controller.camera(5, G.Nose, extra);
    vi.advanceTimersByTime(LATER_MS);

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(105, G.TV1, 0);
  });

  it("ignores a tick with no camera car", () => {
    start();
    fake.controller.tick({ CamGroupNumber: G.Nose } as TelemetryData);
    fake.controller.tick({ CamCarIdx: -1, CamGroupNumber: G.Nose } as TelemetryData);
    vi.advanceTimersByTime(LATER_MS * 4);

    expect(switchNum).not.toHaveBeenCalled();
  });

  it("records the first car seen when it starts with iRacing gone", () => {
    fake.controller.telemetry = null;
    start();
    fake.controller.camera(3, G.Nose);
    vi.advanceTimersByTime(LATER_MS * 4);

    expect(switchNum).not.toHaveBeenCalled();

    landOn(4);
    expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
  });

  describe("iRacing disconnected", () => {
    it("does nothing on a tick with no telemetry, and keeps the car it saw", () => {
      start();
      fake.controller.tick(null);
      vi.advanceTimersByTime(LATER_MS * 4);
      // Back on the same car: no change.
      fake.controller.camera(1, G.Nose);
      vi.advanceTimersByTime(LATER_MS * 4);

      expect(switchNum).not.toHaveBeenCalled();
      expect(autoGroupOwner()).toBe("key-a");
    });

    it("carries on after the reconnect", () => {
      start();
      fake.controller.tick(null);
      landOn(7);

      expect(switchNum).toHaveBeenCalledExactlyOnceWith(107, G.TV1, 0);
    });
  });
});

describe("auto group picking", () => {
  it("steps through the list in order across car changes, wrapping", () => {
    applySwitches();
    start();

    for (const car of [2, 3, 4, 5, 6]) landOn(car);

    expect(switchedGroups()).toEqual(["TV1", "TV2", "TV3", "TV1", "TV2"]);
  });

  it("keeps its place in order when a switch fails: the next car change offers the same group again", () => {
    start();
    switchNum.mockImplementationOnce(() => false);
    landOn(2);
    landOn(3);
    landOn(4);

    expect(switchedGroups()).toEqual(["TV1", "TV1", "TV2"]);
    expect(logger.info).toHaveBeenCalledWith("Automatic camera group switch failed");
  });

  it("keeps its place in order when a switch throws", () => {
    engine.state.sendAtOnce = false;
    start();
    switchNum.mockImplementationOnce(() => {
      throw new Error("broadcast failed");
    });
    landOn(2);

    // The waiter catches and logs the throw; here the held send is called by hand.
    expect(() => engine.state.held[0].send()).toThrow("broadcast failed");

    landOn(3);
    engine.state.held[1].send();

    expect(switchedGroups()).toEqual(["TV1", "TV1"]);
  });

  it("never repeats the camera's group in order: one step further when the camera is in the next", () => {
    start();
    landOn(2, G.TV1);

    expect(switchedGroups()).toEqual(["TV2"]);
  });

  it("skips names the track lacks", () => {
    applySwitches();
    fake.controller.sessionInfo = sessionInfo(["Nose", "Cockpit", "TV1", "TV3", "Chase"]);
    start();

    for (const car of [2, 3, 4]) landOn(car);

    expect(switchedGroups()).toEqual(["TV1", "TV3", "TV1"]);
  });

  it("picks at random from the groups the camera is not in", () => {
    applySwitches();
    const random = vi.spyOn(Math, "random");

    start("key-a", TVS, "random");
    random.mockReturnValue(0.99);
    landOn(2);
    // In TV3 now: the others are TV1 and TV2.
    random.mockReturnValue(0.99);
    landOn(3);
    random.mockReturnValue(0);
    landOn(4);

    expect(switchedGroups()).toEqual(["TV3", "TV2", "TV1"]);
  });

  it("never picks the camera's group at random", () => {
    applySwitches();
    start("key-a", TVS, "random");

    for (let car = 0; car < 9; car++) {
      const before = fake.controller.telemetry?.CamGroupNumber;
      const sentBefore = switchNum.mock.calls.length;

      landOn(car === fake.controller.telemetry?.CamCarIdx ? car + 1 : car);

      // Exactly one new switch per car change (#1805): none would pass a
      // check of the last switch alone, and so would two.
      expect(switchNum).toHaveBeenCalledTimes(sentBefore + 1);
      expect(switchNum.mock.lastCall?.[1]).not.toBe(before);
    }

    expect(switchNum).toHaveBeenCalledTimes(9);
  });

  it("switches to the one candidate when the camera is elsewhere, and sends nothing when it is in it", () => {
    start("key-a", ["TV2"]);
    landOn(2, G.Nose);
    expect(switchedGroups()).toEqual(["TV2"]);

    landOn(3, G.TV2);
    expect(switchedGroups()).toEqual(["TV2"]);
  });

  it("asks for no switch when the session has none of the list", () => {
    start("key-a", ["Blimp", "Gyro"]);
    landOn(2);

    expect(engine.requestCameraSwitch).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("Blimp, Gyro"));
  });

  it("asks for no switch with an empty list", () => {
    start("key-a", []);
    landOn(2);

    expect(engine.requestCameraSwitch).not.toHaveBeenCalled();
  });

  it("asks for no switch with no session's camera groups", () => {
    fake.controller.sessionInfo = null;
    start();
    landOn(2);

    expect(engine.requestCameraSwitch).not.toHaveBeenCalled();
  });

  it("sends nothing for a car with no car number", () => {
    start();
    landOn(9);

    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(1);
    expect(switchNum).not.toHaveBeenCalled();
    expect(logger.info).toHaveBeenCalledWith("Auto group switch skipped: the camera's car has no car number");
  });

  it("works out the candidates again when the switch goes out", () => {
    engine.state.sendAtOnce = false;
    start();
    landOn(2);

    expect(engine.state.held).toHaveLength(1);

    // A new session info while the switch waited behind a jump, without TV1.
    fake.controller.sessionInfo = sessionInfo(["Nose", "TV2", "TV3"]);
    engine.state.held[0].send();

    expect(switchedGroups()).toEqual(["TV2"]);
  });
});

describe("auto group under iRacing's director focus (#1656)", () => {
  const { FocusAtIncident, FocusAtLeader, FocusAtExiting } = CameraFocusMode;

  it.each([
    ["Most Exciting", FocusAtExiting],
    ["Leader", FocusAtLeader],
    ["Incident", FocusAtIncident],
  ])("with Focus on %s in effect, changes only the group: switchPos(<focus>, group, 0)", (_name, focus) => {
    director.focus = focus;
    start();
    landOn(4);

    expect(switchPos).toHaveBeenCalledExactlyOnceWith(focus, G.TV1, 0);
    expect(switchNum).not.toHaveBeenCalled();
  });

  it("with no focus in effect, keeps the car: switchNum(<car number>, group, 0)", () => {
    start();
    landOn(4);

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    expect(switchPos).not.toHaveBeenCalled();
  });

  it("reads the focus when the switch goes out, not when it was asked for", () => {
    engine.state.sendAtOnce = false;
    start();
    landOn(4);

    expect(engine.state.held).toHaveLength(1);

    // Focus on Most Exciting goes out while the switch waits behind a jump.
    director.focus = FocusAtExiting;
    engine.state.held[0].send();

    expect(switchPos).toHaveBeenCalledExactlyOnceWith(FocusAtExiting, G.TV1, 0);
    expect(switchNum).not.toHaveBeenCalled();
  });

  it("needs no car number under a focus: a car without one still gets its group", () => {
    director.focus = FocusAtExiting;
    start();
    landOn(9);

    expect(switchPos).toHaveBeenCalledExactlyOnceWith(FocusAtExiting, G.TV1, 0);
    expect(logger.info).not.toHaveBeenCalledWith("Auto group switch skipped: the camera's car has no car number");
  });

  it("picks In order as before, moving on after each switch that went out", () => {
    director.focus = FocusAtExiting;
    start();
    landOn(4);
    // The director's next picks, each past the echo window of the switch before.
    vi.advanceTimersByTime(AUTO_GROUP_FOCUS_ECHO_MS);
    landOn(5);
    vi.advanceTimersByTime(AUTO_GROUP_FOCUS_ECHO_MS);
    landOn(6);

    expect(switchPos.mock.calls.map(([, group]) => GROUPS[group - 1])).toEqual(["TV1", "TV2", "TV3"]);
  });

  it("leaves the place in the list when the focus switch failed", () => {
    director.focus = FocusAtExiting;
    switchPos.mockImplementationOnce(() => false);
    start();
    landOn(4);
    landOn(5);

    expect(switchPos.mock.calls.map(([, group]) => GROUPS[group - 1])).toEqual(["TV1", "TV1"]);
    expect(logger.info).toHaveBeenCalledWith("Automatic camera group switch failed");
  });

  it("says at debug which form went out", () => {
    director.focus = FocusAtExiting;
    start();
    landOn(4);

    expect(logger.info).toHaveBeenCalledWith("Camera group switched automatically");
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining("switchPos(FocusAtExiting), keeping the director focus"),
    );

    director.focus = null;
    landOn(5);

    expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("switchNum(carNumberRaw 105), keeping the car"));
  });

  describe("its own focus switch's echo (a re-pick on the group change)", () => {
    /** iRacing re-picking the car when the focus switch lands: the camera moves to `car` in the new group. */
    function repickOnFocusSwitch(car: number): void {
      switchPos.mockImplementation((_focus, group) => {
        fake.controller.setCamera(car, group);

        return true;
      });
    }

    it.each([
      ["Leader", FocusAtLeader],
      ["Incident", FocusAtIncident],
    ])("under Focus on %s, a re-pick inside the window is recorded and sends nothing: no loop", (_name, focus) => {
      director.focus = focus;
      repickOnFocusSwitch(7);
      start();
      landOn(4);
      expect(switchPos).toHaveBeenCalledTimes(1);

      // The next tick delivers the re-pick, then nothing changes for a while.
      vi.advanceTimersByTime(16);
      fake.controller.tick();
      vi.advanceTimersByTime(LATER_MS * 20);

      expect(switchPos).toHaveBeenCalledTimes(1);
      expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("taken as that switch's echo, nothing sent"));
    });

    it("a re-pick the fresh read notices under a frozen tick is an echo too", () => {
      director.focus = FocusAtLeader;
      repickOnFocusSwitch(7);
      start();
      landOn(4);
      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS * 10);

      expect(switchPos).toHaveBeenCalledTimes(1);
    });

    it("a genuine car change after the window still triggers, and is the new car's group change", () => {
      director.focus = FocusAtLeader;
      repickOnFocusSwitch(7);
      start();
      landOn(4);
      fake.controller.tick();
      switchPos.mockImplementation(() => true);
      vi.advanceTimersByTime(AUTO_GROUP_FOCUS_ECHO_MS);

      landOn(5);

      expect(switchPos.mock.calls.map(([, group]) => GROUPS[group - 1])).toEqual(["TV1", "TV2"]);
    });

    it("a user's switch to a car inside the window ends the focus, so its car change triggers", () => {
      director.focus = FocusAtLeader;
      start();
      landOn(4);
      vi.advanceTimersByTime(100);
      // The user's Next Car tap: the focus record ends, and the car changes.
      noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);
      landOn(5);

      expect(switchPos).toHaveBeenCalledTimes(1);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(105, G.TV2, 0);
    });

    it("a wall-clock step back does not stretch the window: a change a second on still triggers (#1805)", () => {
      director.focus = FocusAtLeader;
      start();
      landOn(4);
      // The system clock is set back an hour while the focus is in effect.
      vi.setSystemTime(Date.now() - 3_600_000);
      vi.advanceTimersByTime(AUTO_GROUP_FOCUS_ECHO_MS);
      landOn(5);

      expect(switchPos.mock.calls.map(([, group]) => GROUPS[group - 1])).toEqual(["TV1", "TV2"]);
    });

    it("a wall-clock step forward does not cut the window short: a re-pick inside it is still an echo (#1805)", () => {
      director.focus = FocusAtLeader;
      repickOnFocusSwitch(7);
      start();
      landOn(4);
      vi.setSystemTime(Date.now() + 3_600_000);
      vi.advanceTimersByTime(16);
      fake.controller.tick();
      vi.advanceTimersByTime(LATER_MS * 2);

      expect(switchPos).toHaveBeenCalledTimes(1);
    });

    it("a switch that keeps the car by number opens no window", () => {
      start();
      landOn(4);
      vi.advanceTimersByTime(100);
      landOn(5);

      expect(switchNum.mock.calls.map(([car]) => car)).toEqual([104, 105]);
    });

    it("a focus switch that failed opens no window", () => {
      director.focus = FocusAtLeader;
      switchPos.mockImplementationOnce(() => false);
      start();
      landOn(4);
      vi.advanceTimersByTime(100);
      landOn(5);

      expect(switchPos).toHaveBeenCalledTimes(2);
    });
  });

  describe("while the replay exit is unsettled (left with iRacing's own control, or a seek's blip)", () => {
    /** The debounced state still in a replay through the grace, the last tick already live. */
    function inExitGrace(): void {
      fake.controller.replay = { inReplay: true, tickReplayPlaying: false };
    }

    it("holds a focus switch: nothing goes out while the state is unsettled", () => {
      director.focus = FocusAtExiting;
      inExitGrace();
      start();
      landOn(4);
      vi.advanceTimersByTime(LATER_MS * 3);

      expect(switchPos).not.toHaveBeenCalled();
      expect(switchNum).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        "Auto group: the replay may just have been left, the switch waits for the replay state to settle",
      );
    });

    it("names the car once the grace runs out and the leave ends the focus (an exit to live)", () => {
      director.focus = FocusAtExiting;
      inExitGrace();
      start();
      landOn(4);
      vi.advanceTimersByTime(LATER_MS);

      // The grace runs out: the SDK's replay-left ends the focus, the state reads live.
      fake.controller.replay = {};
      director.focus = null;
      vi.advanceTimersByTime(LATER_MS);

      expect(switchPos).not.toHaveBeenCalled();
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it("keeps the focus once a replay tick shows the replay again (a seek's blip)", () => {
      director.focus = FocusAtExiting;
      inExitGrace();
      start();
      landOn(4);
      vi.advanceTimersByTime(LATER_MS);

      fake.controller.replay = { inReplay: true, tickReplayPlaying: true };
      vi.advanceTimersByTime(LATER_MS);

      expect(switchPos).toHaveBeenCalledExactlyOnceWith(FocusAtExiting, G.TV1, 0);
      expect(switchNum).not.toHaveBeenCalled();
    });

    it("still answers only its own car change: a later one while it waits takes over", () => {
      director.focus = FocusAtExiting;
      inExitGrace();
      start();
      landOn(4);
      fake.controller.camera(5, G.Nose);
      fake.controller.replay = { inReplay: true, tickReplayPlaying: true };
      vi.advanceTimersByTime(LATER_MS);

      expect(switchPos).toHaveBeenCalledExactlyOnceWith(FocusAtExiting, G.TV1, 0);
      expect(fake.controller.telemetry?.CamCarIdx).toBe(5);
    });

    it("does not hold a switch that keeps the car: with no focus there is nothing to turn on live", () => {
      inExitGrace();
      start();
      landOn(4);

      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it("does not hold one in a saved replay, which has no live to leave for", () => {
      director.focus = FocusAtExiting;
      fake.controller.replay = { inReplay: true, tickReplayPlaying: false, replayOnlySession: true };
      start();
      landOn(4);

      expect(switchPos).toHaveBeenCalledExactlyOnceWith(FocusAtExiting, G.TV1, 0);
    });
  });

  describe("over the SDK's real CameraCommand", () => {
    let camera: CameraCommand;

    beforeEach(() => {
      const native: INativeSDK = {
        startup: vi.fn(),
        shutdown: vi.fn(),
        isConnected: vi.fn(),
        getHeader: vi.fn(),
        getData: vi.fn(),
        waitForData: vi.fn(),
        getSessionInfoStr: vi.fn(),
        getVarHeaderEntry: vi.fn(),
        varNameToIndex: vi.fn(),
        broadcastMsg: vi.fn(),
        sendChatMessage: vi.fn(),
      };

      camera = new CameraCommand(native);
      fake.realCamera = camera;
      vi.spyOn(camera, "switchPos");
      vi.spyOn(camera, "switchNum");
    });

    /** Every `switchPos` / `switchNum` since the last clear, `switchPos` first. */
    function sends(): Array<[string, number, number, number]> {
      return [
        ...vi.mocked(camera.switchPos).mock.calls.map(([target, group, cam]): [string, number, number, number] => [
          "switchPos",
          target,
          group,
          cam,
        ]),
        ...vi.mocked(camera.switchNum).mock.calls.map(([target, group, cam]): [string, number, number, number] => [
          "switchNum",
          target,
          group,
          cam,
        ]),
      ];
    }

    function clearSends(): void {
      vi.mocked(camera.switchPos).mockClear();
      vi.mocked(camera.switchNum).mockClear();
    }

    it("after a Focus on Most Exciting press, every group switch is a switchPos, and the focus stays", () => {
      camera.focusOnMostExciting(G.Nose, 0);
      clearSends();
      start();
      landOn(4);
      vi.advanceTimersByTime(AUTO_GROUP_FOCUS_ECHO_MS);
      landOn(5);

      expect(sends()).toEqual([
        ["switchPos", FocusAtExiting, G.TV1, 0],
        ["switchPos", FocusAtExiting, G.TV2, 0],
      ]);
      expect(camera.focusModeInEffect()).toBe(FocusAtExiting);
    });

    it("a switch to a car in between ends it: the next group switch keeps the car", () => {
      camera.focusOnMostExciting(G.Nose, 0);
      start();
      landOn(4);

      // The user picks car 6 (Focus Your Car, Switch by Car Number, Race Admin, ...).
      camera.switchNum(106, G.TV1, 0);
      clearSends();
      landOn(6, G.TV1);

      expect(sends()).toEqual([["switchNum", 106, G.TV2, 0]]);
    });

    it("a Cycle Camera in between ends it too: it targets the camera's car", () => {
      camera.focusOnLeader(G.Nose, 0);
      start();
      camera.cycleCamera(4, G.Nose, 1);
      clearSends();
      landOn(4);

      expect(sends()).toEqual([["switchNum", 104, G.TV1, 0]]);
    });

    it("a Next / Previous Car key tap in between ends it", () => {
      camera.focusOnIncident(G.Nose, 0);
      start();
      noteCameraKeyTap(CAR_CYCLE_BINDING_KEYS.next);
      clearSends();
      landOn(4);

      expect(sends()).toEqual([["switchNum", 104, G.TV1, 0]]);
    });

    it("a fresh CameraCommand (a plugin start) has none: the group switch keeps the car", () => {
      start();
      landOn(4);

      expect(sends()).toEqual([["switchNum", 104, G.TV1, 0]]);
    });

    // The car picks moved to Replay Control (#1806, spec decision 6): the
    // director record is the SDK's, whichever action sends the focus, so a
    // Focus on * from Replay Control's key counts exactly as one from Camera
    // Controls' does, with no change to Auto Group.
    describe("a focus sent from Replay Control (#1806)", () => {
      const FOCUS_MODES = [
        ["focus-on-leader", FocusAtLeader],
        ["focus-on-incident", FocusAtIncident],
        ["focus-on-most-exciting", FocusAtExiting],
      ] as const;

      /** What a press of Replay Control's key or dial asks of the sim, as the action sends it. */
      function ask<Intent extends SimIntent>(intent: Intent, value?: string, isDial = false): Promise<unknown> {
        return createIracingCommander(logger, { racePositions: () => null }).send(intent, {
          origin: { contextId: "rc", isDial },
          value,
        } as unknown as SendOptionsFor<Intent>);
      }

      it.each(FOCUS_MODES)("a Replay Control %s key press keeps the director", async (mode, focus) => {
        await ask(REPLAY_CONTROL_COMMANDS[mode].intent);

        // Through the engine's camera-switch waiter, as every camera key goes.
        expect(engine.requestCameraSwitch).toHaveBeenCalledOnce();
        expect(camera.focusModeInEffect()).toBe(focus);

        clearSends();
        start();
        landOn(4);

        expect(sends()).toEqual([["switchPos", focus, G.TV1, 0]]);
        expect(camera.focusModeInEffect()).toBe(focus);
      });

      it.each(FOCUS_MODES)("a Replay Control dial's %s gesture keeps the director", async (mode, focus) => {
        await ask(REPLAY_DIAL_GESTURE_COMMANDS[mode].intent, undefined, true);

        expect(engine.requestCameraSwitch).toHaveBeenCalledOnce();
        expect(camera.focusModeInEffect()).toBe(focus);

        clearSends();
        start();
        landOn(4);

        expect(sends()).toEqual([["switchPos", focus, G.TV1, 0]]);
      });

      it.each(FOCUS_MODES)("the shared sendFocusOn both actions call keeps it for %s", (mode, focus) => {
        sendFocusOn(mode, {
          logger,
          telemetry: () => fake.controller.getCurrentTelemetry(),
          sessionInfo: () => fake.controller.getSessionInfo(),
        });

        expect(camera.focusModeInEffect()).toBe(focus);

        clearSends();
        start();
        landOn(4);

        expect(sends()).toEqual([["switchPos", focus, G.TV1, 0]]);
      });

      it("a Replay Control Switch by Car Number key in between ends it: the group switch keeps the car", async () => {
        camera.focusOnLeader(G.Nose, 0);
        await ask("camera.carNumber", "106");

        expect(camera.focusModeInEffect()).toBeNull();

        clearSends();
        start();
        landOn(6);

        expect(sends()).toEqual([["switchNum", 106, G.TV1, 0]]);
      });
    });
  });
});

describe("auto group ownership", () => {
  it("is off at plugin start", () => {
    start();
    _resetAutoGroup();

    expect(autoGroupOwner()).toBeNull();
    expect(isAutoGroupOwner("key-a")).toBe(false);

    landOn(4);
    expect(switchNum).not.toHaveBeenCalled();
  });

  it("starts with the pressing context as owner, and only that context reads as on", () => {
    start("key-a");

    expect(autoGroupOwner()).toBe("key-a");
    expect(isAutoGroupOwner("key-a")).toBe(true);
    expect(isAutoGroupOwner("key-b")).toBe(false);
    expect(isAutoGroupOwner("dial-c")).toBe(false);
  });

  it("stops on a press of the active owner: no subscription, no send", () => {
    start("key-a");

    expect(start("key-a")).toBe("stopped");
    expect(autoGroupOwner()).toBeNull();
    expect(fake.controller.unsubscribe).toHaveBeenCalledWith(AUTO_GROUP_SUBSCRIBER_ID);
    expect(fake.controller.callbacks.has(AUTO_GROUP_SUBSCRIBER_ID)).toBe(false);

    fake.controller.camera(4, G.Nose);
    vi.advanceTimersByTime(LATER_MS * 4);
    expect(engine.requestCameraSwitch).not.toHaveBeenCalled();
  });

  it("stopAutoGroup stops it, and does nothing when it is off", () => {
    start("key-a");
    stopAutoGroup();
    stopAutoGroup();

    expect(autoGroupOwner()).toBeNull();
    expect(fake.controller.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("is replaced by a press on another key or dial, which takes over with its own list", () => {
    applySwitches();
    start("key-a", ["TV1", "TV2"]);
    landOn(2);

    expect(start("dial-b", ["Chase", "Cockpit"])).toBe("replaced");
    expect(autoGroupOwner()).toBe("dial-b");
    expect(isAutoGroupOwner("key-a")).toBe(false);
    // The subscription carries on.
    expect(fake.controller.subscribe).toHaveBeenCalledTimes(1);
    expect(fake.controller.unsubscribe).not.toHaveBeenCalled();

    // The first tick after the replace records the car, even a new one.
    fake.controller.camera(5, G.TV1);
    vi.advanceTimersByTime(LATER_MS * 4);
    expect(switchedGroups()).toEqual(["TV1"]);

    landOn(6);
    expect(switchedGroups()).toEqual(["TV1", "Cockpit"]);
  });

  it("drops the held switch of the run it replaced", () => {
    director.focus = CameraFocusMode.FocusAtExiting;
    fake.controller.replay = { inReplay: true, tickReplayPlaying: false };
    start("key-a");
    fake.controller.camera(4, G.Nose);
    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(1);

    start("key-b");
    vi.advanceTimersByTime(AUTO_GROUP_HOLD_RETRY_MS * 4);

    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(1);
  });

  it("a second press on the replaced key takes it back rather than stopping it", () => {
    start("key-a");
    start("key-b");

    expect(start("key-a")).toBe("replaced");
    expect(autoGroupOwner()).toBe("key-a");
  });

  it.each([
    ["stopped", () => stopAutoGroup()],
    ["replaced", () => start("key-b")],
  ])("drops a switch waiting behind a jump once the run is %s", (_label, change) => {
    engine.state.sendAtOnce = false;
    start("key-a");
    landOn(4);

    const { options } = engine.state.held[0];

    expect(options.stillValid()).toBe(true);

    change();
    expect(options.stillValid()).toBe(false);

    // Even sent anyway, it sends nothing.
    engine.state.held[0].send();
    expect(switchNum).not.toHaveBeenCalled();
  });

  describe("a switch waiting behind a hold answers its own car change only", () => {
    /** Ends the hold on request `index` as the engine's waiter does: asks `stillValid()`, then sends or drops. */
    function endHold(index: number): void {
      const { send, options } = engine.state.held[index];

      if (options.stillValid()) send();
    }

    it("is dropped when a newer car change arrives before it goes out, and that car gets one switch of its own", () => {
      engine.state.sendAtOnce = false;
      applySwitches();
      start("key-a");
      // Car 4's switch waits behind a replay hold.
      landOn(4);
      expect(engine.state.held).toHaveLength(1);

      // The camera moves to car 5 natively, which asks for car 5's own switch.
      fake.controller.camera(5, G.Nose);
      expect(engine.state.held).toHaveLength(2);

      // The hold ends: car 4's request no longer answers.
      expect(engine.state.held[0].options.stillValid()).toBe(false);
      endHold(0);
      expect(switchNum).not.toHaveBeenCalled();

      // Even sent anyway, it sends nothing.
      engine.state.held[0].send();
      expect(switchNum).not.toHaveBeenCalled();

      // Car 5's own request is sent once.
      endHold(1);

      expect(switchNum).toHaveBeenCalledExactlyOnceWith(105, G.TV1, 0);
    });

    it("sends nothing when the camera is on another car no read has reported yet, and that car gets a switch of its own", () => {
      engine.state.sendAtOnce = false;
      start("key-a");
      landOn(4);
      expect(engine.state.held).toHaveLength(1);

      // The camera reaches car 5 behind the jump, before any tick or fresh read sees it.
      fake.controller.setCamera(5, G.Nose);
      expect(engine.state.held[0].options.stillValid()).toBe(true);

      endHold(0);
      expect(switchNum).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(
        "Auto group: the camera moved from car 4 to 5 before the switch went out, nothing sent",
      );

      // That read is car 5's change, and asks for one switch.
      expect(engine.state.held).toHaveLength(2);
      expect(engine.state.held[1].options.triggeredMsAgo).toBe(0);
      endHold(1);

      expect(switchNum).toHaveBeenCalledExactlyOnceWith(105, G.TV1, 0);

      vi.advanceTimersByTime(AUTO_GROUP_POLL_MS * 20);
      expect(engine.state.held).toHaveLength(2);
    });

    it("is dropped by a car change back to the car it was asked for", () => {
      engine.state.sendAtOnce = false;
      start("key-a");
      landOn(4);
      fake.controller.camera(5, G.Nose);
      fake.controller.camera(4, G.Nose);

      expect(engine.state.held[0].options.stillValid()).toBe(false);
    });

    it("still goes out when the hold ends with the trigger unchanged", () => {
      engine.state.sendAtOnce = false;
      start("key-a");
      landOn(4);

      // Ticks on the same car while it waits are no new trigger.
      for (let i = 0; i < 5; i++) {
        fake.controller.tick();
        vi.advanceTimersByTime(LATER_MS);
      }

      endHold(0);

      expect(engine.state.held).toHaveLength(1);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });
  });

  it("tells the listeners every start, replace and stop", () => {
    const heard: Array<string | null> = [];

    unsubscribers.push(onAutoGroupChange((owner) => heard.push(owner)));
    start("key-a");
    start("dial-b");
    start("dial-b");

    expect(heard).toEqual(["key-a", "dial-b", null]);
  });

  it("keeps telling the other listeners when one throws", () => {
    const heard: Array<string | null> = [];

    unsubscribers.push(
      onAutoGroupChange(() => {
        throw new Error("boom");
      }),
    );
    unsubscribers.push(onAutoGroupChange((owner) => heard.push(owner)));
    start("key-a");

    expect(heard).toEqual(["key-a"]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("boom"));
  });

  it("stops telling a listener that unsubscribed", () => {
    const listener = vi.fn();
    const unsubscribe = onAutoGroupChange(listener);

    start("key-a");
    unsubscribe();
    stopAutoGroup();

    expect(listener).toHaveBeenCalledExactlyOnceWith("key-a");
  });

  it("tells nobody on a plugin-start reset", () => {
    const listener = vi.fn();

    start("key-a");
    unsubscribers.push(onAutoGroupChange(listener));
    _resetAutoGroup();

    expect(listener).not.toHaveBeenCalled();
  });

  it("leaves nothing running when the subscription throws", () => {
    fake.controller.subscribe.mockImplementationOnce(() => {
      throw new Error("no SDK");
    });

    expect(() => start("key-a")).toThrow("no SDK");
    expect(autoGroupOwner()).toBeNull();
  });

  describe("the owner's settings edits (plan decision 5)", () => {
    it("apply to the running automation, keeping its place in the list", () => {
      applySwitches();
      start("key-a", ["TV1", "TV2", "TV3"]);
      landOn(2);

      expect(updateAutoGroupSettings("key-a", ["Cockpit", "TV1", "TV2"], "in-order")).toBe(true);
      landOn(3);

      // After TV1 comes TV2 in the new list too.
      expect(switchedGroups()).toEqual(["TV1", "TV2"]);
    });

    it("log an applied edit at info without its values, and the values at debug", () => {
      start("key-a", ["TV1"]);
      updateAutoGroupSettings("key-a", ["Cockpit", "TV2"], "random");

      expect(logger.info).toHaveBeenCalledWith("Auto group settings updated");
      expect(logger.debug).toHaveBeenCalledWith("Auto group settings updated: pick random, groups: Cockpit, TV2");
    });

    it("log nothing for an edit they ignore", () => {
      start("key-a", ["TV1"]);
      vi.mocked(logger.info).mockClear();
      updateAutoGroupSettings("key-b", ["Chase"], "random");

      expect(logger.info).not.toHaveBeenCalled();
    });

    it("switch the pick order", () => {
      applySwitches();
      // A draw at the top of the range: in order would take TV2 after TV1,
      // so only the random pick reaches TV3.
      vi.spyOn(Math, "random").mockReturnValue(0.99);
      start("key-a", ["TV1", "TV2", "TV3"]);
      landOn(2);
      updateAutoGroupSettings("key-a", ["TV1", "TV2", "TV3"], "random");
      landOn(3);

      // Random from TV1: the others are TV2 and TV3, and 0.99 draws TV3.
      expect(switchedGroups()).toEqual(["TV1", "TV3"]);
    });

    it("are ignored from any other context, and with nothing running", () => {
      start("key-a", ["TV1"]);

      expect(updateAutoGroupSettings("key-b", ["Chase"], "random")).toBe(false);
      landOn(2);
      expect(switchedGroups()).toEqual(["TV1"]);

      stopAutoGroup();
      expect(updateAutoGroupSettings("key-a", ["Chase"], "random")).toBe(false);
    });
  });
});

describe("no wait after a car change (#1989)", () => {
  it("retries a switch held for the replay exit at its own interval, and stops with the run", () => {
    director.focus = CameraFocusMode.FocusAtExiting;
    fake.controller.replay = { inReplay: true, tickReplayPlaying: false };
    start();
    fake.controller.camera(4, G.Nose);
    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(AUTO_GROUP_HOLD_RETRY_MS - 1);
    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(2);

    stopAutoGroup();
    vi.advanceTimersByTime(AUTO_GROUP_HOLD_RETRY_MS * 4);
    expect(engine.requestCameraSwitch).toHaveBeenCalledTimes(2);
    expect(switchPos).not.toHaveBeenCalled();
  });

  it("answers a car change that comes while a switch is held once, with the newer change's own", () => {
    director.focus = CameraFocusMode.FocusAtExiting;
    fake.controller.replay = { inReplay: true, tickReplayPlaying: false };
    start();
    fake.controller.camera(4, G.Nose);
    vi.advanceTimersByTime(100);
    fake.controller.replay = {};
    fake.controller.camera(5, G.Nose);
    vi.advanceTimersByTime(AUTO_GROUP_HOLD_RETRY_MS * 4);

    expect(switchPos).toHaveBeenCalledExactlyOnceWith(CameraFocusMode.FocusAtExiting, G.TV1, 0);
  });
});

describe("a car pick carries the group (#1989)", () => {
  const reads: CarPickReads = {
    get logger() {
      return logger;
    },
    telemetry: () => fake.controller.telemetry,
    sessionInfo: () => fake.controller.sessionInfo,
  };

  beforeEach(() => {
    (fake.controller.sessionInfo as { DriverInfo: { DriverCarIdx?: number } }).DriverInfo.DriverCarIdx = 4;
    // Car 4 is P3, the camera's car 1 is P1.
    fake.controller.setCamera(1, G.Nose, { CarIdxPosition: [0, 1, 2, 4, 3] });
  });

  /** Shows the picked car in its new group and lets every window pass a little. */
  function show(car: number, group: number): void {
    fake.controller.camera(car, group, { CarIdxPosition: [0, 1, 2, 4, 3] });
    vi.advanceTimersByTime(LATER_MS);
  }

  const PICKS: Array<[string, () => unknown, "num" | "pos", number]> = [
    ["a car number (the dials and the Car Selector)", () => sendCarNumber(104), "num", 104],
    ["my car", () => sendMyCar(reads), "num", 104],
    ["the car number step", () => sendCarNumberStep("next", reads), "num", 102],
    ["Switch by Car Number", () => sendSwitchByCarNumber(104, "104", reads), "num", 104],
    ["Switch by Position", () => sendSwitchByPosition(3, reads), "pos", 3],
  ];

  it.each(PICKS)("%s sends the car and the group in one switch, and no second one", (_label, pick, kind, target) => {
    start("key-a", TVS, "in-order");
    pick();

    const sent = kind === "num" ? switchNum : switchPos;

    expect(sent).toHaveBeenCalledExactlyOnceWith(target, G.TV1, 0);

    show(kind === "num" ? target - 100 : 4, G.TV1);
    expect(switchNum.mock.calls.length + switchPos.mock.calls.length).toBe(1);
  });

  it("goes out as before with no automation, and after it stops", () => {
    sendCarNumber(104);
    start("key-a", TVS, "in-order");
    stopAutoGroup();
    sendSwitchByCarNumber(104, "104", reads);

    expect(switchNum.mock.calls).toEqual([
      [104, 0, 0],
      [104, G.Nose, 1],
    ]);
  });

  it("leaves the group alone for a pick of the car on camera", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(101);
    sendSwitchByPosition(1, reads);

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(101, 0, 0);
    expect(switchPos).toHaveBeenCalledExactlyOnceWith(1, G.Nose, 1);
  });

  it("answers a position no car is known for once the car shows", () => {
    start("key-a", TVS, "in-order");
    sendSwitchByPosition(20, reads);
    expect(switchPos).toHaveBeenCalledExactlyOnceWith(20, G.Nose, 1);

    show(5, G.Nose);
    expect(switchNum).toHaveBeenCalledExactlyOnceWith(105, G.TV1, 0);
  });

  it("never pulls the camera back to the first of two quick picks", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    sendCarNumber(105);
    // Car 4 shows only after the pick of car 5 went out.
    fake.controller.camera(4, G.TV1);
    show(5, G.TV2);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [105, G.TV2, 0],
    ]);
  });

  it("carries a group back to the car still on camera when another pick is on its way", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    sendCarNumber(101);

    expect(switchNum).toHaveBeenLastCalledWith(101, G.TV2, 0);
  });

  it("still answers a car change that is not the pick's, and one back to the car later", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    show(4, G.TV1);
    show(5, G.TV1);
    show(4, G.TV2);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [105, G.TV2, 0],
      [104, G.TV3, 0],
    ]);
  });

  it("stops counting a pick whose car never showed", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    vi.advanceTimersByTime(AUTO_GROUP_PICK_ECHO_MS);
    fake.controller.camera(4, G.Nose);

    expect(switchNum).toHaveBeenLastCalledWith(104, G.TV2, 0);
    expect(switchNum).toHaveBeenCalledTimes(2);
  });

  it("keeps its place in the list when the pick's switch fails", () => {
    switchNum.mockReturnValueOnce(false);
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    sendCarNumber(104);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [104, G.TV1, 0],
    ]);
  });

  it("sends the pick as it is when the list has no other group, and asks for nothing after", () => {
    fake.controller.setCamera(1, G.TV1);
    start("key-a", ["TV1"], "in-order");
    sendCarNumber(104);
    show(4, G.TV1);

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, 0, 0);
  });

  it("drops a switch held for the replay exit once a pick has answered it", () => {
    director.focus = CameraFocusMode.FocusAtExiting;
    fake.controller.replay = { inReplay: true, tickReplayPlaying: false };
    start("key-a", TVS, "in-order");
    fake.controller.camera(5, G.Nose);
    director.focus = null;
    sendCarNumber(104);
    vi.advanceTimersByTime(AUTO_GROUP_HOLD_RETRY_MS * 2);

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
  });

  it("never answers a change to another car while a pick is on its way", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(102);
    // The director's cut to car 5 was under way when the pick went out.
    fake.controller.camera(5, G.Nose);
    show(2, G.TV1);

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(102, G.TV1, 0);
  });

  it("sends the same group again for a repeat of the pick still on its way", () => {
    start("key-a", TVS, "in-order");
    sendSwitchByCarNumber(104, "104", reads);
    sendSwitchByCarNumber(104, "104", reads);
    show(4, G.TV1);
    sendCarNumber(105);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [104, G.TV1, 0],
      [105, G.TV2, 0],
    ]);
  });

  it("never sends the group of a pick on its way to the next car", () => {
    fake.controller.setCamera(1, G.TV1);
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(104);
    sendCarNumber(105);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV2, 0],
      [105, G.TV1, 0],
    ]);
  });

  it("goes by telemetry's group again once the sent one shows, and once it is too old", () => {
    fake.controller.setCamera(1, G.TV1);
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(104);
    show(4, G.TV2);
    // The user puts the camera back in TV1 by hand.
    fake.controller.camera(4, G.TV1);
    sendCarNumber(105);
    expect(switchNum).toHaveBeenLastCalledWith(105, G.TV2, 0);

    vi.advanceTimersByTime(AUTO_GROUP_PICK_ECHO_MS);
    sendCarNumber(103);
    expect(switchNum).toHaveBeenLastCalledWith(103, G.TV2, 0);
  });

  it("sends a car the session does not have as it is, and keeps its place in the list", () => {
    start("key-a", TVS, "in-order");
    sendSwitchByCarNumber(12, "12", reads);
    show(4, G.Nose);

    expect(switchNum.mock.calls).toEqual([
      [12, G.Nose, 1],
      [104, G.TV1, 0],
    ]);
  });

  it("sends the pick as it is when working out its group throws", () => {
    start("key-a", TVS, "in-order");
    fake.controller.getCurrentTelemetry.mockImplementationOnce(() => {
      throw new Error("read failed");
    });
    sendCarNumber(104);

    expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, 0, 0);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  describe("Switch by Position in a replay", () => {
    const POSITIONS = { CarIdxPosition: [0, 1, 2, 4, 3], IsReplayPlaying: true };

    it("leaves the group to the car change when the positions are the live field's", () => {
      fake.controller.setCamera(1, G.Nose, { ...POSITIONS, ReplayFrameNumEnd: 50_000 });
      start("key-a", TVS, "in-order");
      sendSwitchByPosition(3, reads);
      expect(switchPos).toHaveBeenCalledExactlyOnceWith(3, G.Nose, 1);

      // The replay's P3 was car 2, not the live car 4.
      show(2, G.Nose);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(102, G.TV1, 0);
    });

    it("answers its car though an earlier pick was never seen to land, and never goes back to that one", () => {
      const replay = { ...POSITIONS, ReplayFrameNumEnd: 50_000 };

      fake.controller.setCamera(1, G.Nose, replay);
      start("key-a", TVS, "in-order");
      sendCarNumber(104);
      sendSwitchByPosition(3, reads);
      fake.controller.camera(2, G.TV1, replay);
      expect(switchNum).toHaveBeenCalledTimes(2);
      expect(switchNum).toHaveBeenLastCalledWith(102, G.TV2, 0);
    });

    it("sends nothing for an earlier pick's car that shows after it, and answers its own", () => {
      const replay = { ...POSITIONS, ReplayFrameNumEnd: 50_000 };

      fake.controller.setCamera(1, G.Nose, replay);
      start("key-a", TVS, "in-order");
      sendCarNumber(104);
      sendSwitchByPosition(3, reads);
      fake.controller.camera(4, G.TV1, replay);
      expect(switchNum).toHaveBeenCalledTimes(1);

      fake.controller.camera(2, G.TV1, replay);
      expect(switchNum).toHaveBeenLastCalledWith(102, G.TV2, 0);
      expect(switchNum).toHaveBeenCalledTimes(2);
    });

    it("never answers its car once the car still on camera was picked after it", () => {
      const replay = { ...POSITIONS, ReplayFrameNumEnd: 50_000 };

      fake.controller.setCamera(1, G.Nose, replay);
      start("key-a", TVS, "in-order");
      sendSwitchByPosition(3, reads);
      sendCarNumber(101);
      fake.controller.camera(2, G.Nose, replay);
      fake.controller.camera(1, G.TV1, replay);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(101, G.TV1, 0);

      // Too old to count, it leaves a pick of the car on camera alone.
      sendSwitchByPosition(3, reads);
      vi.advanceTimersByTime(AUTO_GROUP_PICK_ECHO_MS);
      sendCarNumber(101);
      expect(switchNum).toHaveBeenLastCalledWith(101, 0, 0);
    });

    it("never answers its car once the car picked before it was picked again", () => {
      const replay = { ...POSITIONS, ReplayFrameNumEnd: 50_000 };

      fake.controller.setCamera(1, G.Nose, replay);
      start("key-a", TVS, "in-order");
      sendCarNumber(104);
      sendSwitchByPosition(3, reads);
      sendCarNumber(104);
      fake.controller.camera(4, G.TV1, replay);
      fake.controller.camera(2, G.TV1, replay);
      fake.controller.camera(4, G.TV2, replay);

      expect(switchNum.mock.calls).toEqual([
        [104, G.TV1, 0],
        [104, G.TV2, 0],
      ]);
    });

    it("leaves the group to a later pick of a known car", () => {
      const replay = { ...POSITIONS, ReplayFrameNumEnd: 50_000 };

      fake.controller.setCamera(1, G.Nose, replay);
      start("key-a", TVS, "in-order");
      sendSwitchByPosition(3, reads);
      sendCarNumber(104);
      fake.controller.camera(2, G.Nose, replay);
      expect(switchNum).toHaveBeenCalledExactlyOnceWith(104, G.TV1, 0);
    });

    it("carries the group at the live edge, and anywhere in a saved replay", () => {
      fake.controller.setCamera(1, G.Nose, { ...POSITIONS, ReplayFrameNumEnd: 10 });
      start("key-a", TVS, "in-order");
      sendSwitchByPosition(3, reads);
      expect(switchPos).toHaveBeenLastCalledWith(3, G.TV1, 0);

      (fake.controller.sessionInfo as { WeekendInfo?: unknown }).WeekendInfo = { SimMode: "replay" };
      fake.controller.setCamera(1, G.Nose, { ...POSITIONS, ReplayFrameNumEnd: 50_000 });
      sendSwitchByPosition(2, reads);
      expect(switchPos).toHaveBeenLastCalledWith(2, G.TV2, 0);
    });
  });
});

describe("the run's own switch landing late (#1989)", () => {
  it("is no car change, so two quick cuts cannot answer each other for ever", () => {
    start("key-a", TVS, "in-order");
    fake.controller.camera(4, G.Nose);
    fake.controller.camera(5, G.Nose);
    // Each message lands after the camera moved on: back to 4, then to 5.
    fake.controller.camera(4, G.TV1);
    fake.controller.camera(5, G.TV2);
    vi.advanceTimersByTime(LATER_MS);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [105, G.TV2, 0],
    ]);
  });

  it("stops counting after its window: a change back to the car is answered again", () => {
    start("key-a", TVS, "in-order");
    fake.controller.camera(4, G.Nose);
    fake.controller.camera(5, G.TV1);
    vi.advanceTimersByTime(AUTO_GROUP_OWN_ECHO_MS);
    fake.controller.camera(4, G.TV2);

    expect(switchNum).toHaveBeenLastCalledWith(104, G.TV3, 0);
  });

  it("is done with once it is seen to land: stepping away and straight back is answered", () => {
    start("key-a", TVS, "in-order");
    fake.controller.camera(4, G.Nose);
    fake.controller.camera(4, G.TV1);
    fake.controller.camera(5, G.TV1);
    fake.controller.camera(5, G.TV2);
    fake.controller.camera(4, G.TV2);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [105, G.TV2, 0],
      [104, G.TV3, 0],
    ]);
  });
});

describe("a jump to a replay marker (#2023)", () => {
  const toMarkersCar = (groupNum: number | null) => sendMarkerView(104, groupNum);

  it("takes the next group along under Marker's car, and its landing is not answered", () => {
    start("key-a", TVS, "in-order");
    toMarkersCar(null);
    fake.controller.camera(4, G.TV1);

    expect(switchNum.mock.calls).toEqual([[104, G.TV1, 0]]);
  });

  it("goes to the marker's own group, which is not answered, and leaves In order where it was", () => {
    start("key-a", TVS, "in-order");
    toMarkersCar(G.Nose);
    fake.controller.camera(4, G.Nose);
    fake.controller.camera(5, G.Nose);

    expect(switchNum.mock.calls).toEqual([
      [104, G.Nose, 0],
      [105, G.TV1, 0],
    ]);
  });

  it("keeps its own group when a pick of the same car with another is still on its way", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    toMarkersCar(G.Nose);
    fake.controller.camera(4, G.TV1);
    fake.controller.tick();
    fake.controller.camera(4, G.Nose);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [104, G.Nose, 0],
    ]);
  });
});

describe("the run's own switches overlapping a pick (#1989)", () => {
  it("does not take an earlier own switch's landing for the later one with the same group", () => {
    start("key-a", ["TV1", "TV2"], "in-order");
    // Three quick car changes, each answered before the one before it lands.
    fake.controller.camera(2, G.Nose);
    fake.controller.camera(3, G.Nose);
    fake.controller.camera(4, G.Nose);
    fake.controller.camera(2, G.TV1);
    fake.controller.tick();
    fake.controller.camera(3, G.TV2);
    // The switch of car 104 is still on its way, to TV1.
    sendCarNumber(105);

    expect(switchNum.mock.calls).toEqual([
      [102, G.TV1, 0],
      [103, G.TV2, 0],
      [104, G.TV1, 0],
      [105, G.TV2, 0],
    ]);
  });

  it("takes a landing for the own switch that went out before a pick of the same car and group", () => {
    start("key-a", ["TV1", "TV2"], "in-order");
    fake.controller.camera(2, G.Nose);
    vi.advanceTimersByTime(1);
    sendCarNumber(103);
    vi.advanceTimersByTime(1);
    sendCarNumber(102);

    for (const [car, group] of [
      [2, G.TV1],
      [3, G.TV2],
      [2, G.TV1],
    ]) {
      fake.controller.camera(car, group);
      fake.controller.tick();
    }

    expect(switchNum.mock.calls).toEqual([
      [102, G.TV1, 0],
      [103, G.TV2, 0],
      [102, G.TV1, 0],
    ]);
  });

  it("does so too when the landing is itself a car change", () => {
    start("key-a", ["TV1", "TV2"], "in-order");
    fake.controller.camera(2, G.Nose);
    fake.controller.camera(5, G.Nose);
    vi.advanceTimersByTime(1);
    sendCarNumber(103);
    vi.advanceTimersByTime(1);
    sendCarNumber(102);
    const sent = switchNum.mock.calls.length;

    for (const [car, group] of [
      [2, G.TV1],
      [5, G.TV2],
      [3, G.TV1],
      [2, G.TV2],
    ]) {
      fake.controller.camera(car, group);
      fake.controller.tick();
    }

    expect(switchNum).toHaveBeenCalledTimes(sent);
  });

  it("is done with an own switch that lands while a pick is on its way: a later change to its car is answered", () => {
    start("key-a", TVS, "in-order");
    fake.controller.camera(4, G.Nose);
    fake.controller.camera(3, G.Nose);
    sendCarNumber(105);
    fake.controller.camera(4, G.TV1);
    fake.controller.camera(3, G.TV2);
    fake.controller.camera(5, G.TV3);
    fake.controller.camera(4, G.TV3);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [103, G.TV2, 0],
      [105, G.TV3, 0],
      [104, G.TV1, 0],
    ]);
  });

  it("is done with the own switches sent before a pick once the pick lands, seen or not", () => {
    start("key-a", TVS, "in-order");
    fake.controller.camera(4, G.Nose);
    vi.advanceTimersByTime(1);
    fake.controller.camera(3, G.Nose);
    vi.advanceTimersByTime(1);
    sendCarNumber(105);
    // No reading caught the two landings in between.
    fake.controller.camera(5, G.TV3);
    fake.controller.camera(4, G.TV3);

    expect(switchNum).toHaveBeenCalledTimes(4);
    expect(switchNum).toHaveBeenLastCalledWith(104, G.TV1, 0);
  });
});

describe("picks quicker than telemetry (#1989, second read)", () => {
  const reads: CarPickReads = {
    get logger() {
      return logger;
    },
    telemetry: () => fake.controller.telemetry,
    sessionInfo: () => fake.controller.sessionInfo,
  };

  it("answers the next change after a pick there and back that no reading saw leave", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    sendCarNumber(101);
    fake.controller.camera(1, G.TV2);
    fake.controller.camera(5, G.TV2);

    expect(switchNum).toHaveBeenLastCalledWith(105, G.TV3, 0);
    expect(switchNum).toHaveBeenCalledTimes(3);
  });

  it("does not take the camera a pick went out from for that pick landing", () => {
    fake.controller.setCamera(1, G.TV1);
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(104);
    sendCarNumber(101);
    // Nothing has landed yet: this reading is the camera of before.
    fake.controller.tick();
    fake.controller.camera(4, G.TV2);
    fake.controller.camera(1, G.TV1);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV2, 0],
      [101, G.TV1, 0],
    ]);
  });

  it("keeps the one group on its way for a second pick, not the angle still on screen", () => {
    start("key-a", ["TV1"], "in-order");
    sendSwitchByCarNumber(104, "104", reads);
    sendSwitchByCarNumber(105, "105", reads);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [105, G.TV1, 0],
    ]);
  });

  it("counts a repeated pick from its last press", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    vi.advanceTimersByTime(AUTO_GROUP_PICK_ECHO_MS - 50);
    sendCarNumber(104);
    vi.advanceTimersByTime(100);
    fake.controller.camera(4, G.TV1);

    expect(switchNum).toHaveBeenCalledTimes(2);
  });

  it("does not take the group of before for the sent one landing", () => {
    fake.controller.setCamera(1, G.TV1);
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(104);
    sendCarNumber(105);
    fake.controller.tick();
    fake.controller.camera(4, G.TV2);
    sendCarNumber(103);

    expect(switchNum).toHaveBeenLastCalledWith(103, G.TV2, 0);
  });

  it("counts a repeated pick's group from its last press too", () => {
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(104);
    vi.advanceTimersByTime(AUTO_GROUP_PICK_ECHO_MS - 50);
    sendCarNumber(104);
    vi.advanceTimersByTime(100);
    fake.controller.setCamera(1, G.TV2);
    sendCarNumber(105);

    // Away from TV1, still on its way, though telemetry reads TV2.
    expect(switchNum).toHaveBeenLastCalledWith(105, G.TV2, 0);
  });

  it("does not take an earlier pick's landing for the later pick that carries the same group", () => {
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(102);
    sendCarNumber(103);
    sendCarNumber(104);
    fake.controller.camera(2, G.TV1);
    fake.controller.camera(3, G.TV2);
    // Car 104 is still on its way, in TV1.
    sendCarNumber(105);

    expect(switchNum.mock.calls).toEqual([
      [102, G.TV1, 0],
      [103, G.TV2, 0],
      [104, G.TV1, 0],
      [105, G.TV2, 0],
    ]);
  });

  it("never answers the car in between when the same car and group are picked twice", () => {
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(104);
    sendCarNumber(105);
    sendCarNumber(104);

    for (const [car, group] of [
      [4, G.TV1],
      [5, G.TV2],
      [4, G.TV1],
    ]) {
      fake.controller.camera(car, group);
      // The same camera read again is no second landing.
      fake.controller.tick();
    }

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [105, G.TV2, 0],
      [104, G.TV1, 0],
    ]);

    fake.controller.camera(5, G.TV1);
    expect(switchNum).toHaveBeenLastCalledWith(105, G.TV2, 0);
    expect(switchNum).toHaveBeenCalledTimes(4);
  });

  it("goes by the camera's group once a pick has landed, whatever angle it was given since", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    // The pick landed in TV1 and the user went to TV2 before any reading.
    fake.controller.camera(4, G.TV2);
    sendCarNumber(105);

    expect(switchNum).toHaveBeenLastCalledWith(105, G.TV3, 0);
  });

  it("goes by the camera a pick goes out from, before any reading of it", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    // Landed, and given another angle, with no tick or fresh read yet.
    fake.controller.setCamera(4, G.TV2);
    sendCarNumber(105);
    expect(switchNum).toHaveBeenLastCalledWith(105, G.TV3, 0);

    fake.controller.tick();
    fake.controller.camera(5, G.TV3);
    expect(switchNum).toHaveBeenCalledTimes(2);
  });

  it("goes by the camera's group once a pick back to the group it went out from has landed", () => {
    fake.controller.setCamera(1, G.TV1);
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(104);
    sendCarNumber(105);
    fake.controller.camera(4, G.TV2);
    fake.controller.camera(5, G.TV1);
    // The user's own angle.
    fake.controller.camera(5, G.TV2);
    sendCarNumber(103);

    expect(switchNum).toHaveBeenLastCalledWith(103, G.TV1, 0);
  });

  it("sees a pick back to a car land again once its angle was changed in between", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    fake.controller.camera(4, G.TV1);
    fake.controller.camera(4, G.TV2);
    sendCarNumber(105);
    sendCarNumber(104);
    expect(switchNum).toHaveBeenLastCalledWith(104, G.TV1, 0);
    fake.controller.camera(4, G.TV1);
    fake.controller.camera(6, G.TV1);

    expect(switchNum).toHaveBeenLastCalledWith(106, G.TV2, 0);
    expect(switchNum).toHaveBeenCalledTimes(4);
  });

  it("does so too when the angle was changed back to the one before the landing", () => {
    start("key-a", ["TV1", "TV2"], "in-order");
    fake.controller.camera(4, G.Nose);
    fake.controller.camera(4, G.TV1);
    fake.controller.camera(4, G.Nose);
    sendCarNumber(105);
    sendCarNumber(104);
    expect(switchNum).toHaveBeenLastCalledWith(104, G.TV1, 0);
    fake.controller.camera(4, G.TV1);
    fake.controller.camera(6, G.TV1);

    expect(switchNum).toHaveBeenLastCalledWith(106, G.TV2, 0);
    expect(switchNum).toHaveBeenCalledTimes(4);
  });

  it("does not send a group on its way again once the list has lost it", () => {
    start("key-a", ["TV1"], "in-order");
    sendCarNumber(104);
    updateAutoGroupSettings("key-a", [], "in-order");
    sendCarNumber(105);

    expect(switchNum.mock.calls).toEqual([
      [104, G.TV1, 0],
      [105, 0, 0],
    ]);
  });

  it("does not take a landing whose group shows after its car for a later pick of both", () => {
    start("key-a", ["TV1", "TV2"], "in-order");
    sendCarNumber(104);
    sendCarNumber(105);
    sendCarNumber(104);
    const before = fake.controller.telemetry?.CamGroupNumber as number;

    for (const [car, group] of [
      [4, before],
      [4, G.TV1],
      [5, G.TV2],
      [4, G.TV1],
    ]) {
      fake.controller.camera(car, group);
      fake.controller.tick();
    }

    expect(switchNum).toHaveBeenCalledTimes(3);
  });

  it("answers a change that matches a pick too old to count", () => {
    start("key-a", TVS, "in-order");
    sendCarNumber(104);
    vi.advanceTimersByTime(AUTO_GROUP_PICK_ECHO_MS);
    fake.controller.camera(4, G.TV1);

    expect(switchNum).toHaveBeenLastCalledWith(104, G.TV2, 0);
    expect(switchNum).toHaveBeenCalledTimes(2);
  });
});
