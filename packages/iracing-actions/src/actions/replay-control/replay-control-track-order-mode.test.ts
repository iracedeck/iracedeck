import { waitForQueuedKeys } from "@iracedeck/deck-core";
import { REPLAY_LIVE_EDGE_MAX_FRAMES, type TelemetryData } from "@iracedeck/iracing-sdk";
import { type ReplaySettledOutcome, requestCameraSwitch } from "@iracedeck/replay-engine";
import {
  claimReplayCursor,
  FASTEST_LAP_WALK_OWNER,
  holdLapPressSlot,
  isCameraSwitchWaiting,
  resetEngine,
} from "@iracedeck/replay-engine/testing";
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetTrackOrderSteps } from "../../shared/track-order-steps.js";
import { ReplayControlDialSettings } from "./replay-control-dial-settings.js";
import { neighbourNumbers, trackOrderMode, trackOrderNeighbours } from "./replay-control-track-order-mode.js";
import { fakeStepIo } from "./replay-dial-step-io.test-support.js";

vi.mock("@iracedeck/settings", () => ({ getGlobalSettings: vi.fn(() => ({})) }));

// The engine's waiter, real, with its calls recorded: the routing case reads what the mode hands it.
vi.mock("@iracedeck/replay-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/replay-engine")>();

  return { ...actual, requestCameraSwitch: vi.fn(actual.requestCameraSwitch) };
});

vi.mock("@iracedeck/deck-iracing", () => ({
  getCommands: vi.fn(() => {
    throw new Error("a mode sends nothing but through its io");
  }),
  getController: vi.fn(() => {
    throw new Error("a mode reads nothing but through its io");
  }),
}));

const dial = ReplayControlDialSettings.parse({ mode: "track-order" });

const NEXT = "replayControlNextCar";
const PREVIOUS = "replayControlPrevCar";

describe("trackOrderMode", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // A replay on screen: outside one the waiter sends every switch at once.
    resetEngine({ inReplay: () => true });
    _resetTrackOrderSteps();
    vi.mocked(requestCameraSwitch).mockClear();
  });

  afterEach(() => {
    resetEngine();
    vi.useRealTimers();
  });

  describe("on a quiet replay", () => {
    it.each<[number, string, number]>([
      [1, NEXT, 1],
      [3, NEXT, 3],
      [-1, PREVIOUS, 1],
      [-2, PREVIOUS, 2],
      [12, NEXT, 5],
      [-12, PREVIOUS, 5],
    ])("a turn of %i taps %s %i times: one car per detent, five at most (#1911)", async (ticks, key, taps) => {
      const io = fakeStepIo();

      await trackOrderMode.rotate(ticks, dial, io);

      expect(io.tapBinding.mock.calls).toEqual(Array(taps).fill([key, expect.any(Function)]));
      expect(io.waitForJumpsToSettle).not.toHaveBeenCalled();
    });

    describe("a turn while a step is being made (#1911)", () => {
      /** An `io` whose taps wait to be let go, one by one. */
      function steppedIo() {
        const io = fakeStepIo();
        const held: ((sent: boolean) => void)[] = [];

        io.tapBinding.mockImplementation(() => new Promise<boolean>((resolve) => held.push(resolve)));

        const land = async (sent = true): Promise<void> => {
          held.shift()?.(sent);
          await vi.advanceTimersByTimeAsync(0);
        };

        return { io, land, taps: () => io.tapBinding.mock.calls.map(([key]) => (key === NEXT ? "next" : "previous")) };
      }

      it("has one tap out at a time, and asks the waiter for each", async () => {
        const { io, land, taps } = steppedIo();
        const turn = trackOrderMode.rotate(3, dial, io);

        expect(taps()).toEqual(["next"]);
        await land();
        expect(taps()).toEqual(["next", "next"]);
        await land();
        await land();
        await turn;

        expect(taps()).toEqual(["next", "next", "next"]);
        expect(requestCameraSwitch).toHaveBeenCalledTimes(3);
      });

      it("adds to the steps left, up to five", async () => {
        const { io, land, taps } = steppedIo();

        void trackOrderMode.rotate(2, dial, io);
        void trackOrderMode.rotate(1, dial, io);

        for (let i = 0; i < 4; i++) await land();

        expect(taps()).toHaveLength(3);

        void trackOrderMode.rotate(4, dial, io);
        void trackOrderMode.rotate(9, dial, io);

        for (let i = 0; i < 9; i++) await land();

        // The one out, and the five that may wait.
        expect(taps()).toHaveLength(3 + 1 + 5);
      });

      it("the other way cancels steps not yet made, and goes back once they are used up", async () => {
        const { io, land, taps } = steppedIo();

        void trackOrderMode.rotate(4, dial, io);
        void trackOrderMode.rotate(-3, dial, io);
        await land();
        expect(taps()).toEqual(["next"]);

        void trackOrderMode.rotate(2, dial, io);
        void trackOrderMode.rotate(-3, dial, io);

        for (let i = 0; i < 4; i++) await land();

        expect(taps()).toEqual(["next", "next", "previous", "previous"]);
      });

      it("forgets the steps left when a tap does not go out, and starts afresh after it", async () => {
        const { io, land, taps } = steppedIo();
        const turn = trackOrderMode.rotate(4, dial, io);

        await land(false);
        await turn;
        expect(taps()).toHaveLength(1);

        void trackOrderMode.rotate(1, dial, io);
        await land();
        await land();
        expect(taps()).toHaveLength(2);
      });

      it("forgets the steps left when a tap throws", async () => {
        const io = fakeStepIo();

        io.tapBinding.mockRejectedValueOnce(new Error("tap failed"));
        await trackOrderMode.rotate(4, dial, io);

        expect(io.tapBinding).toHaveBeenCalledOnce();
      });

      it("forgets the steps left when the dial leaves the screen", async () => {
        const { io, land, taps } = steppedIo();
        const turn = trackOrderMode.rotate(4, dial, io);

        io.isStillOnScreen.mockReturnValue(false);
        await land();
        await turn;

        expect(taps()).toHaveLength(1);
      });

      it("forgets the steps left when a camera key goes out between them, and counts only later turns", async () => {
        const { io, land, taps } = steppedIo();
        const sendKey = vi.fn();

        void trackOrderMode.rotate(4, dial, io);
        void requestCameraSwitch(sendKey, {
          by: "key",
          label: "Key",
          name: "my car",
          asked: "Jump to My Car",
          surface: "the key",
          stillValid: () => true,
        });
        expect(sendKey).toHaveBeenCalledOnce();

        void trackOrderMode.rotate(-1, dial, io);

        for (let i = 0; i < 4; i++) await land();

        expect(taps()).toEqual(["next", "previous"]);
      });

      it("sends no key still queued when a camera key goes out, and keeps a later turn's steps", async () => {
        const { io, land, taps } = steppedIo();

        void trackOrderMode.rotate(4, dial, io);
        const isStillWanted = io.tapBinding.mock.calls[0][1];

        expect(isStillWanted?.()).toBe(true);

        void requestCameraSwitch(vi.fn(), {
          by: "key",
          label: "Key",
          name: "my car",
          asked: "Focus My Car",
          surface: "the key",
          stillValid: () => true,
        });
        void trackOrderMode.rotate(-2, dial, io);

        expect(isStillWanted?.()).toBe(false);
        await land(false);
        await land();
        await land();

        expect(taps()).toEqual(["next", "previous", "previous"]);
      });

      it("sends no key still queued when something is about to open the chat", async () => {
        const { io, land, taps } = steppedIo();

        void trackOrderMode.rotate(4, dial, io);
        await waitForQueuedKeys();

        expect(io.tapBinding.mock.calls[0][1]?.()).toBe(false);
        await land(false);

        expect(taps()).toEqual(["next"]);
      });

      it("sends no key still queued when the dial has left the screen", async () => {
        const { io, land, taps } = steppedIo();

        void trackOrderMode.rotate(4, dial, io);
        io.isStillOnScreen.mockReturnValue(false);

        expect(io.tapBinding.mock.calls[0][1]?.()).toBe(false);
        await land(false);

        expect(taps()).toEqual(["next"]);
      });

      it("a turn back cancels steps not yet made with its own binding unset, and taps nothing (#1911)", async () => {
        const { io, land, taps } = steppedIo();

        io.isBindingMissing.mockImplementation((keys) => keys === PREVIOUS);
        void trackOrderMode.rotate(5, dial, io);
        void trackOrderMode.rotate(-2, dial, io);
        await land();
        expect(taps()).toEqual(["next", "next"]);

        void trackOrderMode.rotate(-9, dial, io);

        for (let i = 0; i < 5; i++) await land();

        expect(taps()).toEqual(["next", "next"]);

        void trackOrderMode.rotate(1, dial, io);
        expect(taps()).toEqual(["next", "next", "next"]);
      });

      it("forgets the steps left when a lap press starts, whose walk they would interrupt", async () => {
        const { io, land, taps } = steppedIo();

        void trackOrderMode.rotate(4, dial, io);
        await holdLapPressSlot(
          "a key",
          { owner: FASTEST_LAP_WALK_OWNER, noun: "walk", label: "Jump to fastest lap" },
          async () => {},
        );

        for (let i = 0; i < 4; i++) await land();

        expect(taps()).toEqual(["next"]);
      });

      it("forgets the steps left when something is about to open the chat", async () => {
        const { io, land, taps } = steppedIo();

        void trackOrderMode.rotate(4, dial, io);
        await waitForQueuedKeys();

        for (let i = 0; i < 4; i++) await land();

        expect(taps()).toEqual(["next"]);
      });

      it("taps each step in the context of the turn it is for, whose focus setting it follows", async () => {
        const context = new AsyncLocalStorage<string>();
        const seen: (string | undefined)[] = [];
        const first = steppedIo();
        const second = fakeStepIo();
        second.tapBinding.mockImplementation(async () => {
          seen.push(context.getStore());

          return true;
        });

        void context.run("first", () => trackOrderMode.rotate(1, dial, first.io));
        void context.run("second", () => trackOrderMode.rotate(1, dial, second));
        await first.land();

        expect(seen).toEqual(["second"]);
      });

      it("goes on for the dial that turned last when the first leaves the screen", async () => {
        const first = steppedIo();
        const second = steppedIo();

        void trackOrderMode.rotate(1, dial, first.io);
        void trackOrderMode.rotate(2, dial, second.io);
        first.io.isStillOnScreen.mockReturnValue(false);
        await first.land();

        for (let i = 0; i < 2; i++) await second.land();

        expect([first.taps(), second.taps()]).toEqual([["next"], ["next", "next"]]);
      });

      it("holds the steps left behind a jump that starts between them", async () => {
        const { io, land, taps } = steppedIo();
        let settle!: (outcome: ReplaySettledOutcome) => void;

        io.waitForJumpsToSettle.mockReturnValue(new Promise<ReplaySettledOutcome>((resolve) => (settle = resolve)));
        void trackOrderMode.rotate(2, dial, io);
        io.isJumpUnderWay.mockReturnValue(true);
        await land();

        expect(taps()).toHaveLength(1);
        expect(isCameraSwitchWaiting()).toBe(true);

        io.isJumpUnderWay.mockReturnValue(false);
        settle("settled");
        await vi.advanceTimersByTimeAsync(0);
        expect(taps()).toHaveLength(2);
      });

      /** A turn of three waiting behind a jump that `settle` ends. */
      function parkedTurn() {
        const stepped = steppedIo();
        const { io } = stepped;
        let landJump!: (outcome: ReplaySettledOutcome) => void;

        io.waitForJumpsToSettle.mockReturnValue(new Promise<ReplaySettledOutcome>((resolve) => (landJump = resolve)));
        io.isJumpUnderWay.mockReturnValue(true);
        void trackOrderMode.rotate(3, dial, io);
        expect(isCameraSwitchWaiting()).toBe(true);

        const settle = async (): Promise<void> => {
          io.isJumpUnderWay.mockReturnValue(false);
          landJump("settled");
          await vi.advanceTimersByTimeAsync(0);
        };

        return { ...stepped, settle };
      }

      it("sends no step that waited behind a jump while the chat was opened", async () => {
        const { settle, taps } = parkedTurn();

        await waitForQueuedKeys();
        await settle();

        expect(taps()).toEqual([]);
      });

      it("a turn after the chat was opened starts afresh, not on the steps that waited", async () => {
        const { io, land, settle, taps } = parkedTurn();

        await waitForQueuedKeys();
        void trackOrderMode.rotate(-1, dial, io);
        await settle();

        for (let i = 0; i < 3; i++) await land();

        expect(taps()).toEqual(["previous"]);
      });
    });

    it("interrupts a camera walk before it taps, and sends no replay command (#1428 / #1435)", async () => {
      const io = fakeStepIo();
      const walk = claimReplayCursor(FASTEST_LAP_WALK_OWNER);
      let interruptedAtTap: string | null | undefined;

      io.tapBinding.mockImplementation(() => {
        interruptedAtTap = walk.interruptedBy;

        return Promise.resolve(true);
      });
      await trackOrderMode.rotate(1, dial, io);

      expect(interruptedAtTap).toBe("dial-track-order");
      expect(walk.cancelledBy).toBeNull();
      expect(io.recordJump).not.toHaveBeenCalled();
      expect(io.queueSearch).not.toHaveBeenCalled();
      expect(io.jumpTo).not.toHaveBeenCalled();
      expect(io.setSpeed).not.toHaveBeenCalled();
      expect(io.pause).not.toHaveBeenCalled();
    });

    it("with the binding unset warns and sends nothing", async () => {
      const io = fakeStepIo();

      io.isBindingMissing.mockImplementation((keys) => keys === PREVIOUS);
      await trackOrderMode.rotate(-1, dial, io);

      expect(io.tapBinding).not.toHaveBeenCalled();
      expect(requestCameraSwitch).not.toHaveBeenCalled();
      expect(io.logger.warn).toHaveBeenCalledWith("Dial track order: binding not configured, nothing sent");
    });
  });

  describe("the shared camera-switch waiter", () => {
    it("routes a turn through the shared waiter", async () => {
      const io = fakeStepIo();
      const jumps = { underWay: false };

      io.isJumpUnderWay.mockImplementation(() => jumps.underWay);
      await trackOrderMode.rotate(-1, dial, io);

      const calls = vi.mocked(requestCameraSwitch).mock.calls;

      expect(
        calls.map(([, options]) => [options.by, options.label, options.name, options.asked, options.surface]),
      ).toEqual([["dial-track-order", "Dial track order", "previous car", "ticks=-1", "the dial"]]);

      // What it hands over: its send, the dial's own jump reads, its on-screen check, and its logger.
      const [[sendTap, turn]] = calls;

      expect(io.tapBinding).toHaveBeenCalledExactlyOnceWith(PREVIOUS, expect.any(Function));
      // A step's send taps only while it is owed: called again, it does nothing.
      await sendTap();
      expect(io.tapBinding).toHaveBeenCalledOnce();

      expect(turn.logger).toBe(io.logger);
      jumps.underWay = true;
      expect(turn.jumps?.isUnderWay()).toBe(true);
      jumps.underWay = false;
      await turn.jumps?.waitToSettle();
      io.isStillOnScreen.mockReturnValueOnce(false);
      expect(turn.stillValid()).toBe(false);

      expect(io.waitForJumpsToSettle).toHaveBeenCalledOnce();
    });

    it("waits behind a position jump as the one switch the waiter holds", async () => {
      const io = fakeStepIo();
      let land!: (outcome: ReplaySettledOutcome) => void;

      io.isJumpUnderWay.mockReturnValue(true);
      io.waitForJumpsToSettle.mockReturnValue(new Promise<ReplaySettledOutcome>((resolve) => (land = resolve)));

      const turn = trackOrderMode.rotate(1, dial, io);

      expect(isCameraSwitchWaiting()).toBe(true);
      expect(io.tapBinding).not.toHaveBeenCalled();

      land("settled");
      await turn;

      expect(io.tapBinding).toHaveBeenCalledExactlyOnceWith(NEXT, expect.any(Function));
      expect(isCameraSwitchWaiting()).toBe(false);
    });

    describe("turns while a jump holds the switch (#1911)", () => {
      /** An `io` behind a jump that `land` ends. */
      function jumpingIo() {
        const io = fakeStepIo();
        let settle!: (outcome: ReplaySettledOutcome) => void;
        const landing = new Promise<ReplaySettledOutcome>((resolve) => (settle = resolve));

        io.isJumpUnderWay.mockReturnValue(true);
        io.waitForJumpsToSettle.mockReturnValue(landing);

        const land = async (outcome: ReplaySettledOutcome = "settled"): Promise<void> => {
          io.isJumpUnderWay.mockReturnValue(false);
          settle(outcome);
          await vi.advanceTimersByTimeAsync(0);
        };

        return { io, land, taps: () => io.tapBinding.mock.calls.map(([key]) => (key === NEXT ? "next" : "previous")) };
      }

      /** A camera key's switch, asked for behind the same jump. */
      const cameraKey = (io: ReturnType<typeof fakeStepIo>, send: () => void) =>
        requestCameraSwitch(send, {
          by: "key",
          label: "Key",
          name: "my car",
          asked: "Jump to My Car",
          surface: "the key",
          stillValid: () => true,
          jumps: { isUnderWay: () => io.isJumpUnderWay(), waitToSettle: () => io.waitForJumpsToSettle() },
        });

      it("add up, net, and are made after it lands", async () => {
        const { io, land, taps } = jumpingIo();

        void trackOrderMode.rotate(2, dial, io);
        void trackOrderMode.rotate(2, dial, io);
        void trackOrderMode.rotate(-1, dial, io);
        await land();

        expect(taps()).toEqual(["next", "next", "next"]);
      });

      it("that cancel out move nothing, and the next turn still counts", async () => {
        const { io, land, taps } = jumpingIo();

        void trackOrderMode.rotate(2, dial, io);
        void trackOrderMode.rotate(-2, dial, io);
        void trackOrderMode.rotate(-1, dial, io);
        void trackOrderMode.rotate(1, dial, io);
        await land();
        expect(taps()).toEqual([]);

        await trackOrderMode.rotate(-1, dial, io);
        expect(taps()).toEqual(["previous"]);
      });

      it("are forgotten when a camera key replaces them", async () => {
        const { io, land, taps } = jumpingIo();
        const sendKey = vi.fn();

        void trackOrderMode.rotate(3, dial, io);
        void cameraKey(io, sendKey);
        await land();

        expect(sendKey).toHaveBeenCalledOnce();
        expect(taps()).toEqual([]);

        await trackOrderMode.rotate(1, dial, io);
        expect(taps()).toEqual(["next"]);
      });

      it("after a camera key's replace it without the steps from before it", async () => {
        const { io, land, taps } = jumpingIo();
        const sendKey = vi.fn();

        void trackOrderMode.rotate(3, dial, io);
        void cameraKey(io, sendKey);
        void trackOrderMode.rotate(-1, dial, io);
        await land();

        expect(sendKey).not.toHaveBeenCalled();
        expect(taps()).toEqual(["previous"]);
      });

      it("are forgotten when the jump does not land, or the dial is gone when it does", async () => {
        const gaveUp = jumpingIo();

        void trackOrderMode.rotate(3, dial, gaveUp.io);
        await gaveUp.land("gave-up");
        expect(gaveUp.taps()).toEqual([]);

        const gone = jumpingIo();

        gone.io.isStillOnScreen.mockReturnValue(false);
        void trackOrderMode.rotate(3, dial, gone.io);
        await gone.land();
        expect(gone.taps()).toEqual([]);

        const next = fakeStepIo();

        await trackOrderMode.rotate(1, dial, next);
        expect(next.tapBinding).toHaveBeenCalledExactlyOnceWith(NEXT, expect.any(Function));
      });
    });
  });

  describe("live, outside a replay (#1806)", () => {
    it("is a mode that works live", () => {
      expect(trackOrderMode.live).toBe(true);
    });

    it("taps at once: no replay, so no jump to wait for", async () => {
      resetEngine({ inReplay: () => false });
      const io = fakeStepIo();

      io.inReplay.mockReturnValue(false);
      io.position.mockReturnValue(null);
      await trackOrderMode.rotate(1, dial, io);

      expect(io.tapBinding).toHaveBeenCalledExactlyOnceWith(NEXT, expect.any(Function));
      expect(io.waitForJumpsToSettle).not.toHaveBeenCalled();
    });
  });

  describe("view", () => {
    const SESSION_INFO = {
      DriverInfo: {
        Drivers: [
          { CarIdx: 4, CarNumber: "12", CarNumberRaw: 12 },
          { CarIdx: 7, CarNumber: "042", CarNumberRaw: 3042 },
        ],
      },
    };

    it("shows the viewed car's number alone, no caption but its line kept so the number stays in place, and both side marks", () => {
      const io = fakeStepIo();

      io.sessionInfo.mockReturnValue(SESSION_INFO);
      io.telemetry.mockReturnValue({ IsReplayPlaying: true, ReplayFrameNum: 5_000, CamCarIdx: 7 } as TelemetryData);

      expect(trackOrderMode.view(dial, io)).toEqual({
        value: "#042",
        caption: "",
        reserveCaption: true,
        neighbours: null,
        sides: { left: true, right: true },
        bindingMissing: false,
      });
    });

    describe("the neighbours on track", () => {
      /** Car 2 (#5) at 0.10, car 4 (#12) at 0.50, car 7 (#042) at 0.95, car 9 (#88) in the garage. */
      const FIELD_INFO = {
        DriverInfo: {
          Drivers: [
            { CarIdx: 2, CarNumber: "5", CarNumberRaw: 5 },
            ...SESSION_INFO.DriverInfo.Drivers,
            { CarIdx: 9, CarNumber: "88", CarNumberRaw: 88 },
          ],
        },
      };
      const LAP_DIST = [-1, -1, 0.1, -1, 0.5, -1, -1, 0.95, -1, 0.7];
      const SURFACE = [-1, -1, 3, -1, 3, -1, -1, 3, -1, -1];

      function field(extra: Partial<TelemetryData>): TelemetryData {
        return {
          IsReplayPlaying: true,
          ReplayFrameNum: 5_000,
          CamCarIdx: 4,
          CarIdxLapDistPct: LAP_DIST,
          CarIdxTrackSurface: SURFACE,
          ...extra,
        } as TelemetryData;
      }

      const flanked = (behind: string, ahead: string) => ({ left: `#${behind}`, right: `#${ahead}` });

      it("flank the car in a saved replay, behind on the left and ahead on the right, with no caption", () => {
        const io = fakeStepIo();

        io.sessionInfo.mockReturnValue(FIELD_INFO);
        io.isSavedReplay.mockReturnValue(true);
        // Scrubbed far back: in a saved replay the arrays are the replay's own anyway.
        io.telemetry.mockReturnValue(field({ ReplayFrameNumEnd: 90_000 }));

        expect(trackOrderMode.view(dial, io)).toMatchObject({
          value: "#12",
          neighbours: flanked("5", "042"),
          caption: "",
          reserveCaption: true,
        });
      });

      it("flank the car at the live edge of an in-session replay", () => {
        const io = fakeStepIo();

        io.sessionInfo.mockReturnValue(FIELD_INFO);
        io.telemetry.mockReturnValue(field({ ReplayFrameNumEnd: 1 }));

        expect(trackOrderMode.view(dial, io).neighbours).toEqual(flanked("5", "042"));
      });

      it("do not show scrubbed back in an in-session replay, where the arrays read the live field", () => {
        const io = fakeStepIo();

        io.sessionInfo.mockReturnValue(FIELD_INFO);
        io.telemetry.mockReturnValue(field({ ReplayFrameNumEnd: REPLAY_LIVE_EDGE_MAX_FRAMES + 1 }));

        expect(trackOrderMode.view(dial, io)).toMatchObject({ value: "#12", neighbours: null });
      });

      it("do not show while a jump is under way, nor with no car number for the camera car", () => {
        const io = fakeStepIo();

        io.sessionInfo.mockReturnValue(FIELD_INFO);
        io.isSavedReplay.mockReturnValue(true);
        io.telemetry.mockReturnValue(field({}));
        io.position.mockReturnValue({ frame: 9_000, time: 150, endFrame: undefined, seeking: true });
        expect(trackOrderMode.view(dial, io).neighbours).toBeNull();

        io.position.mockReturnValue({ frame: 9_000, time: 150, endFrame: undefined, seeking: false });
        io.telemetry.mockReturnValue(field({ CamCarIdx: 255 }));
        expect(trackOrderMode.view(dial, io)).toMatchObject({ value: "", neighbours: null });
      });

      it("say nothing on a tick read mid-seek: the value is null, and the box keeps the car and its neighbours", () => {
        const io = fakeStepIo();

        io.sessionInfo.mockReturnValue(FIELD_INFO);
        io.isSavedReplay.mockReturnValue(true);
        io.telemetry.mockReturnValue(field({}));
        io.position.mockReturnValue(null);

        expect(trackOrderMode.view(dial, io)).toMatchObject({ value: null, neighbours: null });
      });

      it("wrap round the line: the car first past it is ahead of the car last before it", () => {
        const io = fakeStepIo();

        io.sessionInfo.mockReturnValue(FIELD_INFO);
        io.isSavedReplay.mockReturnValue(true);
        io.telemetry.mockReturnValue(field({ CamCarIdx: 7 }));

        // Car 7 at 0.95: car 2 at 0.10 is 0.15 ahead, car 4 at 0.50 0.45 behind.
        expect(trackOrderMode.view(dial, io)).toMatchObject({ value: "#042", neighbours: flanked("12", "5") });
      });
    });

    it("shows nothing for no car on camera, and keeps its value on a tick read mid-seek", () => {
      const io = fakeStepIo();

      io.sessionInfo.mockReturnValue(SESSION_INFO);
      io.telemetry.mockReturnValue({ IsReplayPlaying: true, CamCarIdx: 255 } as TelemetryData);
      expect(trackOrderMode.view(dial, io).value).toBe("");

      io.position.mockReturnValue(null);
      expect(trackOrderMode.view(dial, io).value).toBeNull();
    });

    describe("live, outside a replay (#1806)", () => {
      /** A spectated live session: car 2 (#5) at 0.10, car 4 (#12) at 0.50, car 7 (#042) at 0.95. */
      const LIVE_INFO = {
        DriverInfo: {
          Drivers: [{ CarIdx: 2, CarNumber: "5", CarNumberRaw: 5 }, ...SESSION_INFO.DriverInfo.Drivers],
        },
      };

      function live(): ReturnType<typeof fakeStepIo> {
        const io = fakeStepIo();

        io.inReplay.mockReturnValue(false);
        // No replay position live: `readReplayPosition` reads none off a live tick.
        io.position.mockReturnValue(null);
        io.sessionInfo.mockReturnValue(LIVE_INFO);
        io.telemetry.mockReturnValue({
          IsReplayPlaying: false,
          CamCarIdx: 4,
          CarIdxLapDistPct: [-1, -1, 0.1, -1, 0.5, -1, -1, 0.95],
          CarIdxTrackSurface: [-1, -1, 3, -1, 3, -1, -1, 3],
          // What the tape's end reads live says nothing: the arrays are the field on screen.
          ReplayFrameNumEnd: 50_000,
        } as TelemetryData);

        return io;
      }

      it("shows the camera car with its neighbours on track: no replay position is not a tick read mid-seek", () => {
        expect(trackOrderMode.view(dial, live())).toMatchObject({
          value: "#12",
          neighbours: { left: "#5", right: "#042" },
        });
      });

      it("keeps its value and its neighbours under a seeking left from a replay jump", () => {
        const io = live();

        // A stale `seeking`: there is no replay live, so the arrays are the field on screen.
        io.position.mockReturnValue({ frame: 9_000, time: 150, endFrame: undefined, seeking: true });

        expect(trackOrderMode.view(dial, io)).toMatchObject({
          value: "#12",
          neighbours: { left: "#5", right: "#042" },
        });
      });
    });

    it("flags a missing binding, either one of the pair", () => {
      const io = fakeStepIo();

      io.isBindingMissing.mockImplementation((keys) => Array.isArray(keys) && keys.includes(NEXT));

      expect(trackOrderMode.view(dial, io).bindingMissing).toBe(true);
    });

    it("is labelled TRK ORD, short enough to clear the side marks, and describes its turn as Camera Controls does", () => {
      // The surface's test measures every mode's label against the marks.
      expect(trackOrderMode.label).toBe("TRK ORD");
      expect(trackOrderMode.rotateDescription).toBe("Cycle Cars by Track Order");
    });
  });
});

describe("trackOrderNeighbours", () => {
  const ON = 3;
  const OFF = -1;

  /** A reading of the field: each car's lap distance and track surface. */
  const field = (lapDistPct: number[] | undefined, trackSurface: number[] | undefined) =>
    ({ CarIdxLapDistPct: lapDistPct, CarIdxTrackSurface: trackSurface }) as TelemetryData;

  it("is the car with the smallest gap forward ahead, and the smallest gap back behind", () => {
    expect(trackOrderNeighbours(field([0.2, 0.5, 0.6, 0.9], [ON, ON, ON, ON]), 1)).toEqual({ ahead: 2, behind: 0 });
  });

  it("wraps round the line both ways", () => {
    expect(trackOrderNeighbours(field([0.2, 0.5, 0.6, 0.9], [ON, ON, ON, ON]), 3)).toEqual({ ahead: 0, behind: 2 });
    expect(trackOrderNeighbours(field([0.2, 0.5, 0.6, 0.9], [ON, ON, ON, ON]), 0)).toEqual({ ahead: 1, behind: 3 });
  });

  it("skips a car not in the world, one with no lap distance, and one the caller refuses", () => {
    expect(trackOrderNeighbours(field([0.2, 0.5, 0.6, 0.9], [ON, ON, OFF, ON]), 1)).toEqual({ ahead: 3, behind: 0 });
    expect(trackOrderNeighbours(field([0.2, 0.5, -1, 0.9], [ON, ON, ON, ON]), 1)).toEqual({ ahead: 3, behind: 0 });
    expect(trackOrderNeighbours(field([0.2, 0.5, 0.6, 0.9], [ON, ON, ON, ON]), 1, (idx) => idx !== 0)).toEqual({
      ahead: 2,
      behind: 3,
    });
  });

  it("is the one other car both ways, and none with no other car or the camera car off track", () => {
    expect(trackOrderNeighbours(field([0.2, 0.5], [ON, ON]), 1)).toEqual({ ahead: 0, behind: 0 });
    expect(trackOrderNeighbours(field([0.2, 0.5], [OFF, ON]), 1)).toEqual({ ahead: null, behind: null });
    expect(trackOrderNeighbours(field([0.2, 0.5], [ON, OFF]), 1)).toEqual({ ahead: null, behind: null });
    expect(trackOrderNeighbours(field([0.2, -1], [ON, ON]), 1)).toEqual({ ahead: null, behind: null });
    expect(trackOrderNeighbours(field(undefined, undefined), 1)).toEqual({ ahead: null, behind: null });
    expect(trackOrderNeighbours(null, 1)).toEqual({ ahead: null, behind: null });
  });

  it("gives a tie to the lower index", () => {
    expect(trackOrderNeighbours(field([0.6, 0.5, 0.6], [ON, ON, ON]), 1)).toEqual({ ahead: 0, behind: 0 });
  });

  it("does not count a car at the camera car's own lap distance, either way", () => {
    expect(trackOrderNeighbours(field([0.2, 0.5, 0.5], [ON, ON, ON]), 1)).toEqual({ ahead: 0, behind: 0 });
    expect(trackOrderNeighbours(field([-1, 0.5, 0.5], [OFF, ON, ON]), 1)).toEqual({ ahead: null, behind: null });
  });
});

describe("neighbourNumbers", () => {
  const INFO = {
    DriverInfo: {
      Drivers: [
        { CarIdx: 0, CarNumber: "3", CarNumberRaw: 3 },
        { CarIdx: 1, CarNumber: "12", CarNumberRaw: 12 },
        { CarIdx: 3, CarNumber: "7", CarNumberRaw: 7 },
      ],
    },
  };

  it("is the car behind on the left and the car ahead on the right, counting only cars with a number", () => {
    // Car 2 is closest ahead but has no number in the session info.
    const telemetry = { CarIdxLapDistPct: [0.2, 0.5, 0.55, 0.9], CarIdxTrackSurface: [3, 3, 3, 3] } as TelemetryData;

    expect(neighbourNumbers(telemetry, 1, INFO)).toEqual({ left: "#3", right: "#7" });
  });

  it("two cars at the identical lap distance are not both neighbours: a gap of 0 is none", () => {
    // Car 3 sits at car 1's own lap distance; car 0 is the one car round the lap.
    const telemetry = { CarIdxLapDistPct: [0.2, 0.5, -1, 0.5], CarIdxTrackSurface: [3, 3, -1, 3] } as TelemetryData;

    expect(neighbourNumbers(telemetry, 1, INFO)).toEqual({ left: "#3", right: "#3" });
  });

  it("reads the session info's driver list once per session-info object, not per car per view", () => {
    let reads = 0;
    const counted = {
      get DriverInfo() {
        reads++;

        return INFO.DriverInfo;
      },
    };
    const telemetry = { CarIdxLapDistPct: [0.2, 0.5, 0.55, 0.9], CarIdxTrackSurface: [3, 3, 3, 3] } as TelemetryData;

    expect(neighbourNumbers(telemetry, 1, counted)).toEqual({ left: "#3", right: "#7" });
    reads = 0;
    expect(neighbourNumbers(telemetry, 1, counted)).toEqual({ left: "#3", right: "#7" });
    expect(reads).toBe(0);

    // A new session info object is read afresh.
    const renumbered = {
      DriverInfo: { Drivers: INFO.DriverInfo.Drivers.map((d) => (d.CarIdx === 3 ? { ...d, CarNumber: "77" } : d)) },
    };

    expect(neighbourNumbers(telemetry, 1, renumbered)).toEqual({ left: "#3", right: "#77" });
  });

  it("is null with no other numbered car on track", () => {
    const telemetry = { CarIdxLapDistPct: [-1, 0.5], CarIdxTrackSurface: [-1, 3] } as TelemetryData;

    expect(neighbourNumbers(telemetry, 1, INFO)).toBeNull();
    expect(neighbourNumbers(null, 1, INFO)).toBeNull();
  });
});
