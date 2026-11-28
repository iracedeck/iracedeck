import { type ReplaySettledOutcome, requestCameraSwitch } from "@iracedeck/replay-engine";
import {
  claimReplayCursor,
  isCameraSwitchWaiting,
  RACE_START_WALK_OWNER,
  resetEngine,
} from "@iracedeck/replay-engine/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { jumpToMyCarFromDial } from "./replay-control-camera-gestures.js";
import { fakeStepIo } from "./replay-dial-step-io.test-support.js";

vi.mock("@iracedeck/settings", () => ({ getGlobalSettings: vi.fn(() => ({})) }));

// The engine's waiter, real, with its calls recorded: the routing cases read what a gesture hands it.
vi.mock("@iracedeck/replay-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/replay-engine")>();

  return { ...actual, requestCameraSwitch: vi.fn(actual.requestCameraSwitch) };
});

vi.mock("@iracedeck/deck-iracing", () => ({
  getCommands: vi.fn(() => {
    throw new Error("Jump to My Car sends nothing but through its io");
  }),
}));

describe("the dial's camera gestures", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // A replay on screen: outside one the waiter sends every switch at once.
    resetEngine({ inReplay: () => true });
    vi.mocked(requestCameraSwitch).mockClear();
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
  });
});
