import { canAskFocusOn, sendFocusOn } from "@iracedeck/deck-iracing/car-picks";
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { type ReplaySettledOutcome, requestCameraSwitch } from "@iracedeck/replay-engine";
import {
  claimReplayCursor,
  isCameraSwitchWaiting,
  RACE_START_WALK_OWNER,
  resetEngine,
} from "@iracedeck/replay-engine/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { focusOnFromDial, jumpToMyCarFromDial } from "./replay-control-camera-gestures.js";
import { fakeStepIo } from "./replay-dial-step-io.test-support.js";

vi.mock("@iracedeck/settings", () => ({ getGlobalSettings: vi.fn(() => ({})) }));

// The engine's waiter, real, with its calls recorded: the routing cases read what a gesture hands it.
vi.mock("@iracedeck/replay-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/replay-engine")>();

  return { ...actual, requestCameraSwitch: vi.fn(actual.requestCameraSwitch) };
});

// The director one-shots the Focus gestures send; Jump to My Car sends only through its io.
const camera = vi.hoisted(() => ({
  focusOnLeader: vi.fn((_group: number, _cam: number) => true),
  focusOnIncident: vi.fn((_group: number, _cam: number) => true),
  focusOnMostExciting: vi.fn((_group: number, _cam: number) => true),
}));

// The SDK accessors in their own module, where the action and the shared car picks both read them.
vi.mock("@iracedeck/deck-iracing/sdk-singleton", () => ({ getCommands: vi.fn(() => ({ camera })) }));

// The shared car picks (#1806), real, with the Focus send and its press-time check recorded.
vi.mock("@iracedeck/deck-iracing/car-picks", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/deck-iracing/car-picks")>();

  return {
    ...actual,
    canAskFocusOn: vi.fn(actual.canAskFocusOn),
    sendFocusOn: vi.fn(actual.sendFocusOn),
  };
});

describe("the dial's camera gestures", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // A replay on screen: outside one the waiter sends every switch at once.
    resetEngine({ inReplay: () => true });
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetEngine();
    vi.useRealTimers();
  });

  describe("Jump to My Car (jumpToMyCarFromDial)", () => {
    it("routes the switch through the shared waiter, with the dial's own jump reads and on-screen check", async () => {
      const io = fakeStepIo();
      const jumps = { underWay: false };

      io.isJumpUnderWay.mockImplementation(() => jumps.underWay);
      await jumpToMyCarFromDial(io);

      const calls = vi.mocked(requestCameraSwitch).mock.calls;

      expect(
        calls.map(([, options]) => [options.by, options.label, options.name, options.asked, options.surface]),
      ).toEqual([["dial-jump-to-my-car", "Replay control dial", "my car", "Jump to My Car", "the dial"]]);

      const [[send, options]] = calls;

      expect(io.jumpToMyCar).toHaveBeenCalledOnce();
      await send();
      expect(io.jumpToMyCar).toHaveBeenCalledTimes(2);
      expect(options.logger).toBe(io.logger);
      jumps.underWay = true;
      expect(options.jumps?.isUnderWay()).toBe(true);
      jumps.underWay = false;
      await options.jumps?.waitToSettle();
      expect(io.waitForJumpsToSettle).toHaveBeenCalledOnce();
      io.isStillOnScreen.mockReturnValueOnce(false);
      expect(options.stillValid()).toBe(false);
    });

    it("on a quiet replay interrupts only the walks, under its own name, then switches at once", async () => {
      const io = fakeStepIo();
      const walk = claimReplayCursor(RACE_START_WALK_OWNER);

      await jumpToMyCarFromDial(io);

      expect(walk.interruptedBy).toBe("dial-jump-to-my-car");
      expect(walk.cancelledBy).toBeNull();
      expect(io.jumpToMyCar).toHaveBeenCalledOnce();
      expect(io.tapBinding).not.toHaveBeenCalled();
      expect(io.recordJump).not.toHaveBeenCalled();
      expect(io.queueSearch).not.toHaveBeenCalled();

      // Any other owner is left standing.
      const record = claimReplayCursor("jump-to-fastest-lap record jump");

      await jumpToMyCarFromDial(io);

      expect(record.cancelledBy).toBeNull();
      expect(record.interruptedBy).toBeNull();
    });

    it("waits behind a position jump as the one switch the waiter holds", async () => {
      const io = fakeStepIo();
      let land!: (outcome: ReplaySettledOutcome) => void;

      io.isJumpUnderWay.mockReturnValue(true);
      io.waitForJumpsToSettle.mockReturnValue(new Promise<ReplaySettledOutcome>((resolve) => (land = resolve)));

      const gesture = jumpToMyCarFromDial(io);

      expect(isCameraSwitchWaiting()).toBe(true);
      expect(io.jumpToMyCar).not.toHaveBeenCalled();

      land("settled");
      await gesture;

      expect(io.jumpToMyCar).toHaveBeenCalledOnce();
    });

    it("switches at once live, outside a replay (#1806)", async () => {
      resetEngine({ inReplay: () => false });
      const io = fakeStepIo();

      io.inReplay.mockReturnValue(false);
      io.position.mockReturnValue(null);
      await jumpToMyCarFromDial(io);

      expect(io.jumpToMyCar).toHaveBeenCalledOnce();
      expect(io.waitForJumpsToSettle).not.toHaveBeenCalled();
    });

    it("with no player's car warns once, asks nothing of the waiter and leaves a waiting switch standing (#1806)", async () => {
      const io = fakeStepIo();
      let land!: (outcome: ReplaySettledOutcome) => void;

      // A Focus gesture waits behind a position jump.
      io.telemetry.mockReturnValue({ IsReplayPlaying: true, CamGroupNumber: 4, CamCameraNumber: 2 } as TelemetryData);
      io.isJumpUnderWay.mockReturnValue(true);
      io.waitForJumpsToSettle.mockReturnValue(new Promise<ReplaySettledOutcome>((resolve) => (land = resolve)));
      const focus = focusOnFromDial(io, "focus-on-leader", "Focus on Leader");

      expect(isCameraSwitchWaiting()).toBe(true);
      vi.mocked(requestCameraSwitch).mockClear();

      io.canJumpToMyCar.mockReturnValue(false);
      await jumpToMyCarFromDial(io);

      expect(requestCameraSwitch).not.toHaveBeenCalled();
      expect(io.logger.warn).toHaveBeenCalledExactlyOnceWith("Jump to My Car: no player's car in the session info");

      land("settled");
      await focus;

      expect(camera.focusOnLeader).toHaveBeenCalledExactlyOnceWith(4, 2);
      expect(io.jumpToMyCar).not.toHaveBeenCalled();
    });
  });

  describe("the Focus gestures (focusOnFromDial, #1806)", () => {
    /** A replay tick, the camera in group 4 on camera 2. */
    const ANGLE = {
      IsReplayPlaying: true,
      ReplayFrameNum: 5_000,
      CamGroupNumber: 4,
      CamCameraNumber: 2,
    } as TelemetryData;

    it.each<[string, "focus-on-leader" | "focus-on-incident" | "focus-on-most-exciting", string, () => unknown]>([
      ["Focus on Leader", "focus-on-leader", "leader", () => camera.focusOnLeader],
      ["Focus on Incident", "focus-on-incident", "incident", () => camera.focusOnIncident],
      ["Focus on Most Exciting", "focus-on-most-exciting", "most exciting car", () => camera.focusOnMostExciting],
    ])(
      "%s routes the shared focus send through the waiter, at the angle on screen",
      async (label, target, name, sent) => {
        const io = fakeStepIo();

        io.telemetry.mockReturnValue(ANGLE);
        await focusOnFromDial(io, target, label);

        const calls = vi.mocked(requestCameraSwitch).mock.calls;

        expect(
          calls.map(([, options]) => [options.by, options.label, options.name, options.asked, options.surface]),
        ).toEqual([[`dial-${target}`, "Replay control dial", name, label, "the dial"]]);
        expect(sendFocusOn).toHaveBeenCalledExactlyOnceWith(target, io);
        expect(sent()).toHaveBeenCalledExactlyOnceWith(4, 2);

        // The dial's own jump reads and on-screen check go with it.
        const [[, options]] = calls;

        expect(options.logger).toBe(io.logger);
        io.isStillOnScreen.mockReturnValueOnce(false);
        expect(options.stillValid()).toBe(false);
      },
    );

    it("interrupts a lap walk under its own name, and leaves any other owner standing", async () => {
      const io = fakeStepIo();
      const walk = claimReplayCursor(RACE_START_WALK_OWNER);

      await focusOnFromDial(io, "focus-on-leader", "Focus on Leader");

      expect(walk.interruptedBy).toBe("dial-focus-on-leader");
      expect(walk.cancelledBy).toBeNull();
      walk.release();

      const record = claimReplayCursor("jump-to-fastest-lap record jump");

      await focusOnFromDial(io, "focus-on-leader", "Focus on Leader");

      expect(record.interruptedBy).toBeNull();
      expect(record.cancelledBy).toBeNull();
    });

    it("waits behind a position jump, then sends at the angle on screen once it has landed", async () => {
      const io = fakeStepIo();
      let land!: (outcome: ReplaySettledOutcome) => void;

      io.isJumpUnderWay.mockReturnValue(true);
      io.waitForJumpsToSettle.mockReturnValue(new Promise<ReplaySettledOutcome>((resolve) => (land = resolve)));

      const gesture = focusOnFromDial(io, "focus-on-incident", "Focus on Incident");

      expect(isCameraSwitchWaiting()).toBe(true);
      expect(camera.focusOnIncident).not.toHaveBeenCalled();

      // The jump's landing put another angle on screen: the send reads it then.
      io.telemetry.mockReturnValue(ANGLE);
      land("settled");
      await gesture;

      expect(camera.focusOnIncident).toHaveBeenCalledExactlyOnceWith(4, 2);
    });

    it("without telemetry asks nothing of the waiter, interrupts no walk, sends nothing, and says why", async () => {
      const io = fakeStepIo();
      const walk = claimReplayCursor(RACE_START_WALK_OWNER);

      io.telemetry.mockReturnValue(null);
      await focusOnFromDial(io, "focus-on-most-exciting", "Focus on Most Exciting");

      expect(canAskFocusOn).toHaveBeenCalledExactlyOnceWith(io);
      expect(requestCameraSwitch).not.toHaveBeenCalled();
      expect(walk.interruptedBy).toBeNull();
      expect(camera.focusOnMostExciting).not.toHaveBeenCalled();
      expect(io.logger.warn).toHaveBeenCalledWith("No telemetry available for camera focus");
    });

    it("sends at once live, outside a replay", async () => {
      resetEngine({ inReplay: () => false });
      const io = fakeStepIo();

      io.inReplay.mockReturnValue(false);
      io.position.mockReturnValue(null);
      io.telemetry.mockReturnValue({ IsReplayPlaying: false, CamGroupNumber: 3, CamCameraNumber: 1 } as TelemetryData);
      await focusOnFromDial(io, "focus-on-leader", "Focus on Leader");

      expect(camera.focusOnLeader).toHaveBeenCalledExactlyOnceWith(3, 1);
      expect(io.waitForJumpsToSettle).not.toHaveBeenCalled();
    });
  });
});
