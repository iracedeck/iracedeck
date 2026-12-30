import type { ReplayJumpPlayback } from "@iracedeck/app-constants";
import { requestProfileSwitch, resolveProfileNameForDevice } from "@iracedeck/deck-core";
import type { PressShape } from "@iracedeck/deck-core";
import { createIracingCommander } from "@iracedeck/deck-iracing";
import { COMMAND_PROGRESS } from "@iracedeck/deck-iracing/testing";
import {
  getAllCarNumbers,
  getCarNumberRawFromSessionInfo,
  REPLAY_EXIT_GRACE_MS,
  type ReplayPosMode,
  replaySpeedToSdk,
  type TelemetryData,
  TrkLoc,
} from "@iracedeck/iracing-sdk";
import {
  beginReplayJump,
  getReplayGateRecord,
  getReplayGateView,
  onReplaySpeedChanged,
  pressJumpToFastestLap,
  pressReplayCommand,
  rememberedSpeed,
  type ReplayGateNotice,
  type ReplaySettledOutcome,
  requestCameraSwitch,
  runReplayJump,
  subscribeReplayGate,
} from "@iracedeck/replay-engine";
import {
  _activeLapPress,
  _getFastestLapSessionCache,
  _resetCameraSwitchWaiter,
  _resetReplayCursor,
  _resetReplaySpeedState,
  cancelLapWalks,
  claimReplayCursor,
  currentReplaySpeed,
  type FakeReplay,
  fakeReplay,
  FASTEST_LAP_WALK_OWNER,
  jumpToRecordedLapStart,
  noteReplaySpeedSent,
  noteTelemetrySpeed,
  singleSessionBuffer as oneSessionLapBuffer,
  pendingReplayTarget,
  replayTargetGiveUpMs,
  resolveLiveSpeed,
  withSteppedReplayState,
} from "@iracedeck/replay-engine/testing";
import {
  getReplaySessionStore,
  type IncidentListing,
  isReplaySessionStoreInitialized,
  type LapStartListing,
  type LapStartLookup,
  type LapStartQuery,
  type LapStartRecord,
  type SessionStartListing,
} from "@iracedeck/replay-store";
import { getGlobalSettings } from "@iracedeck/settings";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { _resetSelectIntents, getSelectIntent } from "../../shared/car-select-intent.js";
import { actionUnderTest, pressSettled, sendThrough } from "../../shared/commanding-action.test-support.js";
import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { passThroughDialFunnel } from "../../shared/dial-funnel.test-support.js";
import { pressFocusSelectCar } from "../../shared/focus-select-car.js";
import { describePressShapeRouting } from "../../shared/press-shape.test-support.js";
import { deviceProfileEntries } from "../../shared/profile-entries.js";
import { engineOverDeck, replayControlScopeOn } from "../../shared/replay-engine-deck.test-support.js";
import { ReplayControlDialSettings } from "./replay-control-dial-settings.js";
import type { ReplayControlDialHost } from "./replay-control-dial-surface.js";
import { ReplayControl } from "./replay-control.js";

// Mock all replay-control icon SVGs

vi.mock("@iracedeck/iracing-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/iracing-sdk")>();

  return {
    ...actual,
    getCarNumberFromSessionInfo: vi.fn(),
    getCarNumberRawFromSessionInfo: vi.fn(),
    getAllCarNumbers: vi.fn(() => []),
  };
});

vi.mock("../../shared/focus-select-car.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/focus-select-car.js")>();

  return { ...actual, pressFocusSelectCar: vi.fn(actual.pressFocusSelectCar) };
});

// The dial surface has its own suite (`replay-control-dial-surface.test.ts`);
// here it is a recorder, so these tests see what the action routes to it and
// can call the host the action hands it.
/** The stand-in camera's director-focus record call (#1656), one for every `getCommands()`. */
const cameraFocus = vi.hoisted(() => ({ noteCarKeyTapped: vi.fn() }));

const dialSurface = vi.hoisted(() => ({
  host: null as ReplayControlDialHost | null,
  willAppear: vi.fn(async (_action: unknown, _dial: unknown) => {}),
  willDisappear: vi.fn((_actionId: string) => {}),
  didReceiveSettings: vi.fn(async (_action: unknown, _dial: unknown) => {}),
  rotate: vi.fn((_action: unknown, _dial: unknown, _ticks: number, _pressed: boolean) => {}),
  down: vi.fn((_action: unknown, _dial: unknown) => {}),
  up: vi.fn(async (_actionId: string) => {}),
  touchTap: vi.fn((_action: unknown, _dial: unknown, _hold: boolean) => {}),
  onTick: vi.fn((_actionId: string, _tick: unknown) => {}),
  pressShape: vi.fn((_action: unknown, _dial: unknown): PressShape => ({ kind: "none" })),
  touchShape: vi.fn((_action: unknown, _dial: unknown, _hold: boolean): PressShape => ({ kind: "none" })),
}));

vi.mock("./replay-control-dial-surface.js", () => ({
  ReplayControlDialSurface: class MockReplayControlDialSurface {
    willAppear = dialSurface.willAppear;
    willDisappear = dialSurface.willDisappear;
    didReceiveSettings = dialSurface.didReceiveSettings;
    rotate = dialSurface.rotate;
    down = dialSurface.down;
    up = dialSurface.up;
    touchTap = dialSurface.touchTap;
    onTick = dialSurface.onTick;
    pressShape = dialSurface.pressShape;
    touchShape = dialSurface.touchShape;

    constructor(host: ReplayControlDialHost) {
      dialSurface.host = host;
    }
  },
}));

// The replay busy indicator (#1437) has its own suite; here it is a recorder,
// so a test sets the look a token shows and reads what registered.
const busy = vi.hoisted(() => {
  type Look = import("../../shared/replay-busy-indicator.js").ReplayBusyLook;
  type Surface = import("../../shared/replay-busy-indicator.js").ReplayBusySurface;

  const looks = new Map<string, Look>();
  const surfaces = new Map<string, { surface: Surface; unregister: ReturnType<typeof vi.fn> }>();

  return {
    looks,
    surfaces,
    register: vi.fn((surface: Surface) => {
      const unregister = vi.fn();

      surfaces.set(surface.token, { surface, unregister });

      return unregister;
    }),
    getLook: vi.fn((token: string): Look => looks.get(token) ?? { kind: "rest" }),
    toldFailed: vi.fn((_token: string) => {}),
    setLogger: vi.fn(),
  };
});

vi.mock("../../shared/replay-busy-indicator.js", () => ({
  registerReplayBusySurface: busy.register,
  getReplayBusyLook: busy.getLook,
  setReplayBusyIndicatorLogger: busy.setLogger,
}));

// The engine as it is, with its Jump to Fastest Lap press a spy over the real
// one (#1467): a case can see what the key hands the engine, or answer for it.
vi.mock("@iracedeck/replay-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/replay-engine")>();

  return { ...actual, pressJumpToFastestLap: vi.fn(actual.pressJumpToFastestLap) };
});

// The SDK accessors in their own module, where the action and the shared car picks both read them.
vi.mock("@iracedeck/deck-iracing/sdk-singleton", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getController: () => actionUnderTest().sdkController,
  getCommands: vi.fn(() => ({
    replay: {
      play: vi.fn(() => true),
      pause: vi.fn(() => true),
      setPlaySpeed: vi.fn(() => true),
      fastForward: vi.fn(() => true),
      rewind: vi.fn(() => true),
      slowMotion: vi.fn(() => true),
      nextFrame: vi.fn(() => true),
      prevFrame: vi.fn(() => true),
      nextSession: vi.fn(() => true),
      prevSession: vi.fn(() => true),
      nextLap: vi.fn(() => true),
      prevLap: vi.fn(() => true),
      nextIncident: vi.fn(() => true),
      prevIncident: vi.fn(() => true),
      goToStart: vi.fn(() => true),
      goToEnd: vi.fn(() => true),
      setPlayPosition: vi.fn(() => true),
      searchSessionTime: vi.fn(() => true),
    },
    camera: {
      switchNum: vi.fn(() => true),
      noteCarKeyTapped: cameraFocus.noteCarKeyTapped,
    },
  })),
}));

vi.mock("@iracedeck/deck-core", async () => ({
  BUSY_MARK_FRAMES: 8,
  createRoutedCommander: (await import("@iracedeck/deck-core/testing")).createRoutedCommander,
  // Focus Select Car's default profile, in the car picks' fields (#1806): deck-core's own value.
  CAR_SELECTOR_PROFILE: "iRaceDeck Car Selector",
  // Focus Select Car's profile switch (#1806), as Camera Controls' test mocks it.
  requestProfileSwitch: vi.fn(async () => true),
  resolveProfileNameForDevice: vi.fn((name: string) => `${name} XL`),
  CommonSettings: (await import("@iracedeck/deck-core/testing")).CommonSettings,
  // The base's settings half is the REAL per-context record (#1761): Focus
  // Select Car's profile list is written through it (#1806).
  ConnectionStateAwareAction: class MockConnectionStateAwareAction
    extends (await import("../../shared/commanding-action.test-support.js")).CommandingActionBase
  {
    setDialImage = passThroughDialFunnel().setDialImage;
    setDialNameCard = passThroughDialFunnel().setDialNameCard;
    logger = {
      trace: vi.fn(),
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      // The replay command gate's own scope (#1430): its lines stay out of the action's.
      createScope: vi.fn(() => ({ trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() })),
    };
    // The controller's debounced replay state (#1324) runs the SDK's real rule,
    // stepped from whatever telemetry the test has set, at every read.
    sdkController = withSteppedReplayState({
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
      getCurrentTelemetry: vi.fn(() => null),
      getSessionInfo: vi.fn(() => null),
    });
    setKeyImage = vi.fn();
    setRegenerateCallback = vi.fn();
    updateKeyImage = vi.fn();
    isBindingMissing = vi.fn(() => false);
    tapBinding = vi.fn().mockResolvedValue(true);
  },
}));

vi.mock("@iracedeck/replay-store", () => ({
  getReplaySessionStore: vi.fn(),
  isReplaySessionStoreInitialized: vi.fn(() => false),
  // The shared walk's windows (#1426), which the record steps read.
  MARKER_NEXT_MIN_AHEAD_FRAMES: 60,
  MARKER_PREVIOUS_MIN_BEHIND_FRAMES: 120,
  // The incident comparison's lag correction (#1426).
  REPLAY_FILE_FRAME_LAG: 59,
}));

vi.mock("@iracedeck/settings", () => ({
  getGlobalColors: vi.fn(() => ({})),
  getGlobalSettings: vi.fn(() => ({ fastestLapSearchDelayMs: 400 })),
}));

// The engine reads the two replay settings through its env (#1467); read them from the settings mock the cases set.
const engineSetting = (key: string): unknown =>
  (vi.mocked(getGlobalSettings)() as Record<string, unknown> | undefined)?.[key];

// Every configure and reset of the engine here carries these (engineOverDeck below): each starts from the unconfigured engine.
const engineSettings = {
  replayJumpPlayback: () => engineSetting("replayJumpPlayback"),
  fastestLapSearchDelayMs: () => engineSetting("fastestLapSearchDelayMs"),
};

// The engine over this file's deck-iracing mocks (#1467). Every reset goes through
// resetEngine, which resets each engine module and configures the engine again.
const { configureEngine, resetEngine } = engineOverDeck({ settings: engineSettings });

configureEngine();
sendThrough(createIracingCommander);

/**
 * The engine reading `action`'s mocked controller, and logging its lap
 * presses — which moved into the engine (#1467) — on `action`'s own logger,
 * where these tests read them.
 */
function engineOverAction(action: ReplayControl) {
  return { controller: action["sdkController"], logger: replayControlScopeOn(action["logger"]) };
}

/**
 * Runs the fake clock until a press has done all it will, for a test whose
 * walk ends on a search that found nothing. Not `vi.runAllTimersAsync()`: the
 * replay command gate keeps its record of such a search, and polls the replay
 * while it stands (#1430), so no timer is ever the last one.
 */
async function runPressOut(): Promise<void> {
  await vi.advanceTimersByTimeAsync(120_000);
}

/** What a fresh telemetry read returns: a replay playing at `speed` (#1467: the keys read the speed fresh). */
function readingAt(action: ReplayControl, speed: number, slowMotion = false): void {
  vi.mocked(action["sdkController"].getCurrentTelemetry).mockReturnValue({
    IsReplayPlaying: true,
    ReplayPlaySpeed: replaySpeedToSdk(speed, slowMotion),
    ReplayPlaySlowMotion: slowMotion,
  } as TelemetryData);
}

/** Every speed the engine recorded as sent in the running test, in order (#1467): what the keys then show. */
const sentSpeeds: Array<{ speed: number; slowMotion: boolean }> = [];

describe("ReplayControl", () => {
  let stopTelling = (): void => {};

  beforeEach(() => {
    vi.clearAllMocks();
    // The replay command gate (#1430) and the target it records are module
    // state every press reaches: each test starts with nothing under way.
    resetEngine();
    busy.looks.clear();
    busy.surfaces.clear();
    sentSpeeds.length = 0;
    onReplaySpeedChanged((speed) => sentSpeeds.push(speed));
    stopTelling = COMMAND_PROGRESS.onProgress(({ contextId, hasFailed }) => {
      if (hasFailed) busy.toldFailed(contextId);
    });
  });

  afterEach(() => {
    stopTelling();
    // And ends with nothing under way: a test on real timers that leaves the
    // gate polling would otherwise have its timer fire in a later test.
    resetEngine();
  });

  describe("play/pause behavior", () => {
    function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
      return {
        action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    const mockReplay = {
      play: vi.fn(() => true),
      pause: vi.fn(() => true),
      setPlaySpeed: vi.fn(() => true),
    };

    let action: ReplayControl;

    beforeEach(async () => {
      vi.clearAllMocks();
      // A press of a mode with a long-press repeat arms the repeat. On fake
      // timers it goes with the test, rather than firing in a later one through
      // the replay command gate every action shares (#1430).
      vi.useFakeTimers();
      const { getCommands } = await import("@iracedeck/deck-iracing");
      vi.mocked(getCommands).mockReturnValue({
        replay: mockReplay,
        camera: { switchNum: vi.fn(), noteCarKeyTapped: cameraFocus.noteCarKeyTapped },
      } as any);
      action = new ReplayControl();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    describe("slow-motion telemetry (#1202)", () => {
      /** A tick: the reading the engine steps from. */
      function tick(telemetry: Partial<TelemetryData>): void {
        vi.mocked(action["sdkController"].getCurrentTelemetry).mockReturnValue(telemetry as TelemetryData);
      }

      it("reads raw slow-motion N on appear as 1/(N+1)", async () => {
        vi.mocked(action["sdkController"].getCurrentTelemetry).mockReturnValue({
          ReplayPlaySpeed: 4,
          ReplayPlaySlowMotion: true,
        } as TelemetryData);

        await action.onWillAppear(fakeEvent("ctx-1", { mode: "speed-display" }) as any);

        expect(currentReplaySpeed()).toEqual({ speed: 5, slowMotion: true });
      });

      it("reads raw slow-motion N on each tick as 1/(N+1), keeping direction", async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "speed-display" }) as any);

        tick({ ReplayPlaySpeed: -15, ReplayPlaySlowMotion: true });
        expect(currentReplaySpeed().speed).toBe(-16);

        tick({ ReplayPlaySpeed: 0, ReplayPlaySlowMotion: true });
        expect(currentReplaySpeed().speed).toBe(0);
      });

      it("leaves normal speeds unchanged", async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "speed-display" }) as any);

        tick({ ReplayPlaySpeed: 4, ReplayPlaySlowMotion: false });
        expect(currentReplaySpeed().speed).toBe(4);
      });

      it("never decodes a tick with a slow-motion flag remembered from an earlier tick", async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "speed-display" }) as any);
        tick({ ReplayPlaySpeed: 4, ReplayPlaySlowMotion: true });

        tick({ ReplayPlaySpeed: 4 });

        expect(currentReplaySpeed()).toEqual({ speed: 4, slowMotion: false });
      });

      it("steps from the real speed: 1/5x in iRacing decreases to 1/6x", async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "speed-decrease" }) as any);
        tick({ ReplayPlaySpeed: 4, ReplayPlaySlowMotion: true });

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "speed-decrease" }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(6, true);
      });

      it("Slow Motion at iRacing's 1/17x holds the speed rather than speeding up", async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "slow-motion" }) as any);
        tick({ ReplayPlaySpeed: 16, ReplayPlaySlowMotion: true });

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 1 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(17, true);
      });

      it("Slow Motion Rewind at iRacing's -1/17x holds the speed rather than speeding up", async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "slow-motion-rewind" }) as any);
        tick({ ReplayPlaySpeed: -16, ReplayPlaySlowMotion: true });

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion-rewind", stepRate: 1 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-17, true);
      });
    });

    describe("play-pause toggle", () => {
      beforeEach(async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "play-pause" }) as any);
      });

      it("should pause when playing forward", async () => {
        readingAt(action, 1);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-pause" }) as any);

        expect(mockReplay.pause).toHaveBeenCalled();
        expect(currentReplaySpeed().speed).toBe(0);
      });

      it("should play at 1x when paused", async () => {
        readingAt(action, 0);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-pause" }) as any);

        expect(mockReplay.play).toHaveBeenCalled();
        expect(currentReplaySpeed().speed).toBe(1);
      });

      it("should pause when playing backward (not mirror)", async () => {
        readingAt(action, -4);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-pause" }) as any);

        expect(mockReplay.pause).toHaveBeenCalled();
        expect(mockReplay.play).not.toHaveBeenCalled();
        expect(mockReplay.setPlaySpeed).not.toHaveBeenCalled();
        expect(currentReplaySpeed().speed).toBe(0);
      });

      it("should pause when in slow-motion (not mirror)", async () => {
        readingAt(action, 2, true);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-pause" }) as any);

        expect(mockReplay.pause).toHaveBeenCalled();
        expect(mockReplay.setPlaySpeed).not.toHaveBeenCalled();
        expect(currentReplaySpeed().speed).toBe(0);
      });

      it("should always play at 1x, never restore previous speed", async () => {
        // Play at 8x, pause, then play again — should be 1x, not 8x
        readingAt(action, 8);
        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-pause" }) as any);
        expect(mockReplay.pause).toHaveBeenCalled();

        vi.clearAllMocks();
        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-pause" }) as any);
        expect(mockReplay.play).toHaveBeenCalled();
        expect(currentReplaySpeed().speed).toBe(1);
      });
    });

    describe("play-backward toggle", () => {
      beforeEach(async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "play-backward" }) as any);
      });

      it("should pause when playing backward", async () => {
        readingAt(action, -1);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-backward" }) as any);

        expect(mockReplay.pause).toHaveBeenCalled();
        expect(currentReplaySpeed().speed).toBe(0);
      });

      it("should play backward at -1x when paused", async () => {
        readingAt(action, 0);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-backward" }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-1, false);
        expect(currentReplaySpeed().speed).toBe(-1);
      });

      it("should pause when playing forward (not switch to backward)", async () => {
        readingAt(action, 4);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "play-backward" }) as any);

        expect(mockReplay.pause).toHaveBeenCalled();
        expect(mockReplay.setPlaySpeed).not.toHaveBeenCalled();
        expect(currentReplaySpeed().speed).toBe(0);
      });
    });

    describe("fast-forward / rewind step rate", () => {
      beforeEach(async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "fast-forward", stepRate: 2 }) as any);
      });

      it("should step fast-forward by stepRate (default 1) when starting from 1x", async () => {
        readingAt(action, 1);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "fast-forward", stepRate: 1 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(2, false);
      });

      it("should step fast-forward by stepRate=2 to 4x from 2x", async () => {
        readingAt(action, 2);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "fast-forward", stepRate: 2 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(4, false);
      });

      it("should always start fast-forward at 2x from paused, regardless of stepRate", async () => {
        readingAt(action, 0);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "fast-forward", stepRate: 3 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(2, false);
      });

      it("should clamp fast-forward to 16x when stepRate would exceed it", async () => {
        readingAt(action, 14);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "fast-forward", stepRate: 5 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(16, false);
      });

      it("should step rewind by stepRate=2 to -4x from -2x", async () => {
        readingAt(action, -2);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "rewind", stepRate: 2 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-4, false);
      });

      it("should clamp rewind to -16x when stepRate would exceed it", async () => {
        readingAt(action, -14);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "rewind", stepRate: 5 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-16, false);
      });

      it("should reset to -2x when entering rewind from forward play, regardless of stepRate", async () => {
        readingAt(action, 4);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "rewind", stepRate: 3 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-2, false);
      });
    });

    describe("slow-motion / slow-motion-rewind step rate", () => {
      beforeEach(async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 1 }) as any);
      });

      it("should jump to 1/2x on first slow-motion press from forward play", async () => {
        readingAt(action, 1);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 3 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(2, true);
        expect(currentReplaySpeed().speed).toBe(2);
        expect(currentReplaySpeed().slowMotion).toBe(true);
      });

      it("should jump to 1/2x on first slow-motion press from paused", async () => {
        readingAt(action, 0);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 5 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(2, true);
      });

      it("should jump to 1/2x on first slow-motion press from fast-forward", async () => {
        readingAt(action, 8);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 2 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(2, true);
      });

      it("should step slow-motion by stepRate=1 from 1/2x to 1/3x", async () => {
        readingAt(action, 2, true);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 1 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(3, true);
      });

      it("should step slow-motion by stepRate=2 from 1/2x to 1/4x", async () => {
        readingAt(action, 2, true);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 2 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(4, true);
      });

      it("should clamp slow-motion to 1/16x when stepRate would exceed it", async () => {
        readingAt(action, 14, true);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 5 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(16, true);
      });

      it("should reset to 1/2x when slow-motion pressed while in slow-motion-rewind", async () => {
        readingAt(action, -4, true);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion", stepRate: 3 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(2, true);
      });

      it("should jump to -1/2x on first slow-motion-rewind press from paused", async () => {
        readingAt(action, 0);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion-rewind", stepRate: 1 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-2, true);
        expect(currentReplaySpeed().speed).toBe(-2);
        expect(currentReplaySpeed().slowMotion).toBe(true);
      });

      it("should jump to -1/2x on first slow-motion-rewind press from rewind", async () => {
        readingAt(action, -8);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion-rewind", stepRate: 2 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-2, true);
      });

      it("should step slow-motion-rewind by stepRate=2 from -1/2x to -1/4x", async () => {
        readingAt(action, -2, true);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion-rewind", stepRate: 2 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-4, true);
      });

      it("should clamp slow-motion-rewind to -1/16x when stepRate would exceed it", async () => {
        readingAt(action, -14, true);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion-rewind", stepRate: 5 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-16, true);
      });

      it("should reset to -1/2x when slow-motion-rewind pressed while in slow-motion forward", async () => {
        readingAt(action, 4, true);

        await action.onKeyDown(fakeEvent("ctx-1", { mode: "slow-motion-rewind", stepRate: 3 }) as any);

        expect(mockReplay.setPlaySpeed).toHaveBeenCalledWith(-2, true);
      });
    });

    describe("disconnect handling", () => {
      it("should reset speed to 0 when telemetry becomes null", async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "play-pause" }) as any);

        readingAt(action, 4);
        expect(currentReplaySpeed().speed).toBe(4);

        vi.mocked(action["sdkController"].getCurrentTelemetry).mockReturnValue(null);

        expect(currentReplaySpeed().speed).toBe(0);
        expect(currentReplaySpeed().slowMotion).toBe(false);
      });

      it("should reset slow-motion flag on disconnect", async () => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode: "play-pause" }) as any);

        readingAt(action, 2, true);
        expect(currentReplaySpeed().slowMotion).toBe(true);

        vi.mocked(action["sdkController"].getCurrentTelemetry).mockReturnValue(null);

        expect(currentReplaySpeed().speed).toBe(0);
        expect(currentReplaySpeed().slowMotion).toBe(false);
      });
    });
  });

  describe("car cycling (keystroke dispatch)", () => {
    function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
      return {
        action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    let action: ReplayControl;

    beforeEach(async () => {
      vi.clearAllMocks();
      action = new ReplayControl();
    });

    it("next-car onKeyDown taps the replayControlNextCar global binding", async () => {
      await action.onWillAppear(fakeEvent("ctx-1", { mode: "next-car" }) as any);
      await action.onKeyDown(fakeEvent("ctx-1", { mode: "next-car" }) as any);

      expect(action["tapBinding"]).toHaveBeenCalledWith("replayControlNextCar");
    });

    it("prev-car onKeyDown taps the replayControlPrevCar global binding", async () => {
      await action.onWillAppear(fakeEvent("ctx-1", { mode: "prev-car" }) as any);
      await action.onKeyDown(fakeEvent("ctx-1", { mode: "prev-car" }) as any);

      expect(action["tapBinding"]).toHaveBeenCalledWith("replayControlPrevCar");
    });

    it.each(["next-car", "prev-car"])(
      "%s ends iRacing's director focus right before its tap: the car is the user's pick (#1656)",
      async (mode) => {
        await action.onWillAppear(fakeEvent("ctx-1", { mode }) as any);
        await action.onKeyDown(fakeEvent("ctx-1", { mode }) as any);

        expect(cameraFocus.noteCarKeyTapped).toHaveBeenCalledTimes(1);
        expect(cameraFocus.noteCarKeyTapped.mock.invocationCallOrder[0]).toBeLessThan(
          vi.mocked(action["tapBinding"]).mock.invocationCallOrder[0],
        );
      },
    );

    it.each([
      ["next-car", "replayControlNextCar"],
      ["prev-car", "replayControlPrevCar"],
    ])("%s with its binding unset sends nothing, so it ends no director focus (#1656)", async (mode, key) => {
      vi.mocked(action["isBindingMissing"]).mockImplementation((keys) => keys === key);
      await action.onWillAppear(fakeEvent("ctx-1", { mode }) as any);
      await action.onKeyDown(fakeEvent("ctx-1", { mode }) as any);

      expect(action["tapBinding"]).not.toHaveBeenCalled();
      expect(cameraFocus.noteCarKeyTapped).not.toHaveBeenCalled();
    });

    it("a car binding cleared while the key's switch waited sends nothing and notes nothing (#1656)", async () => {
      await action.onWillAppear(fakeEvent("ctx-1", { mode: "next-car" }) as any);
      // Set at the press, gone by the time the waiter sends.
      vi.mocked(action["isBindingMissing"]).mockReturnValueOnce(false).mockReturnValue(true);
      await action.onKeyDown(fakeEvent("ctx-1", { mode: "next-car" }) as any);

      expect(action["tapBinding"]).not.toHaveBeenCalled();
      expect(cameraFocus.noteCarKeyTapped).not.toHaveBeenCalled();
    });

    it("the dial's Track Order tap of an unset binding resolves false, notes nothing and taps nothing (#1656)", async () => {
      const host = dialSurface.host;

      expect(host).not.toBeNull();

      vi.mocked(action["isBindingMissing"]).mockReturnValue(true);

      await expect(host?.tapBinding("replayControlNextCar")).resolves.toBe(false);
      expect(cameraFocus.noteCarKeyTapped).not.toHaveBeenCalled();
      expect(action["tapBinding"]).not.toHaveBeenCalled();
    });

    it("the dial's Track Order tap ends the director focus; any other key it taps does not (#1656)", async () => {
      const host = dialSurface.host;

      expect(host).not.toBeNull();

      await host?.tapBinding("replayControlPrevCar");
      expect(cameraFocus.noteCarKeyTapped).toHaveBeenCalledTimes(1);
      expect(action["tapBinding"]).toHaveBeenLastCalledWith("replayControlPrevCar", undefined);

      await host?.tapBinding("cameraControlsSubCameraNext");
      expect(cameraFocus.noteCarKeyTapped).toHaveBeenCalledTimes(1);
      expect(action["tapBinding"]).toHaveBeenLastCalledWith("cameraControlsSubCameraNext", undefined);
    });

    it("next-car does NOT consult telemetry for car selection", async () => {
      // Arrange: telemetry that would normally be inspected by the legacy path
      action["sdkController"].getCurrentTelemetry = vi.fn(() => ({
        CamCarIdx: 0,
        CarIdxLapDistPct: [0.1, 0.2],
        CarIdxOnPitRoad: [false, false],
        CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack],
      }));

      await action.onWillAppear(fakeEvent("ctx-1", { mode: "next-car" }) as any);
      await action.onKeyDown(fakeEvent("ctx-1", { mode: "next-car" }) as any);

      // No camera.switchNum call — keystroke is the only dispatch.
      const { getCommands } = await import("@iracedeck/deck-iracing");
      const cameraMock = vi.mocked(getCommands)().camera as unknown as { switchNum: ReturnType<typeof vi.fn> };
      expect(cameraMock.switchNum).not.toHaveBeenCalled();
    });
  });

  describe("car number cycling", () => {
    // Cars by number: #4 (carIdx 0), #7 (carIdx 1, focused), #42 (carIdx 2).
    const TELEMETRY = {
      CamCarIdx: 1,
      CarIdxLapCompleted: [-1, -1, -1],
      CarIdxLapDistPct: [0.1, 0.2, 0.3],
      CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack],
    };

    let action: ReplayControl;
    let mockCamera: { switchNum: ReturnType<typeof vi.fn> };

    beforeEach(async () => {
      vi.clearAllMocks();
      mockCamera = { switchNum: vi.fn(() => true) };

      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReturnValue({
        replay: { play: vi.fn(() => true) },
        camera: mockCamera,
      } as never);

      vi.mocked(getAllCarNumbers).mockReturnValue([
        { carIdx: 0, carNumber: "4", carNumberRaw: 4, userName: "a" },
        { carIdx: 1, carNumber: "7", carNumberRaw: 7, userName: "b" },
        { carIdx: 2, carNumber: "42", carNumberRaw: 42, userName: "c" },
      ]);

      action = new ReplayControl();
      action["sdkController"].getCurrentTelemetry = vi.fn(() => TELEMETRY);
      action["sdkController"].getSessionInfo = vi.fn(() => ({}));
      await action.onWillAppear({
        action: { id: "ctx-1", isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings: { mode: "next-car-number" } },
      } as never);
    });

    afterEach(async () => {
      // `vi.clearAllMocks()` (the suite-wide beforeEach) clears recorded calls
      // but NOT return values, so this block's pinned command surface and
      // three-car field would otherwise leak into every later describe. Reset
      // both back to their module-factory implementations.
      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReset();
      vi.mocked(getAllCarNumbers).mockReset();
    });

    it("focuses cars that left the world in the post-race snapshot shape on a key press, both directions (#1281)", async () => {
      // The 2026-09-29 capture's shape: every competitor reads -1 in lap
      // distance, surface and laps — at the live end and mid-replay alike —
      // and only the pace car (carIdx 64) is on track. Both directions still land.
      const notInWorld = new Array<number>(72).fill(-1);
      const lapDistPct = [...notInWorld];
      const trackSurface = [...notInWorld];
      lapDistPct[64] = 0.0595;
      trackSurface[64] = 2;
      action["sdkController"].getCurrentTelemetry = vi.fn(
        () =>
          ({
            CamCarIdx: 1,
            IsReplayPlaying: true,
            CarIdxLapCompleted: [...notInWorld],
            CarIdxLapDistPct: lapDistPct,
            CarIdxTrackSurface: trackSurface,
          }) as unknown as TelemetryData,
      );

      for (const mode of ["next-car-number", "prev-car-number"]) {
        await action.onKeyDown({
          action: { id: "ctx-1", setTitle: vi.fn(), setImage: vi.fn() },
          payload: { settings: { mode } },
        } as never);
      }

      expect(mockCamera.switchNum).toHaveBeenNthCalledWith(1, 42, 0, 0); // next: #7 → #42
      expect(mockCamera.switchNum).toHaveBeenNthCalledWith(2, 4, 0, 0); // previous: #7 → #4
    });

    it("reaches the neighbour on the formation lap on a key press, where no car has completed a lap (#968)", async () => {
      // The regressed path: Next / Previous Car (Number Order) once went dead
      // for the whole pace lap because a presence predicate demanded a
      // completed lap. Snapshot 20260417-081043's shape: cars on track, every
      // CarIdxLapCompleted -1.
      action["sdkController"].getCurrentTelemetry = vi.fn(
        () =>
          ({
            CamCarIdx: 1,
            CarIdxLapCompleted: [-1, -1, -1],
            CarIdxLapDistPct: [0.8174, 0.801, 0.8064],
            CarIdxTrackSurface: [TrkLoc.OnTrack, TrkLoc.OnTrack, TrkLoc.OnTrack],
          }) as unknown as TelemetryData,
      );

      await action.onKeyDown({
        action: { id: "ctx-1", setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings: { mode: "next-car-number" } },
      } as never);

      // A key dispatches `settings.mode` directly: "next" from focused #7 lands on #42.
      expect(mockCamera.switchNum).toHaveBeenCalledWith(42, 0, 0);
    });

    it.each([
      ["next-car-number", "next"],
      ["prev-car-number", "previous"],
    ] as const)("%s steps to the car beside the one on camera", async (mode, direction) => {
      await action.onKeyDown({
        action: { id: "ctx-1", setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings: { mode } },
      } as never);

      expect(mockCamera.switchNum).toHaveBeenCalledExactlyOnceWith(direction === "next" ? 42 : 4, 0, 0);
    });

    it.each([
      ["a negative CamCarIdx", -1],
      ["iRacing's no-car index", 255],
      ["no CamCarIdx at all", undefined],
    ])(
      "with %s on camera enters the field at an end: Next the lowest number, Previous the highest (#1806, #1072)",
      async (_name, camCarIdx) => {
        // Once refused ("No camera target"); the shared step enters the field instead.
        action["sdkController"].getCurrentTelemetry = vi.fn(() => ({ ...TELEMETRY, CamCarIdx: camCarIdx }) as never);

        for (const mode of ["next-car-number", "prev-car-number"]) {
          await action.onKeyDown({
            action: { id: "ctx-1", setTitle: vi.fn(), setImage: vi.fn() },
            payload: { settings: { mode } },
          } as never);
        }

        expect(mockCamera.switchNum.mock.calls).toEqual([
          [4, 0, 0],
          [42, 0, 0],
        ]);
      },
    );

    it("sends nothing without telemetry, since the camera's car is unknown, and warns", async () => {
      action["sdkController"].getCurrentTelemetry = vi.fn(() => null);

      await action.onKeyDown({
        action: { id: "ctx-1", setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings: { mode: "next-car-number" } },
      } as never);

      // Refused at the press: nothing asked of the waiter.
      expect(mockCamera.switchNum).not.toHaveBeenCalled();
      expect(action["logger"].warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("No telemetry"));
    });

    it.each([
      ["no telemetry", null, undefined],
      // Only the camera's own car, #7.
      ["no other car in the session", TELEMETRY, [{ carIdx: 1, carNumber: "7", carNumberRaw: 7, userName: "b" }]],
    ])(
      "with %s warns once and never replaces a switch waiting behind a replay jump",
      async (_name, telemetry, cars) => {
        action["sdkController"].getCurrentTelemetry = vi.fn(() => telemetry as never);

        if (cars) vi.mocked(getAllCarNumbers).mockReturnValue(cars);

        // Another surface's switch, waiting in the engine's one waiter for a jump to land.
        let settle!: (outcome: ReplaySettledOutcome) => void;
        const landed = new Promise<ReplaySettledOutcome>((resolve) => (settle = resolve));
        const waitingSend = vi.fn();

        _resetCameraSwitchWaiter();
        const done = requestCameraSwitch(waitingSend, {
          by: "stand-in",
          label: "Stand-in",
          name: "stand-in car",
          asked: "a stand-in press",
          surface: "the stand-in",
          stillValid: () => true,
          jumps: { isUnderWay: () => true, waitToSettle: () => landed },
          logger: action["logger"],
        });

        await action.onKeyDown({
          action: { id: "ctx-1", setTitle: vi.fn(), setImage: vi.fn() },
          payload: { settings: { mode: "prev-car-number" } },
        } as never);
        settle("settled");
        await done;

        expect(waitingSend).toHaveBeenCalledOnce();
        expect(mockCamera.switchNum).not.toHaveBeenCalled();
        expect(action["logger"].warn).toHaveBeenCalledOnce();
      },
    );
  });

  describe("Jump to My Car key (#1806)", () => {
    let action: ReplayControl;
    let mockCamera: { switchNum: ReturnType<typeof vi.fn> };

    beforeEach(async () => {
      vi.clearAllMocks();
      mockCamera = { switchNum: vi.fn(() => true) };

      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReturnValue({ replay: { play: vi.fn(() => true) }, camera: mockCamera } as never);
      action = new ReplayControl();
      action["sdkController"].getSessionInfo = vi.fn(() => ({ DriverInfo: { DriverCarIdx: 3 } }) as never);
      await action.onWillAppear({
        action: { id: "ctx-1", isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings: { mode: "jump-to-my-car" } },
      } as never);
    });

    afterEach(async () => {
      // The pinned command surface would otherwise leak into every later describe.
      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReset();
    });

    async function press(): Promise<void> {
      await action.onKeyDown({
        action: { id: "ctx-1", setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings: { mode: "jump-to-my-car" } },
      } as never);
    }

    it("switches to the player's car: DriverCarIdx's car, group and camera kept", async () => {
      // Read twice: the press's check that there is a car, then the send's own resolve.
      vi.mocked(getCarNumberRawFromSessionInfo).mockReturnValueOnce(42).mockReturnValueOnce(42);
      await press();

      expect(getCarNumberRawFromSessionInfo).toHaveBeenCalledWith({ DriverInfo: { DriverCarIdx: 3 } }, 3);
      expect(mockCamera.switchNum).toHaveBeenCalledExactlyOnceWith(42, 0, 0);
    });

    it("needs no telemetry", async () => {
      action["sdkController"].getCurrentTelemetry = vi.fn(() => null);
      vi.mocked(getCarNumberRawFromSessionInfo).mockReturnValueOnce(42).mockReturnValueOnce(42);
      await press();

      expect(mockCamera.switchNum).toHaveBeenCalledExactlyOnceWith(42, 0, 0);
    });

    it("sends nothing with no player's car, and warns once", async () => {
      action["sdkController"].getSessionInfo = vi.fn(() => ({ DriverInfo: { DriverCarIdx: -1 } }) as never);
      await press();

      expect(mockCamera.switchNum).not.toHaveBeenCalled();
      expect(action["logger"].warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("No player's car"));
    });

    it("with no player's car never replaces a switch waiting behind a replay jump", async () => {
      action["sdkController"].getSessionInfo = vi.fn(() => ({ DriverInfo: { DriverCarIdx: -1 } }) as never);
      // Another surface's switch, waiting in the engine's one waiter for a jump to land.
      let settle!: (outcome: ReplaySettledOutcome) => void;
      const landed = new Promise<ReplaySettledOutcome>((resolve) => (settle = resolve));
      const waitingSend = vi.fn();

      _resetCameraSwitchWaiter();
      const done = requestCameraSwitch(waitingSend, {
        by: "stand-in",
        label: "Stand-in",
        name: "stand-in car",
        asked: "a stand-in press",
        surface: "the stand-in",
        stillValid: () => true,
        jumps: { isUnderWay: () => true, waitToSettle: () => landed },
        logger: action["logger"],
      });

      await press();
      settle("settled");
      await done;

      expect(waitingSend).toHaveBeenCalledOnce();
      expect(mockCamera.switchNum).not.toHaveBeenCalled();
    });
  });

  describe("the car picks moved from Camera Controls (#1806)", () => {
    // Camera group 4, camera 2 on screen: the angle the director one-shots and
    // the Switch by modes keep, as Camera Controls' keys do.
    const TELEMETRY = { CamCarIdx: 1, CamGroupNumber: 4, CamCameraNumber: 2 } as unknown as TelemetryData;
    // The roster: car #7 has raw number 7, #07 raw 2007.
    const SESSION = {
      DriverInfo: {
        Drivers: [
          { CarIdx: 0, CarNumber: "7", CarNumberRaw: 7 },
          { CarIdx: 1, CarNumber: "07", CarNumberRaw: 2007 },
        ],
      },
    };

    let action: ReplayControl;
    let mockCamera: Record<string, ReturnType<typeof vi.fn>>;
    /** Every replay command the SDK offers, a spy each: a car pick sends none of them. */
    let mockReplay: Record<string, ReturnType<typeof vi.fn>>;

    beforeEach(async () => {
      vi.clearAllMocks();
      mockCamera = {
        switchNum: vi.fn(() => true),
        switchPos: vi.fn(() => true),
        focusOnLeader: vi.fn(() => true),
        focusOnIncident: vi.fn(() => true),
        focusOnMostExciting: vi.fn(() => true),
      };
      mockReplay = Object.fromEntries(
        [
          "play",
          "pause",
          "setPlaySpeed",
          "fastForward",
          "rewind",
          "slowMotion",
          "nextFrame",
          "prevFrame",
          "nextSession",
          "prevSession",
          "nextLap",
          "prevLap",
          "nextIncident",
          "prevIncident",
          "goToStart",
          "goToEnd",
          "setPlayPosition",
          "searchSessionTime",
        ].map((name) => [name, vi.fn(() => true)]),
      );

      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReturnValue({ replay: mockReplay, camera: mockCamera } as never);
      action = new ReplayControl();
      action["sdkController"].getCurrentTelemetry = vi.fn(() => TELEMETRY);
      action["sdkController"].getSessionInfo = vi.fn(() => SESSION as never);
    });

    afterEach(async () => {
      // The pinned command surface would otherwise leak into every later describe.
      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReset();
    });

    async function press(settings: Record<string, unknown>): Promise<void> {
      await action.onKeyDown({
        action: { id: "ctx-1", setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      } as never);
    }

    /** Every camera command sent, by name, in order. */
    function sent(): Array<[string, ...unknown[]]> {
      return Object.entries(mockCamera).flatMap(([name, fn]) =>
        fn.mock.calls.map((args): [string, ...unknown[]] => [name, ...args]),
      );
    }

    /** Every replay command sent, by name, in order. */
    function replaySent(): Array<[string, ...unknown[]]> {
      return Object.entries(mockReplay).flatMap(([name, fn]) =>
        fn.mock.calls.map((args): [string, ...unknown[]] => [name, ...args]),
      );
    }

    describe("Focus on Leader, Incident and Most Exciting", () => {
      it.each([
        ["focus-on-leader", "focusOnLeader"],
        ["focus-on-incident", "focusOnIncident"],
        ["focus-on-most-exciting", "focusOnMostExciting"],
      ] as const)("%s sends what Camera Controls does: %s at the angle on screen", async (mode, command) => {
        await press({ mode });

        expect(sent()).toEqual([[command, 4, 2]]);
      });

      it.each(["focus-on-leader", "focus-on-incident", "focus-on-most-exciting"])(
        "%s sends nothing without telemetry at the press, and warns",
        async (mode) => {
          action["sdkController"].getCurrentTelemetry = vi.fn(() => null);
          await press({ mode });

          expect(sent()).toEqual([]);
          expect(action["logger"].warn).toHaveBeenCalledWith("No telemetry available for camera focus");
        },
      );
    });

    describe("Switch by Position", () => {
      it("switches in iRacing's own order, at the angle on screen", async () => {
        await press({ mode: "switch-by-position", position: 3 });

        expect(sent()).toEqual([["switchPos", 3, 4, 2]]);
      });

      it("sends nothing without telemetry at the press, as Camera Controls does, and warns", async () => {
        action["sdkController"].getCurrentTelemetry = vi.fn(() => null);
        await press({ mode: "switch-by-position", position: 3 });

        expect(sent()).toEqual([]);
        expect(action["logger"].warn).toHaveBeenCalledWith("No telemetry available for camera focus");
      });

      it("refuses a position above P32767 at the press, which iRacing's broadcast would wrap (#1840)", async () => {
        await press({ mode: "switch-by-position", position: 65_537 });

        expect(sent()).toEqual([]);
        expect(action["logger"].warn).toHaveBeenCalledWith(
          "Switch by position refused: P65537 is above P32767, the highest iRacing's camera broadcast carries",
        );
      });

      it("still sends P32767, the highest the broadcast carries (#1840)", async () => {
        await press({ mode: "switch-by-position", position: 32_767 });

        expect(sent()).toEqual([["switchPos", 32_767, 4, 2]]);
      });
    });

    describe("Switch by Car Number", () => {
      it("resolves the stored number through the roster and switches to its raw number", async () => {
        await press({ mode: "switch-by-car-number", carNumber: "07" });

        expect(sent()).toEqual([["switchNum", 2007, 4, 2]]);
      });

      it("keeps #7 and #07 different cars (#1353)", async () => {
        await press({ mode: "switch-by-car-number", carNumber: "7" });

        expect(sent()).toEqual([["switchNum", 7, 4, 2]]);
      });

      it("skips a number that resolves to no car, with Camera Controls' log line, and sends nothing", async () => {
        // A leading-zero number the roster does not list is never sent (#1353).
        await press({ mode: "switch-by-car-number", carNumber: "099" });

        expect(sent()).toEqual([]);
        expect(action["logger"].info).toHaveBeenCalledWith(
          "Switch by car number skipped: car number not found in session info",
        );
      });

      it("sends nothing without telemetry at the press, and warns", async () => {
        action["sdkController"].getCurrentTelemetry = vi.fn(() => null);
        await press({ mode: "switch-by-car-number", carNumber: "7" });

        expect(sent()).toEqual([]);
        expect(action["logger"].warn).toHaveBeenCalledWith("No telemetry available for camera focus");
      });
    });

    it.each([
      ["focus-on-leader", {}],
      ["switch-by-position", { position: 2 }],
      ["switch-by-car-number", { carNumber: "7" }],
    ] as const)("%s sends no replay command and registers no replay busy look", async (mode, extra) => {
      await action.onWillAppear({
        action: { id: "ctx-1", isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings: { mode, ...extra } },
      } as never);
      await press({ mode, ...extra });

      expect(busy.register).not.toHaveBeenCalled();
      expect(getReplayGateRecord().search).toBeNull();
      expect(replaySent()).toEqual([]);
      expect(sent()).toHaveLength(1);
    });

    describe("Focus Select Car (#1806)", () => {
      /** The XL's selector grids (device type 2), as `profiles.json` lists them: the Car Selector alone (#1840). */
      const CAR_SELECTOR_ENTRIES = [{ name: "iRaceDeck Car Selector XL", label: "iRaceDeck Car Selector" }];

      it("the XL ships bundled profiles beside its Car Selector, which the dropdown must leave out", () => {
        expect(deviceProfileEntries(2)).toContainEqual(CAR_SELECTOR_ENTRIES[0]);
        expect(deviceProfileEntries(2).length).toBeGreaterThan(1);
      });
      const FOCUS_SELECT = { mode: "focus-select-car", focusSelectorProfile: "" };

      /** One key context on an XL (device type 2), all its events writing to the same `setSettings`. */
      function keyContext(id = "ctx-fsc") {
        const setSettings = vi.fn<(settings: Record<string, unknown>) => Promise<void>>(async () => {});
        const keyAction = {
          id,
          deviceId: "dev-1",
          deviceType: 2,
          isKey: () => true,
          isDial: () => false,
          setSettings,
          setTitle: vi.fn(async () => {}),
          setImage: vi.fn(async () => {}),
        };
        const event = (settings: Record<string, unknown>, superseded = false) =>
          ({ action: keyAction, payload: { settings }, isSuperseded: () => superseded }) as never;

        return { setSettings, event };
      }

      beforeEach(() => {
        _resetSelectIntents();
      });

      afterEach(() => {
        _resetSelectIntents();
        vi.mocked(resolveProfileNameForDevice).mockImplementation((name: string) => `${name} XL`);
        ContextSettingsActionBase.stampVersion = undefined;
      });

      it("presses through the shared Focus Select Car, the one Camera Controls' key makes", async () => {
        const { event } = keyContext();

        await action.onKeyDown(event({ ...FOCUS_SELECT, focusSelectorProfile: "My Grid" }));

        expect(pressFocusSelectCar).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ deviceId: "dev-1", deviceType: 2 }),
          "My Grid",
          expect.anything(),
        );
      });

      it("arms the device's focus intent and opens the Car Selector on its first page", async () => {
        const { event } = keyContext();

        await action.onKeyDown(event(FOCUS_SELECT));

        expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
        expect(requestProfileSwitch).toHaveBeenCalledExactlyOnceWith("dev-1", "iRaceDeck Car Selector XL", 0);
      });

      it("a key storing a profile that is no selector grid opens the Car Selector, its choice kept (#1840)", async () => {
        const { setSettings, event } = keyContext();
        const stored = { ...FOCUS_SELECT, focusSelectorProfile: "iRaceDeck Replay" };

        await action.onWillAppear(event(stored));
        await action.onKeyDown(event({ ...stored, _deviceProfiles: CAR_SELECTOR_ENTRIES }));

        expect(requestProfileSwitch).toHaveBeenCalledExactlyOnceWith("dev-1", "iRaceDeck Car Selector XL", 0);
        expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
        // The one write is the grid list; the stored pick is never touched.
        expect(setSettings).toHaveBeenCalledExactlyOnceWith({ ...stored, _deviceProfiles: CAR_SELECTOR_ENTRIES });
      });

      it("arms nothing when no selector profile resolves for the device", async () => {
        vi.mocked(resolveProfileNameForDevice).mockReturnValue(undefined);
        const { event } = keyContext();

        await action.onKeyDown(event(FOCUS_SELECT));

        expect(getSelectIntent("dev-1")).toBeUndefined();
        expect(requestProfileSwitch).not.toHaveBeenCalled();
      });

      it("sends nothing to iRacing: no camera command and no replay command", async () => {
        const { event } = keyContext();

        await action.onKeyDown(event(FOCUS_SELECT));

        expect(sent()).toEqual([]);
        expect(replaySent()).toEqual([]);
        expect(getReplayGateRecord().search).toBeNull();
      });

      it("writes the device's profile list on appear, through the newest settings (#1761)", async () => {
        // The base stamps the record first; the list write must carry the stamp.
        ContextSettingsActionBase.stampVersion = "3.10.0";
        const { setSettings, event } = keyContext();

        await action.onWillAppear(event(FOCUS_SELECT));

        expect(setSettings.mock.calls.map(([written]) => written)).toEqual([
          { ...FOCUS_SELECT, addedWithVersion: "3.10.0" },
          { ...FOCUS_SELECT, addedWithVersion: "3.10.0", _deviceProfiles: CAR_SELECTOR_ENTRIES },
        ]);
      });

      it("writes it when a key is moved to Focus Select Car, and not again once it is stored", async () => {
        const { setSettings, event } = keyContext();

        await action.onWillAppear(event({ mode: "play-pause" }));
        expect(setSettings).not.toHaveBeenCalled();

        await action.onDidReceiveSettings(event(FOCUS_SELECT));
        expect(setSettings).toHaveBeenCalledExactlyOnceWith({ ...FOCUS_SELECT, _deviceProfiles: CAR_SELECTOR_ENTRIES });

        await action.onDidReceiveSettings(event({ ...FOCUS_SELECT, _deviceProfiles: CAR_SELECTOR_ENTRIES }));
        expect(setSettings).toHaveBeenCalledTimes(1);
      });

      it("never writes the list in any other mode", async () => {
        const { setSettings, event } = keyContext();

        await action.onWillAppear(event({ mode: "switch-by-car-number", carNumber: "7" }));
        await action.onDidReceiveSettings(event({ mode: "jump-to-my-car" }));

        expect(setSettings).not.toHaveBeenCalled();
      });

      it("never writes the list from settings newer ones in another Mode have replaced (#1761)", async () => {
        const { setSettings, event } = keyContext();

        await action.onWillAppear(event(FOCUS_SELECT, true));
        await action.onDidReceiveSettings(event({ mode: "jump-to-my-car" }));

        expect(setSettings).not.toHaveBeenCalled();
      });
    });
  });

  describe("dial surface routing (#1316)", () => {
    // This suite's `CommonSettings.extend` is an identity parse, so the event
    // carries the parsed `dial` itself; `replay-control-settings.test.ts`
    // covers what the real schema makes of a stored object.
    const DIAL = ReplayControlDialSettings.parse({ pressAction: "reverse" });
    const mockReplay = { goToEnd: vi.fn(() => true) };
    /** A replay playing at 4x. */
    const REPLAY_4X = {
      IsReplayPlaying: true,
      ReplayPlaySpeed: 4,
      ReplayPlaySlowMotion: false,
      ReplayFrameNum: 4_000,
    } as TelemetryData;
    /** What telemetry reads in the post-seek blip, and from the car. */
    const NOT_PLAYING = { IsReplayPlaying: false, ReplayPlaySpeed: 8, ReplayFrameNum: 0 } as TelemetryData;

    let action: ReplayControl;

    function dialEvent(payload: Record<string, unknown> = {}, dial = DIAL) {
      return {
        action: { id: "dial-1", isDial: () => true, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings: { mode: "play-pause", dial }, ...payload },
      };
    }

    function keyEvent(actionId: string, settings: Record<string, unknown>) {
      return {
        action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    function nowReading(telemetry: TelemetryData | null): void {
      action["sdkController"].getCurrentTelemetry = vi.fn(() => telemetry);
    }

    /** The telemetry callback the action subscribed for a context. */
    function tickOf(contextId: string): (telemetry: TelemetryData | null) => void {
      const call = vi.mocked(action["sdkController"].subscribe).mock.calls.find(([id]) => id === contextId);

      if (!call) throw new Error(`no telemetry subscription for ${contextId}`);

      return (telemetry) => call[1](telemetry, telemetry !== null);
    }

    /** The host the action handed its dial surface. */
    function host(): ReplayControlDialHost {
      if (!dialSurface.host) throw new Error("the action constructed no dial surface");

      return dialSurface.host;
    }

    beforeEach(async () => {
      vi.clearAllMocks();
      _resetReplayCursor();
      _resetReplaySpeedState();
      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReturnValue({
        replay: mockReplay,
        camera: { switchNum: vi.fn(), noteCarKeyTapped: cameraFocus.noteCarKeyTapped },
      } as never);
      action = new ReplayControl();
    });

    afterEach(async () => {
      // The pinned command surface would otherwise leak into every later describe.
      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReset();
    });

    describe("what the host hands the stepping modes (#801)", () => {
      it.each(["jump-to-fastest-lap walk", "jump-to-race-start walk"])(
        "a Track Order turn cancels the %s, whose searches ride on the camera's car",
        (owner) => {
          const claim = claimReplayCursor(owner);

          // The one place the camera-switch policy lives since #1467: the engine's waiter calls it.
          cancelLapWalks("dial-track-order");

          expect(claim.cancelledBy).toBe("dial-track-order");
        },
      );

      it.each(["dial-lap", "replay-markers next", "jump-to-fastest-lap record jump", "jump-to-race-start jump"])(
        "a Track Order turn leaves %s standing",
        (owner) => {
          const claim = claimReplayCursor(owner);

          cancelLapWalks("dial-track-order");

          expect(claim.cancelledBy).toBeNull();
        },
      );

      it.each(["jump-to-fastest-lap walk", "dial-lap"])(
        "Jump to My Car switches the camera to the player's car and takes no cursor: %s is left standing",
        async (owner) => {
          const { getCommands } = await import("@iracedeck/deck-iracing");
          const camera = { switchNum: vi.fn(() => true) };

          vi.mocked(getCommands).mockReturnValue({ replay: mockReplay, camera } as never);
          // Read once by the check and once by the switch.
          vi.mocked(getCarNumberRawFromSessionInfo).mockReturnValueOnce(42).mockReturnValueOnce(42);
          action["sdkController"].getSessionInfo = vi.fn(() => ({ DriverInfo: { DriverCarIdx: 3 } }) as never);
          // A walk is the camera-switch waiter's to cancel (`cancelLapWalks`, #1467); a paced search's run is never.
          const claim = claimReplayCursor(owner);

          expect(host().canJumpToMyCar()).toBe(true);
          host().jumpToMyCar();

          expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(42, 0, 0);
          expect(claim.cancelledBy).toBeNull();
        },
      );

      it("Jump to My Car has nothing to switch to with no player's car, or no number for it", () => {
        action["sdkController"].getSessionInfo = vi.fn(() => ({ DriverInfo: { DriverCarIdx: -1 } }) as never);
        expect(host().canJumpToMyCar()).toBe(false);

        action["sdkController"].getSessionInfo = vi.fn(() => ({ DriverInfo: { DriverCarIdx: 3 } }) as never);
        vi.mocked(getCarNumberRawFromSessionInfo).mockReturnValueOnce(null);
        expect(host().canJumpToMyCar()).toBe(false);

        action["sdkController"].getSessionInfo = vi.fn(() => null as never);
        expect(host().canJumpToMyCar()).toBe(false);
      });

      it("the Car # and Position switch is the shared car-number send (#1806): group and camera kept, the SDK's answer returned", async () => {
        const { getCommands } = await import("@iracedeck/deck-iracing");
        const camera = { switchNum: vi.fn(() => false) };

        vi.mocked(getCommands).mockReturnValue({ replay: mockReplay, camera } as never);

        expect(host().switchToCarNumber(3042)).toBe(false);
        expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(3042, 0, 0);
      });

      it("reads the record through the keypad's own source: a lap step lands a second before the line", async () => {
        const { getReplaySessionStore, isReplaySessionStoreInitialized } = await import("@iracedeck/replay-store");
        const store = { laps: {}, sessions: {} };

        vi.mocked(isReplaySessionStoreInitialized).mockReturnValueOnce(true);
        vi.mocked(getReplaySessionStore).mockReturnValueOnce(store as never);
        vi.mocked(getCarNumberRawFromSessionInfo).mockReturnValueOnce(104);
        action["sdkController"].getSessionInfo = vi.fn(
          () =>
            ({
              WeekendInfo: { SubSessionID: 77 },
              SessionInfo: { Sessions: [{ SessionNum: 0 }, { SessionNum: 2 }] },
            }) as never,
        );

        const source = host().recordSource({ CamCarIdx: 4 } as TelemetryData);

        expect(source.store).toBe(store);
        expect(source.scope).toEqual({ subSessionId: 77 });
        expect(source.camCarIdx).toBe(4);
        expect(source.carNumberRaw(4)).toBe(104);
        expect(source.lapApproachFrames).toBe(60);
        expect(source.lastSessionNum).toBe(2);
        expect(host().recordSource(null).camCarIdx).toBeUndefined();
      });
    });

    describe("lifecycle", () => {
      it("a dial appearing goes to the surface with its dial settings, never onto the key path", async () => {
        const ev = dialEvent();

        await action.onWillAppear(ev as never);

        expect(dialSurface.willAppear).toHaveBeenCalledTimes(1);
        expect(dialSurface.willAppear).toHaveBeenCalledWith(ev.action, DIAL);
        expect(ev.action.setTitle).not.toHaveBeenCalled();
      });

      it("a dial joins the telemetry subscription after the surface knows it", async () => {
        await action.onWillAppear(dialEvent() as never);

        const subscribe = vi.mocked(action["sdkController"].subscribe);

        expect(subscribe).toHaveBeenCalledWith("dial-1", expect.any(Function));
        expect(dialSurface.willAppear.mock.invocationCallOrder[0]).toBeLessThan(subscribe.mock.invocationCallOrder[0]);
      });

      it("a key appearing never reaches the surface", async () => {
        await action.onWillAppear(keyEvent("key-1", { mode: "play-pause" }) as never);

        expect(dialSurface.willAppear).not.toHaveBeenCalled();
      });

      it("a dial's new settings go to the surface, never onto the key path", async () => {
        await action.onWillAppear(dialEvent() as never);
        const changed = ReplayControlDialSettings.parse({ pressAction: "jump-to-live" });
        const ev = dialEvent({}, changed);

        await action.onDidReceiveSettings(ev as never);

        expect(dialSurface.didReceiveSettings).toHaveBeenCalledWith(ev.action, changed);
      });

      it("a key's new settings never reach the surface", async () => {
        await action.onWillAppear(keyEvent("key-1", { mode: "play-pause" }) as never);
        await action.onDidReceiveSettings(keyEvent("key-1", { mode: "stop" }) as never);

        expect(dialSurface.didReceiveSettings).not.toHaveBeenCalled();
      });

      it("a disappearing dial leaves the surface and the subscription", async () => {
        nowReading(REPLAY_4X);
        await action.onWillAppear(dialEvent() as never);

        await action.onWillDisappear(dialEvent() as never);

        expect(dialSurface.willDisappear).toHaveBeenCalledWith("dial-1");
        expect(action["sdkController"].unsubscribe).toHaveBeenCalledWith("dial-1");
      });
    });

    describe("input", () => {
      it("a turn goes to the surface with its ticks and whether the dial was held", async () => {
        const held = dialEvent({ ticks: -3, pressed: true });
        const plain = dialEvent({ ticks: 2 });

        await action.onDialRotate(held as never);
        await action.onDialRotate(plain as never);

        expect(dialSurface.rotate).toHaveBeenNthCalledWith(1, held.action, DIAL, -3, true);
        expect(dialSurface.rotate).toHaveBeenNthCalledWith(2, plain.action, DIAL, 2, false);
      });

      it("a press and its release go to the surface", async () => {
        const ev = dialEvent();

        await action.onDialDown(ev as never);
        await action.onDialUp(ev as never);

        expect(dialSurface.down).toHaveBeenCalledWith(ev.action, DIAL);
        expect(dialSurface.up).toHaveBeenCalledWith("dial-1");
      });

      it("a touch goes to the surface with whether it was held", async () => {
        const tap = dialEvent({ hold: false });
        const longTouch = dialEvent({ hold: true });

        await action.onTouchTap(tap as never);
        await action.onTouchTap(longTouch as never);

        expect(dialSurface.touchTap).toHaveBeenNthCalledWith(1, tap.action, DIAL, false);
        expect(dialSurface.touchTap).toHaveBeenNthCalledWith(2, longTouch.action, DIAL, true);
      });

      it("no dial input sends a command of the action's own", async () => {
        await action.onWillAppear(dialEvent() as never);

        await action.onDialRotate(dialEvent({ ticks: 1 }) as never);
        await action.onDialDown(dialEvent() as never);
        await action.onDialUp(dialEvent() as never);
        await action.onTouchTap(dialEvent({ hold: false }) as never);

        expect(mockReplay.goToEnd).not.toHaveBeenCalled();
        expect(action["tapBinding"]).not.toHaveBeenCalled();
      });
    });

    describe("a dial's telemetry tick", () => {
      it("lets the surface compare its screen", async () => {
        await action.onWillAppear(dialEvent() as never);

        tickOf("dial-1")(REPLAY_4X);

        expect(dialSurface.onTick).toHaveBeenCalledWith("dial-1", expect.anything());
      });

      it("hands the surface the tick itself with its speed decoded, so the surface reads nothing for it", async () => {
        const quarterReverse = { ...REPLAY_4X, ReplayPlaySpeed: -3, ReplayPlaySlowMotion: true } as TelemetryData;
        const noSpeed = { IsReplayPlaying: true } as TelemetryData;
        await action.onWillAppear(dialEvent() as never);

        tickOf("dial-1")(quarterReverse);
        tickOf("dial-1")(noSpeed);
        tickOf("dial-1")(null);

        expect(dialSurface.onTick.mock.calls).toEqual([
          ["dial-1", { telemetry: quarterReverse, speed: { speed: -4, slowMotion: true } }],
          ["dial-1", { telemetry: noSpeed, speed: null }],
          ["dial-1", { telemetry: null, speed: null }],
        ]);
        expect(dialSurface.onTick.mock.calls[0][1]).toHaveProperty("telemetry", quarterReverse);
      });

      it("leaves the remembered speed to the engine, which feeds itself every tick in a replay (#1427)", async () => {
        await action.onWillAppear(dialEvent() as never);
        nowReading(REPLAY_4X);

        tickOf("dial-1")(REPLAY_4X);

        // The engine's own feed (`replay-speed-feed.ts`) is not wired here; the action's tick feeds nothing.
        expect(rememberedSpeed()).toEqual({ speed: 1, slowMotion: false });
      });

      it("shows a paused replay as paused", async () => {
        const paused = { ...REPLAY_4X, ReplayPlaySpeed: 0 } as TelemetryData;
        await action.onWillAppear(dialEvent() as never);
        nowReading(REPLAY_4X);
        tickOf("dial-1")(REPLAY_4X);

        nowReading(paused);
        tickOf("dial-1")(paused);

        expect(currentReplaySpeed().speed).toBe(0);
      });

      it("a disconnect reads as paused and still reaches the surface, so its box can dim", async () => {
        await action.onWillAppear(dialEvent() as never);
        nowReading(REPLAY_4X);
        tickOf("dial-1")(REPLAY_4X);
        dialSurface.onTick.mockClear();

        nowReading(null);
        tickOf("dial-1")(null);

        expect(currentReplaySpeed().speed).toBe(0);
        expect(dialSurface.onTick).toHaveBeenCalledWith("dial-1", { telemetry: null, speed: null });
      });
    });

    describe("the host the surface reads the action through", () => {
      it("says a replay is on screen through the post-seek blip, by the controller's debounced state", () => {
        nowReading(REPLAY_4X);
        expect(host().inReplay()).toBe(true);

        // Raw IsReplayPlaying reads false for ~300 ms after every seek.
        nowReading(NOT_PLAYING);
        expect(host().inReplay()).toBe(true);
      });

      it("says no replay is on screen from the car", () => {
        nowReading(NOT_PLAYING);

        expect(host().inReplay()).toBe(false);
      });

      it("hands over a fresh telemetry read every time, never the last tick a dial was delivered", async () => {
        expect(host().telemetry()).toBeNull();

        const paused = { ...REPLAY_4X, ReplayPlaySpeed: 0 } as TelemetryData;
        await action.onWillAppear(dialEvent() as never);
        nowReading(REPLAY_4X);
        tickOf("dial-1")(REPLAY_4X);
        expect(host().telemetry()).toBe(REPLAY_4X);

        // The replay pauses on a frame that does not advance SessionTick: no tick is delivered.
        nowReading(paused);

        expect(host().telemetry()).toBe(paused);
      });

      it("reads the controller once per ask", async () => {
        nowReading(REPLAY_4X);
        const read = vi.mocked(action["sdkController"].getCurrentTelemetry);
        read.mockClear();

        host().telemetry();
        host().telemetry();

        expect(read).toHaveBeenCalledTimes(2);
      });

      it("jumpToLive is the keypad's own jump: cursor take, goToEnd and the replay-state note", () => {
        const cancelledBy = vi.fn();
        claimReplayCursor("fastest-lap", cancelledBy);
        vi.spyOn(action["sdkController"], "noteReplayLeftForLive");

        host().jumpToLive("dial-1");

        expect(cancelledBy).toHaveBeenCalledWith("jump-to-live");
        expect(mockReplay.goToEnd).toHaveBeenCalledTimes(1);
        expect(action["sdkController"].noteReplayLeftForLive).toHaveBeenCalledTimes(1);
      });

      it("jumpToLive goes out under the dial's own token, so its box can show the busy look (#1437)", () => {
        host().jumpToLive("dial-1");

        expect(mockReplay.goToEnd).toHaveBeenCalledTimes(1);
        expect(getReplayGateRecord().search?.origin).toBe("dial-1");
      });
    });

    describe("a command a key sends supersedes the dial's pending speed", () => {
      // Every keypad mode takes the replay cursor before it sends (the replay
      // command gate's press, #1430), and a cursor take supersedes the pending
      // speed for what the surfaces show (#1427: the gate's own reads keep it).
      const keyReplay = {
        play: vi.fn(() => true),
        pause: vi.fn(() => true),
        setPlaySpeed: vi.fn(() => true),
        fastForward: vi.fn(() => true),
        nextLap: vi.fn(() => true),
        goToEnd: vi.fn(() => true),
      };
      const PAUSED = { speed: 0, slowMotion: false };
      /** What the tick still carries inside the hold: the replay at 4x. */
      const STALE_4X = { speed: 4, slowMotion: false };
      let t0: number;

      beforeEach(async () => {
        const { getCommands } = await import("@iracedeck/deck-iracing");

        vi.mocked(getCommands).mockReturnValue({
          replay: keyReplay,
          camera: { switchNum: vi.fn(), noteCarKeyTapped: cameraFocus.noteCarKeyTapped },
        } as never);
        t0 = Date.now();
      });

      it.each<[string, Record<string, unknown>, { speed: number; slowMotion: boolean }]>([
        ["Play/Pause", { mode: "play-pause" }, { speed: 1, slowMotion: false }],
        ["Stop", { mode: "stop" }, PAUSED],
        ["Fast Forward", { mode: "fast-forward", stepRate: 1 }, { speed: 2, slowMotion: false }],
        ["Set Speed", { mode: "set-speed", speed: "2" }, { speed: 2, slowMotion: false }],
        ["Next Lap", { mode: "next-lap" }, STALE_4X],
        ["Jump to Live", { mode: "jump-to-live" }, STALE_4X],
      ])(
        "a %s key inside the hold drops the dial's pending speed: the live speed is the key's own send, or telemetry",
        async (_name, settings, after) => {
          await action.onWillAppear(keyEvent("key-1", settings) as never);

          // A record step sends nothing outside a replay (#1426): Next Lap is pressed in one.
          if (settings.mode === "next-lap") nowReading(REPLAY_4X);

          // A Frame Jog detent paused the playing replay: the dial reads 0x for the hold.
          noteReplaySpeedSent(PAUSED, t0, { rememberSpeed: true });
          expect(resolveLiveSpeed(STALE_4X, t0 + 10)).toEqual(PAUSED);

          await action.onKeyDown(keyEvent("key-1", settings) as never);
          // Released, so Fast Forward's long-press repeat does not outlive the test.
          await action.onKeyUp(keyEvent("key-1", settings) as never);

          // The key's take dropped the dial's pause; a speed the key sent is the engine's record now (#1467).
          expect(resolveLiveSpeed(STALE_4X, t0 + 20)).toEqual(after);
        },
      );

      it("the key's speed is then remembered from telemetry again", async () => {
        await action.onWillAppear(keyEvent("key-1", { mode: "set-speed", speed: "8" }) as never);
        nowReading(REPLAY_4X);
        noteReplaySpeedSent(PAUSED, Date.now(), { rememberSpeed: true });

        await action.onKeyDown(keyEvent("key-1", { mode: "set-speed", speed: "8" }) as never);
        const eightTimes = { ...REPLAY_4X, ReplayPlaySpeed: 8 } as TelemetryData;
        nowReading(eightTimes);
        // The tick, as the engine's own feed hands it to the speed state (#1427).
        noteTelemetrySpeed({ speed: 8, slowMotion: false }, Date.now());

        expect(rememberedSpeed()).toEqual({ speed: 8, slowMotion: false });
      });

      it("a key press leaves the remembered speed alone", async () => {
        await action.onWillAppear(keyEvent("key-1", { mode: "stop" }) as never);
        noteReplaySpeedSent(STALE_4X, t0, { rememberSpeed: true });

        await action.onKeyDown(keyEvent("key-1", { mode: "stop" }) as never);

        expect(rememberedSpeed()).toEqual(STALE_4X);
      });

      it("a Speed Display key, which sends nothing, leaves the pending speed standing", async () => {
        await action.onWillAppear(keyEvent("key-1", { mode: "speed-display" }) as never);
        noteReplaySpeedSent(PAUSED, t0, { rememberSpeed: true });

        await action.onKeyDown(keyEvent("key-1", { mode: "speed-display" }) as never);

        expect(resolveLiveSpeed(STALE_4X, t0 + 10)).toEqual(PAUSED);
      });
    });
  });

  describe("jump-to-fastest-lap", () => {
    // The press, its record jump and its walk are the replay engine's (#1467);
    // their tests are its `fastest-lap-press.test.ts`. Here: what the key hands
    // the engine, and what the key does around a press — its icons, the replay
    // busy indicator, another key cancelling a walk — over the engine wired to
    // this action's controller. A disconnect dropping the walk's session map is
    // the engine's own, on its `replayLeft` (`fastest-lap-press.test.ts`).
    function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
      return {
        action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    const mockReplay = {
      play: vi.fn(() => true),
      pause: vi.fn(() => true),
      setPlaySpeed: vi.fn<(speed: number, slowMotion?: boolean) => boolean>(() => true),
      nextFrame: vi.fn(() => true),
      prevFrame: vi.fn(() => true),
      nextLap: vi.fn(() => true),
      prevLap: vi.fn(() => true),
      nextSession: vi.fn(() => true),
      prevSession: vi.fn(() => true),
      goToStart: vi.fn(() => true),
      goToEnd: vi.fn(() => true),
      setPlayPosition: vi.fn<(mode: ReplayPosMode, frameNumber: number) => boolean>(() => true),
      searchSessionTime: vi.fn(() => true),
    };

    /**
     * Sets the **Replay jump playback** global setting (#1276) beside the
     * search delay. `undefined` leaves the key out, which reads as Remember.
     */
    function setJumpPlayback(mode: ReplayJumpPlayback | undefined, fastestLapSearchDelayMs = 400): void {
      vi.mocked(getGlobalSettings).mockReturnValue({
        fastestLapSearchDelayMs,
        ...(mode === undefined ? {} : { replayJumpPlayback: mode }),
      } as ReturnType<typeof getGlobalSettings>);
    }

    const mockCamera = {
      switchNum: vi.fn(() => true),
    };

    /**
     * The per-session replay record (#1203). `findLapStart` defaults to a
     * miss so the dispatch walks; a test that wants the lookup path returns a
     * hit from it.
     */
    const mockStore = {
      laps: {
        findLapStart: vi.fn<(query: LapStartQuery & { subSessionId?: number }) => LapStartLookup>(() => ({
          hit: false,
          reason: "no file",
        })),
        recordLapStart: vi.fn<(record: LapStartRecord & { subSessionId?: number }) => boolean>(() => true),
        recordLapTime: vi.fn(() => true),
      },
    };

    let action: ReplayControl;

    beforeEach(async () => {
      vi.clearAllMocks();
      const { getReplaySessionStore, isReplaySessionStoreInitialized } = await import("@iracedeck/replay-store");
      const { getCommands } = await import("@iracedeck/deck-iracing");
      // getCarNumberRawFromSessionInfo is mocked in the shared @iracedeck/iracing-sdk block;
      // default it to returning the carIdx as the raw number so individual tests don't have
      // to wire fake session info.
      vi.mocked(getCarNumberRawFromSessionInfo).mockImplementation((_si: unknown, idx: number) => idx);
      vi.mocked(getCommands).mockReturnValue({ replay: mockReplay, camera: mockCamera } as any);
      vi.mocked(isReplaySessionStoreInitialized).mockReturnValue(true);
      vi.mocked(getReplaySessionStore).mockReturnValue(mockStore as any);
      mockStore.laps.findLapStart.mockImplementation(() => ({ hit: false, reason: "no file" }));
      mockStore.laps.recordLapStart.mockImplementation(() => true);

      // A test may wrap or replace these; the buffer helpers re-wire only the cursor commands.
      for (const command of [mockReplay.play, mockReplay.pause, mockCamera.switchNum]) {
        command.mockReset();
        command.mockImplementation(() => true);
      }

      mockReplay.setPlaySpeed.mockReset();
      mockReplay.setPlaySpeed.mockImplementation(() => true);

      // Play, so that the end of a press is one command these tests can see on
      // the buffers' paused replay: `setPlaySpeed(1, false)`. Under the default
      // (Remember) a paused replay ends a press with no command at all.
      setJumpPlayback("play");
      action = new ReplayControl();
      // The engine reads this action's controller and logs its presses on
      // this action's logger (#1467). Every engine module was reset in the
      // outer beforeEach — the walk's session-map cache, the in-flight slot and
      // the cursor claim included. The replay command gate (#1430) reads the
      // replay the buffers simulate, so the jumps a press sends read back and
      // nothing stands after a walk.
      configureEngine({
        ...engineOverAction(action),
        readTelemetry: () => action["sdkController"].getCurrentTelemetry(),
        inReplay: () => true,
      });
    });

    afterEach(() => {
      setJumpPlayback(undefined);
    });

    it("the Jump to Fastest Lap key hands the engine its context and target", async () => {
      vi.mocked(pressJumpToFastestLap).mockReturnValueOnce({ kind: "refused", reason: "test" });

      await action.onWillAppear(
        fakeEvent("ctx-1", { mode: "jump-to-fastest-lap", fastestLapTarget: "always-my-car" }) as any,
      );
      await action.onKeyDown(
        fakeEvent("ctx-1", { mode: "jump-to-fastest-lap", fastestLapTarget: "always-my-car" }) as any,
      );

      expect(pressJumpToFastestLap).toHaveBeenCalledExactlyOnceWith({ origin: "ctx-1", target: "always-my-car" });
      expect(busy.toldFailed).not.toHaveBeenCalled();
    });

    it("an ignored Jump to Fastest Lap press is told as one that failed", async () => {
      vi.mocked(pressJumpToFastestLap).mockReturnValueOnce({ kind: "ignored" });

      await action.onWillAppear(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
      await action.onKeyDown(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);

      await pressSettled();

      expect(busy.toldFailed).toHaveBeenCalledExactlyOnceWith("ctx-1");
    });

    describe("dispatch", () => {
      /** A buffer over this action's controller and this describe's replay (`lap-walk-buffer.test-support.ts`). */
      function singleSessionBuffer(
        carIdx: number,
        fastestLap: number,
        opts: Parameters<typeof oneSessionLapBuffer>[4] = {},
      ): ReturnType<typeof oneSessionLapBuffer> {
        return oneSessionLapBuffer(action["sdkController"], mockReplay, carIdx, fastestLap, opts);
      }

      /** Every cursor- or speed-affecting replay command the walk and the lookup can send. */
      function countReplayCommands(): number {
        return [
          mockReplay.pause,
          mockReplay.play,
          mockReplay.setPlaySpeed,
          mockReplay.goToStart,
          mockReplay.goToEnd,
          mockReplay.nextSession,
          mockReplay.nextLap,
          mockReplay.prevLap,
          mockReplay.setPlayPosition,
        ].reduce((n, command) => n + command.mock.calls.length, 0);
      }

      /** The searches only a walk sends. */
      function walkSearches(): number {
        return [mockReplay.goToStart, mockReplay.nextSession, mockReplay.nextLap, mockReplay.prevLap].reduce(
          (n, command) => n + command.mock.calls.length,
          0,
        );
      }

      describe("walk repairs (#1203)", () => {
        it("a play-pause dispatch during a walk cancels it; the walk sends nothing more", async () => {
          vi.useFakeTimers();

          try {
            singleSessionBuffer(4, 4);

            await action.onWillAppear(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await action.onKeyDown(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await vi.advanceTimersByTimeAsync(1200);

            const searchesBefore = walkSearches();

            // The cache says paused (the walk mirrored its pause), so Play/Pause sends play.
            await action.onKeyDown(fakeEvent("ctx-2", { mode: "play-pause" }) as any);

            expect(action["logger"].info).toHaveBeenCalledWith("Jump to fastest lap: walk cancelled by play-pause");

            await runPressOut();

            // The walk sent nothing more. The Play went out once: the walk's
            // last Next Session search shows nothing on a paused replay, so the
            // Play waited until that search could no longer be running and then
            // went out by the gate's takeover (#1430).
            expect(walkSearches()).toBe(searchesBefore);
            expect(mockReplay.pause).toHaveBeenCalledTimes(1);
            expect(mockReplay.play).toHaveBeenCalledTimes(1);
            expect(sentSpeeds.at(-1)).toEqual({ speed: 1, slowMotion: false });
            expect(mockStore.laps.recordLapStart).not.toHaveBeenCalled();

            // The slot is released: a new press walks.
            await action.onKeyDown(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await runPressOut();

            expect(mockReplay.pause).toHaveBeenCalledTimes(2);
          } finally {
            vi.useRealTimers();
          }
        });
      });

      describe("the walk refuses what it cannot verify (#1203 review)", () => {
        it.each([-1, undefined])(
          "refuses a press while SessionNum is %s (the post-jump transient) before any command",
          async (sessionNum) => {
            singleSessionBuffer(4, 4);
            const settled = action["sdkController"].getCurrentTelemetry;

            action["sdkController"].getCurrentTelemetry = vi.fn(() => ({
              ...(settled() as any),
              SessionNum: sessionNum,
              // The CarIdxBestLapNum fallback still names a lap in the transient.
              CarIdxBestLapNum: new Array(64).fill(4),
            }));

            await action.onWillAppear(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await action.onKeyDown(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);

            expect(action["logger"].info).toHaveBeenCalledWith(
              "Jump to fastest lap: replay session not settled yet; press ignored",
            );
            // Not a press ignored behind one in flight: out of #1437's scope.
            expect(busy.toldFailed).not.toHaveBeenCalled();
            expect(mockCamera.switchNum).not.toHaveBeenCalled();
            expect(mockStore.laps.findLapStart).not.toHaveBeenCalled();
            expect(countReplayCommands()).toBe(0);
            expect(_getFastestLapSessionCache()).toBeNull();
          },
        );
      });

      describe("one walk at a time, without holding a cancelled one's slot (#1203 review)", () => {
        it("a second press during a walk sends no camera switch", async () => {
          vi.useFakeTimers();

          try {
            singleSessionBuffer(4, 4);

            await action.onWillAppear(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await action.onWillAppear(fakeEvent("ctx-2", { mode: "jump-to-fastest-lap" }) as any);
            await action.onKeyDown(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await vi.advanceTimersByTimeAsync(1200);

            // The second key's switch is never sent: from a key with another
            // target it would re-frame the car the camera-relative lap search
            // follows mid-walk.
            await action.onKeyDown(fakeEvent("ctx-2", { mode: "jump-to-fastest-lap" }) as any);

            expect(mockCamera.switchNum).toHaveBeenCalledExactlyOnceWith(4, 0, 0);
            expect(action["logger"].info).toHaveBeenCalledWith(
              "Jump to fastest lap: previous press still in flight; press ignored",
            );
            // The ignored key shows not done (#1437); the walking one is left alone.
            await pressSettled();
            expect(busy.toldFailed).toHaveBeenCalledExactlyOnceWith("ctx-2");

            await vi.runAllTimersAsync();

            expect(mockStore.laps.recordLapStart).toHaveBeenCalledExactlyOnceWith(
              expect.objectContaining({ carIdx: 4, lap: 4 }),
            );
          } finally {
            vi.useRealTimers();
          }
        });

        it("a cancelled walk does not block a new one while it unwinds, and its finally leaves the new walk's slot alone", async () => {
          vi.useFakeTimers();

          try {
            singleSessionBuffer(4, 4);

            await action.onWillAppear(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await action.onWillAppear(fakeEvent("ctx-2", { mode: "play-pause" }) as any);
            await action.onKeyDown(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await vi.advanceTimersByTimeAsync(1200);

            // Play/Pause takes the cursor; the walk is still inside its sleep.
            await action.onKeyDown(fakeEvent("ctx-2", { mode: "play-pause" }) as any);
            expect(action["logger"].info).toHaveBeenCalledWith("Jump to fastest lap: walk cancelled by play-pause");

            // Re-press at once: the new walk starts (its camera switch), not "press ignored".
            await action.onKeyDown(fakeEvent("ctx-1", { mode: "jump-to-fastest-lap" }) as any);
            await vi.advanceTimersByTimeAsync(0);

            expect(action["logger"].info).not.toHaveBeenCalledWith(
              "Jump to fastest lap: previous press still in flight; press ignored",
            );
            expect(mockCamera.switchNum).toHaveBeenCalledTimes(2);

            const newWalk = _activeLapPress();

            expect(newWalk?.claim.cancelledBy).toBeNull();

            // Let the old walk's sleep end and unwind: the slot still holds the new walk.
            await vi.advanceTimersByTimeAsync(100);
            expect(_activeLapPress()).toBe(newWalk);

            await runPressOut();

            // Exactly one walk converged and recorded; the cancelled one sent nothing more.
            expect(mockStore.laps.recordLapStart).toHaveBeenCalledTimes(1);
            expect(_activeLapPress()).toBeNull();
            expect(
              vi.mocked(action["logger"].info).mock.calls.filter((c) => String(c[0]).includes("walk cancelled")),
            ).toHaveLength(1);
          } finally {
            vi.useRealTimers();
          }
        });
      });
    });
  });

  describe("long-press repeat", () => {
    /** Create a minimal fake event with the given action ID and settings. */
    function fakeEvent(actionId: string, settings: Record<string, unknown> = {}) {
      return {
        action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    const mockReplay = {
      play: vi.fn(() => true),
      pause: vi.fn(() => true),
      setPlaySpeed: vi.fn(() => true),
    };

    let action: ReplayControl;

    beforeEach(async () => {
      vi.clearAllMocks();
      const { getCommands } = await import("@iracedeck/deck-iracing");
      vi.mocked(getCommands).mockReturnValue({
        replay: mockReplay,
        camera: { switchNum: vi.fn(), noteCarKeyTapped: cameraFocus.noteCarKeyTapped },
      } as any);
      action = new ReplayControl();
      await action.onWillAppear(fakeEvent("action-1", { mode: "fast-forward" }) as any);
    });

    it("should log a warning when safety timeout triggers", async () => {
      vi.useFakeTimers();

      try {
        await action.onKeyDown(fakeEvent("action-1", { mode: "fast-forward" }) as any);

        await vi.advanceTimersByTimeAsync(15_000);

        expect(action["logger"].warn).toHaveBeenCalledWith(expect.stringContaining("safety timeout"));
      } finally {
        vi.useRealTimers();
      }
    });

    it("should clear safety timeout when keyUp arrives normally", async () => {
      vi.useFakeTimers();

      try {
        await action.onKeyDown(fakeEvent("action-1", { mode: "fast-forward" }) as any);

        await vi.advanceTimersByTimeAsync(500);
        await action.onKeyUp(fakeEvent("action-1") as any);

        // Advance past safety timeout — no error, nothing happens
        await vi.advanceTimersByTimeAsync(15_000);
        expect(action["logger"].warn).not.toHaveBeenCalledWith(expect.stringContaining("safety timeout"));
      } finally {
        vi.useRealTimers();
      }
    });

    it("should fire exactly once for a quick tap shorter than the hold threshold", async () => {
      vi.useFakeTimers();

      try {
        await action.onKeyDown(fakeEvent("action-1", { mode: "fast-forward" }) as any);
        // Initial keyDown fires executeMode once.
        expect(mockReplay.setPlaySpeed).toHaveBeenCalledTimes(1);

        // Release well before the 500ms initial delay.
        await vi.advanceTimersByTimeAsync(100);
        await action.onKeyUp(fakeEvent("action-1") as any);

        // No further repeats even after a long wait.
        await vi.advanceTimersByTimeAsync(5_000);
        expect(mockReplay.setPlaySpeed).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should repeat while held using a self-awaiting loop", async () => {
      vi.useFakeTimers();

      try {
        await action.onKeyDown(fakeEvent("action-1", { mode: "fast-forward" }) as any);
        expect(mockReplay.setPlaySpeed).toHaveBeenCalledTimes(1);

        // Initial hold delay must elapse before the loop starts.
        await vi.advanceTimersByTimeAsync(499);
        expect(mockReplay.setPlaySpeed).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(1);
        // Hold threshold crossed; loop is scheduled, first tick fires
        // LONG_PRESS_REPEAT_GAP_MS (250ms) later.
        expect(mockReplay.setPlaySpeed).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(250);
        expect(mockReplay.setPlaySpeed).toHaveBeenCalledTimes(2);

        await vi.advanceTimersByTimeAsync(250);
        expect(mockReplay.setPlaySpeed).toHaveBeenCalledTimes(3);

        await action.onKeyUp(fakeEvent("action-1") as any);

        // After release, no further fires.
        await vi.advanceTimersByTimeAsync(500);
        expect(mockReplay.setPlaySpeed).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it("should stop the repeat loop immediately when onDidReceiveSettings fires mid-hold", async () => {
      vi.useFakeTimers();

      try {
        await action.onKeyDown(fakeEvent("action-1", { mode: "fast-forward" }) as any);

        // Settings update mid-hold should clear both heldButtons and timers.
        await vi.advanceTimersByTimeAsync(200);
        await action.onDidReceiveSettings(fakeEvent("action-1", { mode: "fast-forward" }) as any);

        // No further fires after the mid-hold settings update.
        const callsBefore = mockReplay.setPlaySpeed.mock.calls.length;
        await vi.advanceTimersByTimeAsync(20_000);
        expect(mockReplay.setPlaySpeed.mock.calls.length).toBe(callsBefore);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("jump-to-live and the controller's replay grace (#1230, #1324)", () => {
    const mockReplay = { goToEnd: vi.fn(() => true) };
    /** A replay at frame 4 000; `ReplayFrameNumEnd` is the frames left. */
    const REPLAY = { IsReplayPlaying: true, ReplayFrameNum: 4_000, ReplayFrameNumEnd: 90_000 } as TelemetryData;
    /** What telemetry reads in the post-seek blip, and from the car. */
    const NOT_PLAYING = { IsReplayPlaying: false, ReplayFrameNum: 0, ReplayFrameNumEnd: 90_000 } as TelemetryData;
    let action: ReplayControl;
    let t0: number;

    function fakeEvent(settings: Record<string, unknown>) {
      return { action: { id: "ctx-live", setTitle: vi.fn(), setImage: vi.fn() }, payload: { settings } };
    }

    function inSession(simMode: string): void {
      action["sdkController"].getSessionInfo = vi.fn(() => ({ WeekendInfo: { SimMode: simMode } }) as any);
    }

    /** The replay tick before the press, then the state a blip tick reads 50 ms after it. */
    async function pressJumpToLive(): Promise<{ inReplay: boolean; frame: number | null }> {
      const sdk = action["sdkController"];

      sdk.getCurrentTelemetry = vi.fn(() => REPLAY);
      sdk.getReplayState(t0);
      await action.onKeyDown(fakeEvent({ mode: "jump-to-live" }) as any);
      sdk.getCurrentTelemetry = vi.fn(() => NOT_PLAYING);

      return sdk.getReplayState(t0 + 50);
    }

    beforeEach(async () => {
      vi.clearAllMocks();
      _resetReplayCursor();
      mockReplay.goToEnd.mockReturnValue(true);
      const { getCommands } = await import("@iracedeck/deck-iracing");
      vi.mocked(getCommands).mockReturnValue({
        replay: mockReplay,
        camera: { switchNum: vi.fn(), noteCarKeyTapped: cameraFocus.noteCarKeyTapped },
      } as any);
      action = new ReplayControl();
      vi.spyOn(action["sdkController"], "noteReplayLeftForLive");
      t0 = Date.now();
    });

    it("a jump to live in a live session leaves the replay for the car: no grace follows", async () => {
      inSession("full");

      expect(await pressJumpToLive()).toMatchObject({ inReplay: false, frame: 90_000 });
      expect(mockReplay.goToEnd).toHaveBeenCalledOnce();
      expect(action["sdkController"].noteReplayLeftForLive).toHaveBeenCalledOnce();
    });

    it("a jump to live that was not sent tells the controller nothing: the grace stands", async () => {
      inSession("full");
      mockReplay.goToEnd.mockReturnValue(false);

      expect(await pressJumpToLive()).toMatchObject({ inReplay: true, frame: 4_000 });
      expect(action["sdkController"].noteReplayLeftForLive).not.toHaveBeenCalled();
    });

    it("in a saved replay the jump only seeks to the end of the file: the grace stands", async () => {
      inSession("replay");

      expect(await pressJumpToLive()).toMatchObject({ inReplay: true, frame: 4_000 });
      expect(mockReplay.goToEnd).toHaveBeenCalledOnce();
      // The action tells the controller every sent goToEnd; the saved-replay rule is the SDK's.
      expect(action["sdkController"].noteReplayLeftForLive).toHaveBeenCalledOnce();
    });
  });

  // The replay command gate (#1430): every key of this action sends through it,
  // so a key pressed while a position jump is under way sends nothing but a
  // position jump into it, and a command that waits goes out on the read-back.
  // Against the gate's fake iRacing replay, which counts a command sent into a
  // jump or into a search on its way as thrown.
  describe("a key pressed while a replay jump is under way (#1430)", () => {
    /** Where every jump under way here is going: about 1.6 s of seeking from the frame the replay starts on. */
    const TARGET = 300_000;
    /** Where Jump to Fastest Lap's record says the lap starts: its jump goes one second before it. */
    const LAP_START = TARGET + 60;
    /** How far the fake's Next Lap search goes. */
    const LAP_FRAMES = 3_000;
    const MY_CAR = 9;

    let action: ReplayControl;
    let sim: FakeReplay;
    const camera = {
      switchNum: vi.fn<(carNum: number, group: number, cam: number) => boolean>(() => true),
      noteCarKeyTapped: cameraFocus.noteCarKeyTapped,
    };

    function fakeEvent(actionId: string, settings: Record<string, unknown>) {
      return {
        action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    /** A tap: down and straight up, so a mode with a long-press repeat sends once. */
    async function pressKey(contextId: string, mode: string): Promise<void> {
      await action.onWillAppear(fakeEvent(contextId, { mode }) as any);
      await action.onKeyDown(fakeEvent(contextId, { mode }) as any);
      await action.onKeyUp(fakeEvent(contextId, { mode }) as any);
    }

    /** The three jumps a key can meet under way. Each sends its seek at once, from a paused replay. */
    const JUMPS_UNDER_WAY: [string, () => void][] = [
      [
        "a marker jump",
        () => {
          const jump = beginReplayJump("replay-markers next", sim.telemetry(), undefined, Date.now(), {
            origin: "ctx-marker",
            frame: TARGET,
          });

          void runReplayJump(jump, { frame: TARGET, readTelemetry: () => sim.telemetry() }).finally(() => jump.end());
        },
      ],
      [
        "a fastest-lap record jump",
        () => {
          void jumpToRecordedLapStart("ctx-fastest", {
            carIdx: 4,
            carNum: 4,
            lap: 3,
            frame: LAP_START,
            timeMs: null,
          });
        },
      ],
      [
        "a dial jump",
        () => {
          pressReplayCommand({ kind: "jump", frame: TARGET }, { by: "dial-frame-jog", origin: "ctx-dial" });
        },
      ],
    ];

    /** The frame each jump under way is going to: a record jump lands one second before its lap start. */
    function targetOf(name: string): number {
      return name === "a fastest-lap record jump" ? LAP_START - 60 : TARGET;
    }

    beforeEach(async () => {
      vi.useFakeTimers();
      sim = fakeReplay({ frame: 100_000, searches: { nextLap: (from) => from + LAP_FRAMES } });

      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReturnValue({ replay: sim.replay, camera } as any);
      vi.mocked(getCarNumberRawFromSessionInfo).mockImplementation((_si: unknown, idx: number) => idx);
      vi.mocked(getGlobalSettings).mockReturnValue({
        fastestLapSearchDelayMs: 400,
        replayJumpPlayback: "remember",
      } as ReturnType<typeof getGlobalSettings>);
      camera.switchNum.mockReset();
      camera.switchNum.mockImplementation(() => true);
      _resetReplayCursor();
      action = new ReplayControl();
      action["sdkController"].getCurrentTelemetry = vi.fn(() => sim.telemetry());
      action["sdkController"].getSessionInfo = vi.fn(() => ({ DriverInfo: { DriverCarIdx: MY_CAR } }) as any);
      // Over this action's controller and logger: the record jump is the engine's (#1467) and logs where the action did.
      configureEngine({
        ...engineOverAction(action),
        replay: () => sim.replay,
        readTelemetry: () => sim.telemetry(),
        inReplay: () => true,
      });
    });

    afterEach(() => {
      vi.mocked(getGlobalSettings).mockReturnValue({ fastestLapSearchDelayMs: 400 } as ReturnType<
        typeof getGlobalSettings
      >);
      vi.useRealTimers();
    });

    /** The commands sent from `from` on, by name. */
    const callsFrom = (from: number): string[] => sim.calls.slice(from).map((call) => call.split(" ")[0]);

    describe.each(JUMPS_UNDER_WAY)("with %s under way", (name, startJump) => {
      const target = targetOf(name);

      /** Starts the jump, lets it get going, and returns where the commands it sent end. */
      async function jumpUnderWay(): Promise<number> {
        startJump();
        await vi.advanceTimersByTimeAsync(100);

        expect(sim.busy()).toBe(true);

        return sim.calls.length;
      }

      it("Play / Pause waits for the landing, then plays from the target", async () => {
        const from = await jumpUnderWay();

        await pressKey("ctx-play", "play-pause");

        expect(callsFrom(from)).toEqual([]);

        await vi.advanceTimersByTimeAsync(5_000);

        expect(callsFrom(from)).toEqual(["play"]);
        expect(sim.thrown).toBe(0);
        expect(sim.speed()).toEqual({ speed: 1, slowMotion: false });
        expect(sim.frame()).toBeGreaterThanOrEqual(target);
      });

      it("a speed mode waits for the landing, then sets its speed there", async () => {
        const from = await jumpUnderWay();

        await pressKey("ctx-ff", "fast-forward");

        expect(callsFrom(from)).toEqual([]);

        await vi.advanceTimersByTimeAsync(5_000);

        expect(sim.calls.slice(from)).toEqual(["setPlaySpeed 2 false"]);
        expect(sim.thrown).toBe(0);
        expect(sim.speed()).toEqual({ speed: 2, slowMotion: false });
      });

      it("a frame step becomes a position jump one frame on from the target", async () => {
        const from = await jumpUnderWay();

        await pressKey("ctx-step", "frame-forward");

        expect(callsFrom(from)).toEqual(["setPlayPosition"]);

        await vi.advanceTimersByTimeAsync(5_000);

        expect(callsFrom(from)).toEqual(["setPlayPosition"]);
        expect(sim.thrown).toBe(0);
        expect(sim.frame()).toBe(target + 1);
        expect(sim.speed()).toEqual({ speed: 0, slowMotion: false });
      });

      it("the long-press repeat of a frame step sends nothing but position jumps into it", async () => {
        const from = await jumpUnderWay();

        await action.onWillAppear(fakeEvent("ctx-step", { mode: "frame-forward" }) as any);
        await action.onKeyDown(fakeEvent("ctx-step", { mode: "frame-forward" }) as any);
        // The first step, then the repeat from half a second on.
        await vi.advanceTimersByTimeAsync(1_100);
        await action.onKeyUp(fakeEvent("ctx-step", { mode: "frame-forward" }) as any);

        const steps = vi
          .mocked(action["logger"].info)
          .mock.calls.filter(([line]) => line === "Replay frame-forward executed").length;

        expect(steps).toBeGreaterThan(1);
        // The first step met the seek under way and went out as a position
        // jump one frame on from its target. That retarget lands at once, and
        // the steps after it meet a quiet replay, where a real frame step goes.
        expect(callsFrom(from)[0]).toBe("setPlayPosition");
        expect(callsFrom(from).every((call) => call === "setPlayPosition" || call === "nextFrame")).toBe(true);

        await vi.advanceTimersByTimeAsync(5_000);

        expect(sim.thrown).toBe(0);
        expect(sim.frame()).toBe(target + steps);
      });

      it("a search waits for the landing to hold, then searches from the target", async () => {
        const from = await jumpUnderWay();

        await pressKey("ctx-lap", "next-lap");

        expect(callsFrom(from)).toEqual([]);

        await vi.advanceTimersByTimeAsync(5_000);

        expect(callsFrom(from)[0]).toBe("nextLap");
        expect(sim.thrown).toBe(0);
        expect(sim.frame()).toBe(target + LAP_FRAMES);
      });
    });

    describe("Jump to Fastest Lap's record jump and its camera switch", () => {
      it("with a Play held behind it, the camera still switches after the landing", async () => {
        const busyAtSwitch: boolean[] = [];

        camera.switchNum.mockImplementation(() => {
          busyAtSwitch.push(sim.busy());

          return true;
        });
        void jumpToRecordedLapStart("ctx-fastest", {
          carIdx: 4,
          carNum: 4,
          lap: 3,
          frame: LAP_START,
          timeMs: null,
        });
        await vi.advanceTimersByTimeAsync(100);
        await pressKey("ctx-play", "play-pause");

        expect(action["logger"].info).toHaveBeenCalledWith("Jump to fastest lap: jump cancelled by play-pause");
        expect(camera.switchNum).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(5_000);

        expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(4, 0, 0);
        expect(busyAtSwitch).toEqual([false]);
        expect(sim.calls.filter((call) => call === "play")).toHaveLength(1);
        expect(sim.thrown).toBe(0);
        expect(sim.frame()).toBeGreaterThanOrEqual(LAP_START - 60);
      });

      it("with a car key pressed during it, the jump keeps its claim and the key's switch follows its own: the driver's camera choice is the newer one", async () => {
        const busyAtSwitch: boolean[] = [];

        camera.switchNum.mockImplementation(() => {
          busyAtSwitch.push(sim.busy());

          return true;
        });
        void jumpToRecordedLapStart("ctx-fastest", {
          carIdx: 4,
          carNum: 4,
          lap: 3,
          frame: LAP_START,
          timeMs: null,
        });
        await vi.advanceTimersByTimeAsync(100);
        await pressKey("ctx-car", "jump-to-my-car");

        // A camera key cancels only a lap walk (#1467): the record jump is not one.
        expect(action["logger"].info).not.toHaveBeenCalledWith(expect.stringContaining("jump cancelled by"));
        expect(camera.switchNum).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(5_000);

        expect(camera.switchNum.mock.calls).toEqual([
          [4, 0, 0],
          [MY_CAR, 0, 0],
        ]);
        expect(busyAtSwitch).toEqual([false, false]);
        expect(sim.frame()).toBe(LAP_START - 60);
        expect(sim.thrown).toBe(0);
      });
    });

    describe("a camera key (#1467): it waits behind the jump, and interrupts only a lap walk", () => {
      /** A dial jump to {@link TARGET}, under way: the seek showing. */
      async function dialJumpUnderWay(): Promise<void> {
        pressReplayCommand({ kind: "jump", frame: TARGET }, { by: "dial-frame-jog", origin: "ctx-dial" });
        await vi.advanceTimersByTimeAsync(100);

        expect(sim.busy()).toBe(true);
      }

      /** Cars by number for the car-number keys: #4 (carIdx 0), #7 (carIdx 1), #42 (carIdx 2). */
      function carsByNumber(): void {
        vi.mocked(getAllCarNumbers).mockReturnValue([
          { carIdx: 0, carNumber: "4", carNumberRaw: 4, userName: "a" },
          { carIdx: 1, carNumber: "7", carNumberRaw: 7, userName: "b" },
          { carIdx: 2, carNumber: "42", carNumberRaw: 42, userName: "c" },
        ]);
        onTestFinished(() => {
          vi.mocked(getAllCarNumbers).mockReset();
        });
      }

      it.each<[string, () => void]>([
        ["jump-to-my-car", () => expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(MY_CAR, 0, 0)],
        ["next-car", () => expect(action["tapBinding"]).toHaveBeenCalledExactlyOnceWith("replayControlNextCar")],
        ["prev-car", () => expect(action["tapBinding"]).toHaveBeenCalledExactlyOnceWith("replayControlPrevCar")],
        // The camera is on car 2 (#42) when the switch goes out, not on car 1 (#7) as at the press: #42 to #4.
        ["next-car-number", () => expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(4, 0, 0)],
      ])("a camera key pressed during a jump is parked and sent after the jump lands: %s", async (mode, sent) => {
        carsByNumber();
        let camCarIdx = 1;

        action["sdkController"].getCurrentTelemetry = vi.fn(
          () => ({ ...sim.telemetry(), CamCarIdx: camCarIdx }) as TelemetryData,
        );
        await dialJumpUnderWay();

        await pressKey("ctx-cam", mode);
        await vi.advanceTimersByTimeAsync(200);

        expect(camera.switchNum).not.toHaveBeenCalled();
        expect(action["tapBinding"]).not.toHaveBeenCalled();

        camCarIdx = 2;
        await vi.advanceTimersByTimeAsync(5_000);

        expect(sim.busy()).toBe(false);
        expect(sim.frame()).toBe(TARGET);
        sent();
        expect(sim.thrown).toBe(0);
      });

      it("a camera key's parked switch is dropped when the jump's wait gives up", async () => {
        // A jump that seeks for longer than any jump is waited for.
        sim = fakeReplay({ frame: 100_000, minSeekMs: 200_000 });
        configureEngine({
          ...engineOverAction(action),
          replay: () => sim.replay,
          readTelemetry: () => sim.telemetry(),
          inReplay: () => true,
        });

        const { getCommands } = await import("@iracedeck/deck-iracing");

        vi.mocked(getCommands).mockReturnValue({ replay: sim.replay, camera } as never);
        await dialJumpUnderWay();

        await pressKey("ctx-cam", "jump-to-my-car");
        await vi.advanceTimersByTimeAsync(125_000);
        // The jump lands at last; the switch was dropped at the wait's ceiling.
        await vi.advanceTimersByTimeAsync(80_000);

        expect(sim.frame()).toBe(TARGET);
        expect(camera.switchNum).not.toHaveBeenCalled();
      });

      it("a parked key switch is dropped when its key leaves the screen", async () => {
        await dialJumpUnderWay();

        await pressKey("ctx-cam", "jump-to-my-car");
        await action.onWillDisappear(fakeEvent("ctx-cam", { mode: "jump-to-my-car" }) as any);
        await vi.advanceTimersByTimeAsync(5_000);

        expect(sim.frame()).toBe(TARGET);
        expect(camera.switchNum).not.toHaveBeenCalled();
        expect(action["logger"].debug).toHaveBeenCalledWith(
          "Camera: tap dropped (my car), the key left the screen or the sim went away while it waited",
        );
      });

      it("a Switch by Position above P32767 is refused at the press, leaving the parked switch to go out (#1840)", async () => {
        await dialJumpUnderWay();

        await pressKey("ctx-cam", "jump-to-my-car");
        await action.onWillAppear(fakeEvent("ctx-pos", { mode: "switch-by-position", position: 32_768 }) as any);
        await action.onKeyDown(fakeEvent("ctx-pos", { mode: "switch-by-position", position: 32_768 }) as any);
        await vi.advanceTimersByTimeAsync(5_000);

        expect(sim.frame()).toBe(TARGET);
        expect(camera.switchNum).toHaveBeenCalledExactlyOnceWith(MY_CAR, 0, 0);
        expect(action["logger"].warn).toHaveBeenCalledWith(
          "Switch by position refused: P32768 is above P32767, the highest iRacing's camera broadcast carries",
        );
      });

      it("a parked key switch goes out when the replay is left before the landing, as a live press would (#1840)", async () => {
        await dialJumpUnderWay();

        await pressKey("ctx-cam", "next-car");
        // The controller's debounced replay state reads the replay left; the sim is still there.
        const replayState = action["sdkController"].getReplayState();

        vi.spyOn(action["sdkController"], "getReplayState").mockReturnValue({ ...replayState, inReplay: false });
        await vi.advanceTimersByTimeAsync(5_000);

        expect(action["tapBinding"]).toHaveBeenCalledExactlyOnceWith("replayControlNextCar");
      });

      it("a parked key switch is dropped when the sim goes away before the landing (#1840)", async () => {
        await dialJumpUnderWay();

        await pressKey("ctx-cam", "jump-to-my-car");
        // A disconnect: no telemetry, and the replay state reads left.
        const replayState = action["sdkController"].getReplayState();

        vi.spyOn(action["sdkController"], "getReplayState").mockReturnValue({ ...replayState, inReplay: false });
        action["sdkController"].getCurrentTelemetry = vi.fn(() => null);
        await vi.advanceTimersByTimeAsync(5_000);

        expect(camera.switchNum).not.toHaveBeenCalled();
        expect(action["logger"].debug).toHaveBeenCalledWith(
          "Camera: tap dropped (my car), the key left the screen or the sim went away while it waited",
        );
      });

      it("a camera key does not cancel a marker jump's claim", async () => {
        const claim = claimReplayCursor("replay-markers next");

        await pressKey("ctx-cam", "next-car");

        expect(claim.cancelledBy).toBeNull();
        expect(action["tapBinding"]).toHaveBeenCalledExactlyOnceWith("replayControlNextCar");
        claim.release();
      });

      it.each([
        ["jump-to-my-car", "my car"],
        ["next-car", "next car"],
        ["prev-car", "previous car"],
        ["next-car-number", "next car number"],
        ["prev-car-number", "previous car number"],
      ])(
        "a camera key interrupts a running lap walk without taking its cursor (#1428 / #1435): %s",
        async (mode, name) => {
          // The car-number keys need a field to step through, or the press asks nothing.
          carsByNumber();
          const walk = claimReplayCursor(FASTEST_LAP_WALK_OWNER);

          await pressKey("ctx-cam", mode);

          expect(walk.interruptedBy).toBe(name);
          expect(walk.cancelledBy).toBeNull();
        },
      );
    });
  });

  describe("Next / Previous Lap and Session step through the record (#1426)", () => {
    /** The car the camera is on at the press, and the number the session info gives it. */
    const CAM_CAR = 4;
    const SUB_SESSION = 4_242;
    /** Where the replay stands at the press. */
    const START = 100_000;
    /** The camera car's recorded lap starts: each lands 60 frames before its line. */
    const LAP_STARTS = [50_000, 103_000, 106_000, 109_000];
    /** Laps 1, 2, 3 … of the race session at `frames`, back to back in the record. */
    const lapEntries = (frames: number[]) =>
      frames.map((frame, i) => ({ frame, lap: i + 1, sessionNum: 2, sessionUniqueId: 3 }));
    /** The recorded session starts: each lands 120 frames after it. */
    const SESSION_STARTS = [0, 60_000, 150_000];
    const PAUSED = { speed: 0, slowMotion: false };
    const NORMAL = { speed: 1, slowMotion: false };

    let action: ReplayControl;
    let sim: FakeReplay;
    let camCarIdx: number;
    const camera = {
      switchNum: vi.fn<(carNum: number, group: number, cam: number) => boolean>(() => true),
      noteCarKeyTapped: cameraFocus.noteCarKeyTapped,
    };
    const store = {
      laps: { listLapStarts: vi.fn((): LapStartListing => ({ hit: true, starts: lapEntries(LAP_STARTS) })) },
      sessions: {
        list: vi.fn((): SessionStartListing => ({
          hit: true,
          starts: SESSION_STARTS.map((frame, i) => ({ sessionNum: i, sessionUniqueId: i + 1, frame })),
        })),
      },
      incidents: { list: vi.fn((): IncidentListing => ({ hit: true, incidents: [] })) },
    };

    function keyEvent(actionId: string, settings: Record<string, unknown>) {
      return {
        action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    async function pressKey(contextId: string, mode: string): Promise<void> {
      await action.onWillAppear(keyEvent(contextId, { mode }) as any);
      await action.onKeyDown(keyEvent(contextId, { mode }) as any);
      await action.onKeyUp(keyEvent(contextId, { mode }) as any);
    }

    /** The sim's telemetry with the camera car, which the fake does not carry. */
    const telemetry = (): TelemetryData => ({ ...sim.telemetry(), CamCarIdx: camCarIdx });

    /** Every frame a position jump was sent to, in order. */
    const seeks = (): number[] =>
      sim.calls.filter((call) => call.startsWith("setPlayPosition")).map((call) => Number(call.split(" ")[2]));

    /** The commands sent, a seek as "seek <frame>" and a speed as "speed <value>". */
    const commands = (): string[] =>
      sim.calls.map((call) => {
        const [name, a, b] = call.split(" ");

        if (name === "setPlayPosition") return `seek ${b}`;

        if (name === "setPlaySpeed") return `speed ${a}`;

        return name;
      });

    /** A fresh fake replay, and the engine over it and over this case's action (#1467: its jumps log where the action did). */
    function setUp(options: Parameters<typeof fakeReplay>[0] = {}): void {
      sim = fakeReplay({ frame: START, ...options });
      configureEngine({
        ...engineOverAction(action),
        replay: () => sim.replay,
        readTelemetry: () => action["sdkController"].getCurrentTelemetry(),
        inReplay: () => true,
      });
    }

    beforeEach(async () => {
      vi.useFakeTimers();
      camCarIdx = CAM_CAR;

      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockImplementation(() => ({ replay: sim.replay, camera }) as any);
      vi.mocked(getCarNumberRawFromSessionInfo).mockImplementation((_si: unknown, idx: number) => idx + 100);
      vi.mocked(getGlobalSettings).mockReturnValue({
        fastestLapSearchDelayMs: 400,
        replayJumpPlayback: "remember",
      } as ReturnType<typeof getGlobalSettings>);
      vi.mocked(isReplaySessionStoreInitialized).mockReturnValue(true);
      vi.mocked(getReplaySessionStore).mockReturnValue(store as any);
      store.laps.listLapStarts.mockReset().mockImplementation(() => ({ hit: true, starts: lapEntries(LAP_STARTS) }));
      store.sessions.list.mockReset().mockImplementation(() => ({
        hit: true,
        starts: SESSION_STARTS.map((frame, i) => ({ sessionNum: i, sessionUniqueId: i + 1, frame })),
      }));
      store.incidents.list.mockReset().mockImplementation(() => ({ hit: true, incidents: [] }));
      camera.switchNum.mockClear();
      _resetReplayCursor();
      action = new ReplayControl();
      action["sdkController"].getCurrentTelemetry = vi.fn(() => telemetry());
      action["sdkController"].getSessionInfo = vi.fn(
        () => ({ WeekendInfo: { SubSessionID: SUB_SESSION }, DriverInfo: { DriverCarIdx: 9 } }) as any,
      );
      setUp();
    });

    afterEach(() => {
      vi.mocked(getGlobalSettings).mockReturnValue({ fastestLapSearchDelayMs: 400 } as ReturnType<
        typeof getGlobalSettings
      >);
      vi.mocked(isReplaySessionStoreInitialized).mockReturnValue(false);
      vi.useRealTimers();
    });

    /** Uses `playback` for the Replay jump playback setting. */
    function setPlayback(playback: string): void {
      vi.mocked(getGlobalSettings).mockReturnValue({
        fastestLapSearchDelayMs: 400,
        replayJumpPlayback: playback,
      } as ReturnType<typeof getGlobalSettings>);
    }

    describe("a hit is one waited jump to the landing frame, with no camera switch", () => {
      it.each<[string, number, string]>([
        ["next-lap", 103_000 - 60, "a lap start minus 60"],
        ["prev-lap", 50_000 - 60, "a lap start minus 60"],
        ["next-session", 150_000 + 120, "a session start plus 120"],
        ["prev-session", 60_000 + 120, "a session start plus 120"],
      ])("%s lands on %i, %s", async (mode, landing) => {
        await pressKey("ctx-key", mode);
        await vi.advanceTimersByTimeAsync(5_000);

        expect(seeks()).toEqual([landing]);
        expect(commands()).toEqual([`seek ${landing}`]);
        expect(sim.frame()).toBe(landing);
        expect(sim.thrown).toBe(0);
        expect(camera.switchNum).not.toHaveBeenCalled();
        expect(pendingReplayTarget()).toBeNull();
      });

      it("a lap step lists the camera car's starts, verified by its number, in this session's record", async () => {
        await pressKey("ctx-key", "next-lap");

        expect(store.laps.listLapStarts).toHaveBeenCalledExactlyOnceWith({
          carIdx: CAM_CAR,
          carNumberRaw: CAM_CAR + 100,
          subSessionId: SUB_SESSION,
        });
        expect(action["logger"].debug).toHaveBeenCalledWith(
          `Next lap: record HIT (4 lap starts of carIdx ${CAM_CAR}); from cursor frame ${START} to ${103_000 - 60}`,
        );
      });

      it("a session step lists the record's session starts", async () => {
        await pressKey("ctx-key", "prev-session");

        expect(store.sessions.list).toHaveBeenCalledExactlyOnceWith({ subSessionId: SUB_SESSION });
        expect(store.laps.listLapStarts).not.toHaveBeenCalled();
      });

      it.each<[string, string, number[] | null]>([
        ["lists sessions 0-2", "seek 150120", [0, 1, 2]],
        ["lists no sessions", "nextSession", null],
      ])(
        "a session step reads the event's last session from the session info: when it %s, R2 -> P0' sends %s",
        async (_label, expected, listed) => {
          // The race (session 2), then the restarted event's practice under a new unique id.
          store.sessions.list.mockImplementation(() => ({
            hit: true,
            starts: [
              { sessionNum: 2, sessionUniqueId: 1, frame: 60_000 },
              { sessionNum: 0, sessionUniqueId: 2, frame: 150_000 },
            ],
          }));
          action["sdkController"].getSessionInfo = vi.fn(
            () =>
              ({
                WeekendInfo: { SubSessionID: SUB_SESSION },
                ...(listed === null ? {} : { SessionInfo: { Sessions: listed.map((n) => ({ SessionNum: n })) } }),
              }) as any,
          );

          await pressKey("ctx-key", "next-session");
          await vi.advanceTimersByTimeAsync(5_000);

          expect(commands()).toEqual([expected]);
        },
      );
    });

    it("a second press during a jump steps from the standing target", async () => {
      setUp({ minSeekMs: 400 });

      await pressKey("ctx-key", "next-lap");
      await vi.advanceTimersByTimeAsync(100);

      expect(sim.busy()).toBe(true);
      expect(pendingReplayTarget()).toMatchObject({ frame: 102_940 });

      await pressKey("ctx-key", "next-lap");
      await vi.advanceTimersByTimeAsync(5_000);

      expect(seeks()).toEqual([102_940, 105_940]);
      expect(sim.frame()).toBe(105_940);
      expect(sim.thrown).toBe(0);
    });

    it("a jump that stops short drops its target, so the next press steps from the cursor", async () => {
      // The jump rests short of its frame, as one iRacing could not reach.
      setUp({ unlandable: new Set([102_940]), unlandableRest: 101_000 });

      await pressKey("ctx-key", "next-lap");
      await vi.advanceTimersByTimeAsync(10_000);

      expect(sim.frame()).toBe(101_000);
      expect(pendingReplayTarget()).toBeNull();
      expect(action["logger"].warn).toHaveBeenCalledWith("Next lap: jump did not land; nothing more sent");

      await pressKey("ctx-key", "next-lap");

      // From 101000, not from the dropped 102940: the same lap start again.
      expect(seeks()).toEqual([102_940, 102_940]);
    });

    describe("a miss sends the sim's search once, through the gate, and nothing else", () => {
      type MissCase = [string, string, string, () => void];

      const LAP_MISSES: MissCase[] = [
        ["next-lap", "nextLap", "no store", () => vi.mocked(isReplaySessionStoreInitialized).mockReturnValue(false)],
        ...(["no file", "no car", "car mismatch", "newer format"] as const).map((reason): MissCase => [
          "prev-lap",
          "prevLap",
          reason,
          () => store.laps.listLapStarts.mockImplementation(() => ({ hit: false, reason })),
        ]),
        ["next-lap", "nextLap", "no car on camera (CamCarIdx 255)", () => (camCarIdx = 255)],
        ["prev-lap", "prevLap", "no car on camera (CamCarIdx -1)", () => (camCarIdx = -1)],
        [
          "next-lap",
          "nextLap",
          "no car number for carIdx 4",
          () => vi.mocked(getCarNumberRawFromSessionInfo).mockImplementation(() => null),
        ],
        [
          "next-lap",
          "nextLap",
          "nothing that way",
          // The cursor is at the last recorded lap's landing.
          () =>
            store.laps.listLapStarts.mockImplementation(() => ({
              hit: true,
              starts: lapEntries([50_000, 100_030]),
            })),
        ],
        [
          "prev-lap",
          "prevLap",
          "nothing that way",
          // The cursor is just past the first recorded lap's start.
          () =>
            store.laps.listLapStarts.mockImplementation(() => ({
              hit: true,
              starts: lapEntries([99_950, 103_000]),
            })),
        ],
        [
          "next-lap",
          "nextLap",
          "outside the record",
          // Past the last recorded lap start: the laps after it may not be recorded.
          () =>
            store.laps.listLapStarts.mockImplementation(() => ({
              hit: true,
              starts: lapEntries([50_000, 99_000]),
            })),
        ],
        [
          "prev-lap",
          "prevLap",
          "outside the record",
          () => store.laps.listLapStarts.mockImplementation(() => ({ hit: true, starts: [] })),
        ],
        [
          "next-lap",
          "nextLap",
          "gap in the record",
          // Laps 1-2 then 9-10: the driver was in the garage between.
          () =>
            store.laps.listLapStarts.mockImplementation(() => ({
              hit: true,
              starts: [
                { frame: 90_000, lap: 1, sessionNum: 2, sessionUniqueId: 3 },
                { frame: 100_030, lap: 2, sessionNum: 2, sessionUniqueId: 3 },
                { frame: 140_000, lap: 9, sessionNum: 2, sessionUniqueId: 3 },
                { frame: 146_000, lap: 10, sessionNum: 2, sessionUniqueId: 3 },
              ],
            })),
        ],
      ];
      const SESSION_MISSES: MissCase[] = [
        [
          "prev-session",
          "prevSession",
          "no store",
          () => vi.mocked(isReplaySessionStoreInitialized).mockReturnValue(false),
        ],
        ...(["no file", "newer format"] as const).map((reason): MissCase => [
          "next-session",
          "nextSession",
          reason,
          () => store.sessions.list.mockImplementation(() => ({ hit: false, reason })),
        ]),
        [
          "next-session",
          "nextSession",
          "nothing that way",
          () =>
            store.sessions.list.mockImplementation(() => ({
              hit: true,
              starts: [{ sessionNum: 0, sessionUniqueId: 1, frame: 0 }],
            })),
        ],
        [
          "next-session",
          "nextSession",
          "outside the record",
          // Sessions 0 and 2: the plugin never saw session 1, which the cursor may be in.
          () =>
            store.sessions.list.mockImplementation(() => ({
              hit: true,
              starts: [
                { sessionNum: 0, sessionUniqueId: 1, frame: 0 },
                { sessionNum: 2, sessionUniqueId: 1, frame: 150_000 },
              ],
            })),
        ],
      ];

      it.each([...LAP_MISSES, ...SESSION_MISSES])("%s on %s: %s", async (mode, search, reason, arrange) => {
        arrange();

        await pressKey("ctx-key", mode);

        expect(sim.calls).toEqual([search]);
        expect(action["logger"].debug).toHaveBeenCalledWith(
          expect.stringMatching(
            new RegExp(`^(Next|Previous) (lap|session): record MISS \\(${reason.replace(/[()]/g, "\\$&")}\\)$`),
          ),
        );

        await vi.advanceTimersByTimeAsync(5_000);

        expect(sim.calls).toEqual([search]);
        expect(camera.switchNum).not.toHaveBeenCalled();
      });
    });

    it("a miss pressed during a record jump sends nothing into it: the gate holds it until the landing", async () => {
      setUp({ minSeekMs: 400 });
      store.sessions.list.mockImplementation(() => ({ hit: false, reason: "no file" }));

      await pressKey("ctx-lap", "next-lap");
      await vi.advanceTimersByTimeAsync(100);

      const from = sim.calls.length;

      await pressKey("ctx-session", "next-session");

      expect(sim.calls.slice(from)).toEqual([]);

      await vi.advanceTimersByTimeAsync(5_000);

      expect(sim.calls.slice(from)).toEqual(["nextSession"]);
      expect(sim.thrown).toBe(0);
    });

    describe("a press made while a search of the plugin's is on its way waits for its landing (#1660)", () => {
      /** Where the Next Session search lands: 5 000 frames on, in 1.5 s, past the exit grace. */
      const LANDING = START + 5_000;

      /** A Next Session key whose record misses, so its press sends iRacing's search; it is on its way past the grace. */
      async function searchOnItsWay(): Promise<void> {
        setUp({ minSeekMs: 1_500, searches: { nextSession: (from) => from + 5_000 } });
        store.sessions.list.mockImplementation(() => ({ hit: false, reason: "no file" }));

        await pressKey("ctx-session", "next-session");
        await vi.advanceTimersByTimeAsync(REPLAY_EXIT_GRACE_MS + 100);

        expect(sim.calls).toEqual(["nextSession"]);
        expect(sim.busy()).toBe(true);
      }

      it("a Next Lap steps from the landing, not from the frame the replay left, and lets the search land", async () => {
        await searchOnItsWay();

        await pressKey("ctx-lap", "next-lap");

        // Nothing goes out into the search: the press waits.
        expect(sim.calls).toEqual(["nextSession"]);

        await vi.advanceTimersByTimeAsync(5_000);

        // From 105 000 the next lap start is 106 000; from 100 000 it would have been 103 000.
        expect(seeks()).toEqual([106_000 - 60]);
        expect(sim.frame()).toBe(106_000 - 60);
        expect(sim.thrown).toBe(0);
        expect(action["logger"].debug).toHaveBeenCalledWith(
          `Next lap: record HIT (4 lap starts of carIdx ${CAM_CAR}); from cursor frame ${LANDING} to ${106_000 - 60}`,
        );
      });

      it("two quick presses during one search step twice from its landing, the second from the first's target", async () => {
        await searchOnItsWay();

        await pressKey("ctx-lap", "next-lap");
        await pressKey("ctx-lap", "next-lap");
        await vi.advanceTimersByTimeAsync(10_000);

        expect(seeks()).toEqual([106_000 - 60, 109_000 - 60]);
        expect(sim.frame()).toBe(109_000 - 60);
        expect(sim.thrown).toBe(0);
      });

      it("the waiting press shows as waiting on its key, and hands over to its jump", async () => {
        await searchOnItsWay();

        await pressKey("ctx-lap", "next-lap");

        expect(getReplayGateView("ctx-lap")).toMatchObject({ waiting: { since: expect.any(Number) }, underWay: null });

        await vi.advanceTimersByTimeAsync(1_000);

        // Landed: the wait is over, and the key's jump is under way in its place.
        expect(getReplayGateView("ctx-lap").waiting).toBeNull();
        expect(getReplayGateView("ctx-lap").underWay).not.toBeNull();
      });

      it("a step that throws once its start settles is logged, not left unhandled", async () => {
        await searchOnItsWay();
        store.laps.listLapStarts.mockImplementation(() => {
          throw new Error("store gone");
        });

        await pressKey("ctx-lap", "next-lap");
        await vi.advanceTimersByTimeAsync(5_000);

        expect(action["logger"].warn).toHaveBeenCalledWith('Sending "replay.nextLap" failed: Error: store gone');
        expect(seeks()).toEqual([]);
      });
    });

    it.each(["next-lap", "prev-lap", "next-session", "prev-session"])(
      "%s outside a replay sends nothing",
      async (mode) => {
        sim.leave();

        await pressKey("ctx-key", mode);
        await vi.advanceTimersByTimeAsync(5_000);

        expect(sim.calls).toEqual([]);
        expect(store.laps.listLapStarts).not.toHaveBeenCalled();
        expect(store.sessions.list).not.toHaveBeenCalled();
        expect(action["logger"].debug).toHaveBeenCalledWith(expect.stringMatching(/: not in a replay; nothing sent$/));
      },
    );

    it.each<[string, string]>([
      ["next-lap", "nextLap"],
      ["prev-lap", "prevLap"],
      ["next-session", "nextSession"],
      ["prev-session", "prevSession"],
    ])("%s with no cursor to step from sends the key's search once the seek it reads is over", async (mode, search) => {
      // A saved replay whose tick still reads mid-seek once the exit grace is over, with no target standing: the
      // state has no cursor, and the press's own tick is not the replay's either (#1660: a replay tick would be).
      action["sdkController"].getReplayState = vi.fn(() => ({
        inReplay: true,
        frame: 0,
        cursorFrame: null,
        tickReplayPlaying: false,
        replaySeenAt: null,
      })) as any;
      const settled = action["sdkController"].getCurrentTelemetry;

      action["sdkController"].getCurrentTelemetry = vi.fn((): TelemetryData => ({
        ...telemetry(),
        IsReplayPlaying: false,
        ReplayFrameNum: 0,
        SessionNum: -1,
      }));

      await pressKey("ctx-key", mode);

      // The gate holds it while a seek shows.
      expect(sim.calls).toEqual([]);
      expect(store.laps.listLapStarts).not.toHaveBeenCalled();
      expect(store.sessions.list).not.toHaveBeenCalled();
      expect(action["logger"].debug).toHaveBeenCalledWith(
        expect.stringMatching(/^(Next|Previous) (lap|session): record MISS \(no cursor\)$/),
      );

      action["sdkController"].getCurrentTelemetry = settled;
      await vi.advanceTimersByTimeAsync(5_000);

      expect(sim.calls).toEqual([search]);
    });

    describe("the playback step after a hit follows the Replay jump playback setting", () => {
      it.each<[string, { speed: number; slowMotion: boolean }, string[], { speed: number; slowMotion: boolean }]>([
        ["remember", PAUSED, ["seek 102940"], PAUSED],
        ["play", PAUSED, ["seek 102940", "speed 1"], NORMAL],
        ["stopped", PAUSED, ["seek 102940"], PAUSED],
        ["remember", NORMAL, ["speed 0", "seek 102940", "speed 1"], NORMAL],
        ["play", NORMAL, ["speed 0", "seek 102940", "speed 1"], NORMAL],
        ["stopped", NORMAL, ["speed 0", "seek 102940"], PAUSED],
      ])("%s, from a replay at %o", async (playback, before, sent, after) => {
        setUp({ speed: before });
        setPlayback(playback);

        await pressKey("ctx-key", "next-lap");
        await vi.advanceTimersByTimeAsync(5_000);

        expect(commands()).toEqual(sent);
        expect(sim.speed()).toEqual(after);
        expect(currentReplaySpeed().speed).toBe(after.speed);
        expect(sim.thrown).toBe(0);
      });
    });

    describe("each press carries its key's origin token", () => {
      let notices: ReplayGateNotice[];

      beforeEach(() => {
        notices = [];
        onTestFinished(subscribeReplayGate((notice) => notices.push(notice)));
      });

      it("the jump on a hit", async () => {
        setUp({ minSeekMs: 400 });

        await pressKey("ctx-lap", "next-lap");

        expect(getReplayGateView("ctx-lap").underWay).not.toBeNull();

        await vi.advanceTimersByTimeAsync(5_000);

        expect(notices.length).toBeGreaterThan(0);
        expect(new Set(notices.map((notice) => notice.origin))).toEqual(new Set(["ctx-lap"]));
        expect(getReplayGateView("ctx-lap").underWay).toBeNull();
      });

      it("the search on a miss", async () => {
        setUp({ searches: { nextSession: (from) => from + 2_000 } });
        store.sessions.list.mockImplementation(() => ({ hit: false, reason: "no file" }));

        await pressKey("ctx-session", "next-session");

        expect(getReplayGateView("ctx-session").underWay).not.toBeNull();
        expect(new Set(notices.map((notice) => notice.origin))).toEqual(new Set(["ctx-session"]));
      });
    });

    describe("the incident comparison", () => {
      const INCIDENTS = [
        {
          frame: 90_000,
          carIdx: 2,
          carNumberRaw: 102,
          sessionNum: 0,
          sessionUniqueId: 1,
          delta: 1,
          source: "telemetry",
          sessionTimeMs: 1_500_000,
        },
        {
          frame: 104_500,
          carIdx: 7,
          carNumberRaw: 107,
          sessionNum: 0,
          sessionUniqueId: 1,
          delta: 4,
          source: "sessionInfo",
          sessionTimeMs: 1_741_000,
        },
      ];

      it("logs a landing against the nearest recorded incident, sends nothing and carries no token of its own", async () => {
        const notices: ReplayGateNotice[] = [];

        onTestFinished(subscribeReplayGate((notice) => notices.push(notice)));
        // The search moves the camera to the car involved.
        setUp({
          searches: {
            nextIncident: (from) => {
              camCarIdx = 7;

              return from + 5_000;
            },
          },
        });
        store.incidents.list.mockImplementation(() => ({ hit: true, incidents: INCIDENTS }));

        await pressKey("ctx-inc", "next-incident");
        await vi.advanceTimersByTimeAsync(2_000);

        expect(action["logger"].debug).toHaveBeenCalledWith(
          `Next incident comparison: press frame=${START} camCar=${CAM_CAR}; landed frame=105000 camCar=7; ` +
            "nearest recorded incident frame=104500 carIdx=7 delta=4 source=sessionInfo; " +
            "difference=500 frames (441 after the 59-frame lag)",
        );
        expect(store.incidents.list).toHaveBeenCalledWith({ subSessionId: SUB_SESSION });
        // The key's search, and nothing from the observer.
        expect(sim.calls).toEqual(["nextIncident"]);
        expect(new Set(notices.map((notice) => notice.origin))).toEqual(new Set(["ctx-inc"]));
      });

      it("says so when nothing is recorded", async () => {
        setUp({ searches: { prevIncident: (from) => from - 3_000 } });
        store.incidents.list.mockImplementation(() => ({ hit: false, reason: "no file" }));

        await pressKey("ctx-inc", "prev-incident");
        await vi.advanceTimersByTimeAsync(2_000);

        expect(action["logger"].debug).toHaveBeenCalledWith(
          `Previous incident comparison: press frame=${START} camCar=${CAM_CAR}; landed frame=97000 camCar=${CAM_CAR}; no recorded incident (no file)`,
        );
      });

      it("logs a search that did not land, with nothing compared", async () => {
        // A search with nothing to find, on a paused replay: only the time it could run tells.
        await pressKey("ctx-inc", "next-incident");
        await vi.advanceTimersByTimeAsync(60_000);

        expect(action["logger"].debug).toHaveBeenCalledWith(
          `Next incident comparison: search not-landed; press frame=${START} camCar=${CAM_CAR}; nothing compared`,
        );
        expect(store.incidents.list).not.toHaveBeenCalled();
        expect(sim.calls).toEqual(["nextIncident"]);
      });

      it("a press the gate held compares nothing", async () => {
        setUp({ minSeekMs: 400 });

        await pressKey("ctx-lap", "next-lap");
        await vi.advanceTimersByTimeAsync(100);
        await pressKey("ctx-inc", "next-incident");

        expect(action["logger"].debug).toHaveBeenCalledWith(
          expect.stringMatching(/^Next incident comparison: search held; press frame=\d+ camCar=4; nothing compared$/),
        );

        await vi.advanceTimersByTimeAsync(5_000);

        expect(store.incidents.list).not.toHaveBeenCalled();
      });
    });
  });

  describe("the replay busy look on a key (#1437)", () => {
    function fakeEvent(actionId: string, settings: Record<string, unknown>, isDial = false) {
      return {
        action: { id: actionId, isDial: () => isDial, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    let action: ReplayControl;

    async function appear(contextId: string, mode: string, isDial = false): Promise<void> {
      await action.onWillAppear(fakeEvent(contextId, { mode }, isDial) as any);
    }

    beforeEach(() => {
      action = new ReplayControl();
    });

    describe("which keys register, and how", () => {
      it("a key coming back shows the standing look at once, and every later one as it changes", async () => {
        busy.looks.set("ctx-1", { kind: "waiting" });

        await appear("ctx-1", "next-lap");

        expect(action["setViewLocal"]).toHaveBeenLastCalledWith("ctx-1", { kind: "waiting" });

        busy.surfaces.get("ctx-1")!.surface.redraw({ kind: "working", tick: 10 });

        expect(action["setViewLocal"]).toHaveBeenLastCalledWith("ctx-1", { kind: "working", step: 2 });

        busy.surfaces.get("ctx-1")!.surface.redraw({ kind: "rest" });

        expect(action["setViewLocal"]).toHaveBeenLastCalledWith("ctx-1", undefined);
      });

      const DRAWS_WORKING = [
        "next-session",
        "prev-session",
        "next-lap",
        "prev-lap",
        "next-incident",
        "prev-incident",
        "jump-to-beginning",
        "jump-to-live",
        "jump-to-fastest-lap",
        "jump-to-race-start",
      ];
      const NO_WORKING = [
        "play-pause",
        "play-backward",
        "stop",
        "fast-forward",
        "rewind",
        "slow-motion",
        "slow-motion-rewind",
        "frame-forward",
        "frame-backward",
        "speed-increase",
        "speed-decrease",
        "set-speed",
      ];
      const NOT_REGISTERED = [
        "jump-to-my-car",
        "next-car",
        "prev-car",
        "next-car-number",
        "prev-car-number",
        "speed-display",
        // Switches the device's profile, sending nothing to iRacing (#1806).
        "focus-select-car",
      ];

      it.each(DRAWS_WORKING)("%s registers its context, drawing working", async (mode) => {
        await appear("ctx-1", mode);

        expect(busy.register).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ token: "ctx-1", drawsWorking: true }),
        );
      });

      it.each(NO_WORKING)("%s registers its context, drawing only waiting and not done", async (mode) => {
        await appear("ctx-1", mode);

        expect(busy.register).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ token: "ctx-1", drawsWorking: false }),
        );
      });

      it.each(NOT_REGISTERED)("%s sends no replay command and does not register", async (mode) => {
        await appear("ctx-1", mode);

        expect(busy.register).not.toHaveBeenCalled();
      });

      it("a dial does not register: its box is another surface", async () => {
        await appear("ctx-dial", "next-lap", true);

        expect(busy.register).not.toHaveBeenCalled();
      });

      it("unregisters on disappear", async () => {
        await appear("ctx-1", "next-lap");
        const { unregister } = busy.surfaces.get("ctx-1")!;

        await action.onWillDisappear(fakeEvent("ctx-1", { mode: "next-lap" }) as any);

        expect(unregister).toHaveBeenCalledTimes(1);
        expect(action["busyRegistrations"].has("ctx-1")).toBe(false);
      });

      it("re-registers on a mode change, the new registration in before the old one is dropped", async () => {
        await appear("ctx-1", "stop");
        const first = busy.surfaces.get("ctx-1")!;

        await action.onDidReceiveSettings(fakeEvent("ctx-1", { mode: "next-incident" }) as any);
        const second = busy.surfaces.get("ctx-1")!;

        expect(busy.register).toHaveBeenCalledTimes(2);
        expect(first.surface.drawsWorking).toBe(false);
        expect(second.surface.drawsWorking).toBe(true);
        expect(first.unregister).toHaveBeenCalledTimes(1);
        expect(busy.register.mock.invocationCallOrder[1]).toBeLessThan(first.unregister.mock.invocationCallOrder[0]);
        expect(second.unregister).not.toHaveBeenCalled();
      });

      it("unregisters on a change to a mode that sends no replay command", async () => {
        await appear("ctx-1", "next-lap");
        const { unregister } = busy.surfaces.get("ctx-1")!;

        await action.onDidReceiveSettings(fakeEvent("ctx-1", { mode: "next-car" }) as any);

        expect(busy.register).toHaveBeenCalledTimes(1);
        expect(unregister).toHaveBeenCalledTimes(1);
        expect(action["busyRegistrations"].has("ctx-1")).toBe(false);
      });

      it("leaves the indicator's logger to the composition root (#1467)", () => {
        // plugin-runtime's registerActions sets it once, before any action is constructed.
        expect(busy.setLogger).not.toHaveBeenCalled();
        expect(action["logger"].createScope).not.toHaveBeenCalledWith("ReplayBusy");
      });
    });

    // A Jump to Fastest Lap press ignored behind one in flight: the engine's
    // press says `ignored` (`fastest-lap-press.test.ts`, #1467), and the key
    // reports it ("an ignored Jump to Fastest Lap press is reported to the
    // busy indicator", above).
  });

  describe("one speed model (#1467)", () => {
    let action: ReplayControl;
    let sim: FakeReplay;

    function keyEvent(actionId: string, settings: Record<string, unknown>) {
      return {
        action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
        payload: { settings },
      };
    }

    async function appear(contextId: string, mode: string): Promise<void> {
      await action.onWillAppear(keyEvent(contextId, { mode }) as never);
    }

    async function pressKey(contextId: string, mode: string): Promise<void> {
      await action.onKeyDown(keyEvent(contextId, { mode, stepRate: 1 }) as never);
      // Released, so Fast Forward's long-press repeat does not outlive the press.
      await action.onKeyUp(keyEvent(contextId, { mode, stepRate: 1 }) as never);
    }

    /** A marker's position jump far across the tape, through the gate as a marker sends it. */
    function markerJump(): void {
      pressReplayCommand({ kind: "jump", frame: 160_000 }, { by: "replay-markers", origin: "marker" });
    }

    function setUp(options: Parameters<typeof fakeReplay>[0] = {}): void {
      sim = fakeReplay({ frame: 2_000, ...options });
      configureEngine({
        replay: () => sim.replay,
        readTelemetry: () => sim.telemetry(),
        inReplay: () => true,
      });
    }

    beforeEach(async () => {
      vi.useFakeTimers();
      setUp();

      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockImplementation(
        () =>
          ({
            replay: sim.replay,
            camera: { switchNum: vi.fn(), noteCarKeyTapped: cameraFocus.noteCarKeyTapped },
          }) as any,
      );
      action = new ReplayControl();
      // A fresh read is the sim's; no test here delivers a telemetry tick.
      action["sdkController"].getCurrentTelemetry = vi.fn(() => sim.telemetry());
    });

    afterEach(async () => {
      const { getCommands } = await import("@iracedeck/deck-iracing");

      vi.mocked(getCommands).mockReset();
      vi.useRealTimers();
    });

    it("a key speed press the gate holds shows only as the waiting speed, and one it drops never shows", async () => {
      setUp({ unlandable: new Set([160_000]), unlandableRest: 160_004 });
      await appear("ctx-pp", "play-pause");
      await appear("ctx-ff", "fast-forward");
      markerJump();

      await pressKey("ctx-ff", "fast-forward");

      // Held behind the jump: the keys show the waiting 2x.
      expect(sim.calls).toEqual(["setPlayPosition 0 160000"]);
      expect(currentReplaySpeed()).toEqual({ speed: 2, slowMotion: false });

      // The jump ends off its target: the gate drops the press, and nothing is sent.
      await vi.advanceTimersByTimeAsync(replayTargetGiveUpMs(158_000) + 500);

      expect(sim.calls).toEqual(["setPlayPosition 0 160000"]);
      expect(sentSpeeds).toEqual([]);
      expect(currentReplaySpeed()).toEqual({ speed: 0, slowMotion: false });
    });

    it("a key's speed press sent at once updates the shown speed but not the dial's resume speed", async () => {
      // Telemetry shows a new speed only 300 ms after it is sent: the 2x read is the send's.
      setUp({ speed: { speed: 1, slowMotion: false }, speedLagMs: 300 });
      await appear("ctx-ff", "fast-forward");

      await pressKey("ctx-ff", "fast-forward");

      expect(sim.calls).toEqual(["setPlaySpeed 2 false"]);
      expect(currentReplaySpeed()).toEqual({ speed: 2, slowMotion: false });
      expect(rememberedSpeed()).toEqual({ speed: 1, slowMotion: false });
    });

    it("a key's speed press the gate dispatches later updates the dial's resume speed too", async () => {
      await appear("ctx-ff", "fast-forward");
      markerJump();

      await pressKey("ctx-ff", "fast-forward");
      expect(sim.calls).toEqual(["setPlayPosition 0 160000"]);

      await vi.advanceTimersByTimeAsync(2_000);

      expect(sim.calls).toEqual(["setPlayPosition 0 160000", "setPlaySpeed 2 false"]);
      expect(currentReplaySpeed()).toEqual({ speed: 2, slowMotion: false });
      expect(rememberedSpeed()).toEqual({ speed: 2, slowMotion: false });
    });
  });
});

describe("ReplayControl press shape", () => {
  describePressShapeRouting(() => new ReplayControl(), { dial: { pressAction: "jump-to-live" } });
});
