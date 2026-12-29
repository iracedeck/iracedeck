/**
 * Replay Control's Jump to Race Start mode (issue #1354): what the key and
 * the dial do around a press — the busy indicator, the dial's gesture and its
 * hold preview. The key's unavailable look is `replay-control-key.test.ts`'s.
 * The press itself
 * — its guards, the three ways it finds the frame and the search it borrows —
 * is the replay engine's since #1467, and so are its tests
 * (`race-start-press.test.ts` in `@iracedeck/replay-engine`).
 */
import { createIracingCommander } from "@iracedeck/deck-iracing";
import { COMMAND_PROGRESS } from "@iracedeck/deck-iracing/testing";
import { getCarNumberRawFromSessionInfo, type ReplayPosMode, type TelemetryData } from "@iracedeck/iracing-sdk";
import { pressJumpToRaceStart } from "@iracedeck/replay-engine";
import {
  _activeLapPress,
  IN_RACE,
  type RaceWeekendOptions,
  raceWeekendReplay,
  WEEKEND,
  WEEKEND_TYPES,
  withSteppedReplayState,
} from "@iracedeck/replay-engine/testing";
import type { GreenLookup, GreenQuery, LapStartLookup, LapStartQuery, LapStartRecord } from "@iracedeck/replay-store";
import { getGlobalSettings } from "@iracedeck/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { actionUnderTest, pressSettled, sendThrough } from "../../shared/commanding-action.test-support.js";
import { passThroughDialFunnel } from "../../shared/dial-funnel.test-support.js";
import { engineOverDeck, replayControlScopeOn } from "../../shared/replay-engine-deck.test-support.js";
import { ReplayControl } from "./replay-control.js";

vi.mock("@iracedeck/iracing-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/iracing-sdk")>()),
  getCarNumberRawFromSessionInfo: vi.fn(),
  getAllCarNumbers: vi.fn(() => []),
}));

// The dial surface has its own suite (`replay-control-dial-surface.test.ts`), the dial's Jump to Race Start
// gesture included; here the action only needs one to construct.
const dialHost = vi.hoisted(() => ({
  current: null as { jumpToRaceStart(origin: string): void; canJumpToRaceStart(): boolean } | null,
}));

vi.mock("./replay-control-dial-surface.js", () => ({
  ReplayControlDialSurface: class MockReplayControlDialSurface {
    constructor(host: { jumpToRaceStart(origin: string): void; canJumpToRaceStart(): boolean }) {
      dialHost.current = host;
    }

    willAppear = vi.fn(async () => {});
    willDisappear = vi.fn();
    didReceiveSettings = vi.fn(async () => {});
    rotate = vi.fn();
    down = vi.fn();
    up = vi.fn(async () => {});
    touchTap = vi.fn();
    onTick = vi.fn();
  },
}));

// The SDK accessors in their own module, where iRacing's commander reads them.
vi.mock("@iracedeck/deck-iracing/sdk-singleton", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getController: () => actionUnderTest().sdkController,
  getCommands: vi.fn(),
}));

// The replay busy indicator (#1437) has its own suite; here a test sets the
// look a key shows and reads which ignored presses were reported.
const busy = vi.hoisted(() => {
  type Look = import("../../shared/replay-busy-indicator.js").ReplayBusyLook;

  const looks = new Map<string, Look>();

  return {
    looks,
    getLook: vi.fn((token: string): Look => looks.get(token) ?? { kind: "rest" }),
    toldFailed: vi.fn((_token: string) => {}),
  };
});

vi.mock("../../shared/replay-busy-indicator.js", () => ({
  registerReplayBusySurface: vi.fn(() => () => {}),
  getReplayBusyLook: busy.getLook,
  setReplayBusyIndicatorLogger: vi.fn(),
}));

vi.mock("@iracedeck/deck-core", async () => ({
  // Focus Select Car's default profile, in the car picks' fields (#1806): deck-core's own value.
  CAR_SELECTOR_PROFILE: "iRaceDeck Car Selector",
  CommonSettings: (await import("@iracedeck/deck-core/testing")).CommonSettings,
  createRoutedCommander: (await import("@iracedeck/deck-core/testing")).createRoutedCommander,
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
    sdkController = withSteppedReplayState({
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
      getCurrentTelemetry: vi.fn((): TelemetryData | null => null),
      getSessionInfo: vi.fn((): unknown => null),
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
}));

vi.mock("@iracedeck/settings", () => ({
  getGlobalColors: vi.fn(() => ({})),
  getGlobalSettings: vi.fn(() => ({})),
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

// The engine as it is, with its Jump to Race Start press a spy over the real
// one (#1467): a case can see what the key hands the engine, or answer for it.
vi.mock("@iracedeck/replay-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/replay-engine")>();

  return { ...actual, pressJumpToRaceStart: vi.fn(actual.pressJumpToRaceStart) };
});

configureEngine();
sendThrough(createIracingCommander);

type KeyEvent = Parameters<ReplayControl["onKeyDown"]>[0];

const GREEN = { mode: "jump-to-race-start" };

function fakeEvent(actionId: string, settings: Record<string, unknown> = GREEN) {
  return {
    action: { id: actionId, isDial: () => false, setTitle: vi.fn(), setImage: vi.fn() },
    payload: { settings },
  };
}

const mockReplay = {
  play: vi.fn(() => true),
  pause: vi.fn(() => true),
  setPlaySpeed: vi.fn<(speed: number, slowMotion?: boolean) => boolean>(() => true),
  setPlayPosition: vi.fn<(mode: ReplayPosMode, frameNumber: number) => boolean>(() => true),
  nextLap: vi.fn(() => true),
  prevLap: vi.fn(() => true),
  nextSession: vi.fn(() => true),
  prevSession: vi.fn(() => true),
  nextIncident: vi.fn(() => true),
  prevIncident: vi.fn(() => true),
  goToStart: vi.fn(() => true),
  goToEnd: vi.fn(() => true),
};

const mockCamera = { switchNum: vi.fn<(carNum: number, group: number, camera: number) => boolean>(() => true) };

const mockStore = {
  greens: {
    findGreen: vi.fn<(query: GreenQuery & { subSessionId?: number }) => GreenLookup>(() => ({
      hit: false,
      reason: "no green",
    })),
  },
  laps: {
    findLapStart: vi.fn<(query: LapStartQuery & { subSessionId?: number }) => LapStartLookup>(() => ({
      hit: false,
      reason: "no file",
    })),
    recordLapStart: vi.fn<(record: LapStartRecord & { subSessionId?: number }) => boolean>(() => true),
  },
};

/** The race weekend of `options` over this action's controller (`race-weekend-replay.test-support.ts` in the engine). */
function fakeReplay(action: ReplayControl, options: RaceWeekendOptions): ReturnType<typeof raceWeekendReplay> {
  return raceWeekendReplay(action["sdkController"], { replay: mockReplay, camera: mockCamera }, options);
}

function setJumpPlayback(mode: "remember" | "play" | "stopped"): void {
  vi.mocked(getGlobalSettings).mockReturnValue({
    fastestLapSearchDelayMs: 400,
    replayJumpPlayback: mode,
  } as ReturnType<typeof getGlobalSettings>);
}

describe("Replay Control: Jump to Race Start (#1354)", () => {
  let action: ReplayControl;

  async function press(contextId = "ctx-green", settings: Record<string, unknown> = GREEN): Promise<void> {
    await action.onKeyDown(fakeEvent(contextId, settings) as unknown as KeyEvent);
    await pressSettled();
  }

  const greenAt = (frame: number, matchedBy: "pair" | "sessionNum" = "pair", sessionUniqueId = 3): void => {
    mockStore.greens.findGreen.mockImplementation(() => ({
      hit: true,
      frame,
      sessionTimeMs: 56_980,
      matchedBy,
      sessionUniqueId,
    }));
  };

  let stopTelling = (): void => {};

  beforeEach(async () => {
    vi.clearAllMocks();
    busy.looks.clear();
    // Every press polls for a landing; a real-timer poll would outlive its test.
    vi.useFakeTimers();
    // The replay command gate (#1430) and the target it records are module
    // state every press reaches: each test starts with nothing under way.
    resetEngine();
    stopTelling = COMMAND_PROGRESS.onProgress(({ contextId, hasFailed }) => {
      if (hasFailed) busy.toldFailed(contextId);
    });

    const { getReplaySessionStore, isReplaySessionStoreInitialized } = await import("@iracedeck/replay-store");
    const { getCommands } = await import("@iracedeck/deck-iracing");

    vi.mocked(getCarNumberRawFromSessionInfo).mockImplementation((_sessionInfo: unknown, idx: number) => idx);
    vi.mocked(getCommands).mockReturnValue({ replay: mockReplay, camera: mockCamera } as unknown as ReturnType<
      typeof getCommands
    >);
    vi.mocked(isReplaySessionStoreInitialized).mockReturnValue(true);
    vi.mocked(getReplaySessionStore).mockReturnValue(mockStore as unknown as ReturnType<typeof getReplaySessionStore>);

    for (const command of Object.values(mockReplay)) {
      command.mockReset();
      command.mockImplementation(() => true);
    }

    mockCamera.switchNum.mockReset();
    mockCamera.switchNum.mockImplementation(() => true);
    mockStore.greens.findGreen.mockImplementation(() => ({ hit: false, reason: "no green" }));
    mockStore.laps.findLapStart.mockImplementation(() => ({ hit: false, reason: "no file" }));
    mockStore.laps.recordLapStart.mockImplementation(() => true);

    // Play, so the end of a press is one command these paused replays show.
    setJumpPlayback("play");
    action = new ReplayControl();
    // The replay command gate (#1430) reads the replay these tests simulate,
    // so the jumps a press sends read back and nothing stands after a walk.
    // The press is the engine's (#1467): it reads this action's controller
    // and logs on its logger.
    configureEngine({
      controller: action["sdkController"],
      logger: replayControlScopeOn(action["logger"]),
      readTelemetry: () => action["sdkController"].getCurrentTelemetry(),
      inReplay: () => true,
    });
  });

  afterEach(() => {
    stopTelling();
    vi.useRealTimers();
  });

  describe("the key's press", () => {
    it("hands the engine its context", async () => {
      vi.mocked(pressJumpToRaceStart).mockReturnValueOnce({ kind: "refused", reason: "test" });

      await press("ctx-1");

      expect(pressJumpToRaceStart).toHaveBeenCalledExactlyOnceWith({ origin: "ctx-1" });
      expect(busy.toldFailed).not.toHaveBeenCalled();
    });

    it("an ignored Jump to Race Start press is told as one that failed", async () => {
      vi.mocked(pressJumpToRaceStart).mockReturnValueOnce({ kind: "ignored" });

      await press("ctx-1");

      expect(busy.toldFailed).toHaveBeenCalledExactlyOnceWith("ctx-1");
    });

    it("an ignored press of the dial's gesture is reported under the dial's token", async () => {
      vi.mocked(pressJumpToRaceStart).mockReturnValueOnce({ kind: "ignored" });

      dialHost.current?.jumpToRaceStart("dial-1");
      await pressSettled();

      expect(pressJumpToRaceStart).toHaveBeenCalledExactlyOnceWith({ origin: "dial-1" });
      expect(busy.toldFailed).toHaveBeenCalledExactlyOnceWith("dial-1");
    });
  });

  describe("the dial's gesture slot", () => {
    const host = () => dialHost.current as NonNullable<typeof dialHost.current>;

    it("runs the keypad's own press: the same lookup, the same single jump", async () => {
      fakeReplay(action, { sessionTypes: WEEKEND_TYPES, layout: WEEKEND, cursor: IN_RACE });
      greenAt(30_215);

      host().jumpToRaceStart("dial-1");
      await vi.runAllTimersAsync();

      expect(mockStore.greens.findGreen.mock.calls[0][0]).toMatchObject({ sessionNum: 2, sessionUniqueId: 3 });
      expect(mockReplay.setPlayPosition).toHaveBeenCalledExactlyOnceWith(expect.anything(), 29_915);
      expect(mockReplay.setPlaySpeed).toHaveBeenCalledExactlyOnceWith(1, false);
      expect(mockCamera.switchNum).not.toHaveBeenCalled();
    });

    it("shares the keypad's guards and its in-flight slot", async () => {
      fakeReplay(action, { sessionTypes: WEEKEND_TYPES, layout: WEEKEND, cursor: IN_RACE });
      mockReplay.setPlayPosition.mockImplementation(() => true);
      greenAt(30_215);

      await press("ctx-key");
      await vi.advanceTimersByTimeAsync(200);
      host().jumpToRaceStart("dial-1");

      expect(mockReplay.setPlayPosition).toHaveBeenCalledTimes(1);
      expect(action["logger"].info).toHaveBeenCalledWith(
        "Jump to race start: previous jump still in flight; press ignored",
      );
      expect(_activeLapPress()?.origin).toBe("ctx-key");
    });

    it("says whether a press has a race to aim at, which is what the hold preview shows", () => {
      expect(host().canJumpToRaceStart()).toBe(false);

      fakeReplay(action, { sessionTypes: ["Practice"], layout: [WEEKEND[0]], cursor: 5_000 });
      expect(host().canJumpToRaceStart()).toBe(false);

      fakeReplay(action, { sessionTypes: WEEKEND_TYPES, layout: WEEKEND, cursor: 5_000 });
      expect(host().canJumpToRaceStart()).toBe(true);
    });
  });
});
