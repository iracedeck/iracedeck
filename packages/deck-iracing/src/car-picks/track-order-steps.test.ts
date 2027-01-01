import { waitForQueuedKeys } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { requestCameraSwitch } from "@iracedeck/replay-engine";
import {
  claimReplayCursor,
  FASTEST_LAP_WALK_OWNER,
  holdLapPressSlot,
  isCameraSwitchWaiting,
  type ReplaySettledOutcome,
  resetEngine,
} from "@iracedeck/replay-engine/testing";
import { AsyncLocalStorage } from "node:async_hooks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetTrackOrderSteps,
  cancelTrackOrderSteps,
  type CarStepDirection,
  stepTrackOrder,
} from "./track-order-steps.js";

// The engine's waiter, real, with its calls counted.
vi.mock("@iracedeck/replay-engine", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/replay-engine")>();

  return { ...actual, requestCameraSwitch: vi.fn(actual.requestCameraSwitch) };
});

/** A dial on screen over a quiet replay, whose taps go out at once. */
function fakeIo() {
  return {
    by: "track order",
    label: "Track order",
    logger: silentLogger,
    tapCarStep: vi.fn(async (_direction: CarStepDirection, _isStillWanted: () => boolean) => true),
    stillValid: vi.fn(() => true),
    jumps: {
      isUnderWay: vi.fn(() => false),
      waitToSettle: vi.fn(async (): Promise<ReplaySettledOutcome> => "settled"),
    },
  };
}

const turn = (io: ReturnType<typeof fakeIo>, steps: number): Promise<void> =>
  stepTrackOrder(io, steps, `steps=${steps}`);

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

describe("a turn on a quiet replay", () => {
  it.each<[number, CarStepDirection, number]>([
    [1, "next", 1],
    [3, "next", 3],
    [-1, "previous", 1],
    [-2, "previous", 2],
    [12, "next", 5],
    [-12, "previous", 5],
  ])("of %i taps %s %i times: one car per detent, five at most (#1911)", async (steps, direction, taps) => {
    const io = fakeIo();

    await turn(io, steps);

    expect(io.tapCarStep.mock.calls).toEqual(Array(taps).fill([direction, expect.any(Function)]));
    expect(io.jumps.waitToSettle).not.toHaveBeenCalled();
  });

  it("interrupts a camera walk before it taps (#1428 / #1435)", async () => {
    const io = fakeIo();
    const walk = claimReplayCursor(FASTEST_LAP_WALK_OWNER);
    let interruptedAtTap: string | null | undefined;

    io.tapCarStep.mockImplementation(async () => {
      interruptedAtTap = walk.interruptedBy;

      return true;
    });
    await turn(io, 1);

    expect(interruptedAtTap).toBe("track order");
    expect(walk.cancelledBy).toBeNull();
  });
});

describe("a turn while a step is being made (#1911)", () => {
  /** An `io` whose taps wait to be let go, one by one. */
  function steppedIo() {
    const io = fakeIo();
    const held: ((sent: boolean) => void)[] = [];

    io.tapCarStep.mockImplementation(() => new Promise<boolean>((resolve) => held.push(resolve)));

    const land = async (sent = true): Promise<void> => {
      held.shift()?.(sent);
      await vi.advanceTimersByTimeAsync(0);
    };

    return { io, land, taps: () => io.tapCarStep.mock.calls.map(([direction]) => direction) };
  }

  it("has one tap out at a time, and asks the waiter for each", async () => {
    const { io, land, taps } = steppedIo();
    const done = turn(io, 3);

    expect(taps()).toEqual(["next"]);
    await land();
    expect(taps()).toEqual(["next", "next"]);
    await land();
    await land();
    await done;

    expect(taps()).toEqual(["next", "next", "next"]);
    expect(requestCameraSwitch).toHaveBeenCalledTimes(3);
  });

  it("adds to the steps left, up to five", async () => {
    const { io, land, taps } = steppedIo();

    void turn(io, 2);
    void turn(io, 1);

    for (let i = 0; i < 4; i++) await land();

    expect(taps()).toHaveLength(3);

    void turn(io, 4);
    void turn(io, 9);

    for (let i = 0; i < 9; i++) await land();

    // The one out, and the five that may wait.
    expect(taps()).toHaveLength(3 + 1 + 5);
  });

  it("the other way cancels steps not yet made, and goes back once they are used up", async () => {
    const { io, land, taps } = steppedIo();

    void turn(io, 4);
    void turn(io, -3);
    await land();
    expect(taps()).toEqual(["next"]);

    void turn(io, 2);
    void turn(io, -3);

    for (let i = 0; i < 4; i++) await land();

    expect(taps()).toEqual(["next", "next", "previous", "previous"]);
  });

  it("forgets the steps left when a tap does not go out, and starts afresh after it", async () => {
    const { io, land, taps } = steppedIo();
    const done = turn(io, 4);

    await land(false);
    await done;
    expect(taps()).toHaveLength(1);

    void turn(io, 1);
    await land();
    await land();
    expect(taps()).toHaveLength(2);
  });

  it("forgets the steps left when a tap throws", async () => {
    const io = fakeIo();

    io.tapCarStep.mockRejectedValueOnce(new Error("tap failed"));
    await turn(io, 4);

    expect(io.tapCarStep).toHaveBeenCalledOnce();
  });

  it("forgets the steps left when the dial leaves the screen", async () => {
    const { io, land, taps } = steppedIo();
    const done = turn(io, 4);

    io.stillValid.mockReturnValue(false);
    await land();
    await done;

    expect(taps()).toHaveLength(1);
  });

  it("forgets the steps left when a camera key goes out between them, and counts only later turns", async () => {
    const { io, land, taps } = steppedIo();
    const sendKey = vi.fn();

    void turn(io, 4);
    void requestCameraSwitch(sendKey, {
      by: "key",
      label: "Key",
      name: "my car",
      asked: "Jump to My Car",
      surface: "the key",
      stillValid: () => true,
    });
    expect(sendKey).toHaveBeenCalledOnce();

    void turn(io, -1);

    for (let i = 0; i < 4; i++) await land();

    expect(taps()).toEqual(["next", "previous"]);
  });

  it("sends no key still queued when a camera key goes out, and keeps a later turn's steps", async () => {
    const { io, land, taps } = steppedIo();

    void turn(io, 4);
    const isStillWanted = io.tapCarStep.mock.calls[0][1];

    expect(isStillWanted?.()).toBe(true);

    void requestCameraSwitch(vi.fn(), {
      by: "key",
      label: "Key",
      name: "my car",
      asked: "Focus My Car",
      surface: "the key",
      stillValid: () => true,
    });
    void turn(io, -2);

    expect(isStillWanted?.()).toBe(false);
    await land(false);
    await land();
    await land();

    expect(taps()).toEqual(["next", "previous", "previous"]);
  });

  it("sends no key still queued when something is about to open the chat", async () => {
    const { io, land, taps } = steppedIo();

    void turn(io, 4);
    await waitForQueuedKeys();

    expect(io.tapCarStep.mock.calls[0][1]?.()).toBe(false);
    await land(false);

    expect(taps()).toEqual(["next"]);
  });

  it("sends no key still queued when the dial has left the screen", async () => {
    const { io, land, taps } = steppedIo();

    void turn(io, 4);
    io.stillValid.mockReturnValue(false);

    expect(io.tapCarStep.mock.calls[0][1]?.()).toBe(false);
    await land(false);

    expect(taps()).toEqual(["next"]);
  });

  it("sends the key still queued for the dial that turned last, when the one it was for has left", async () => {
    const leaving = steppedIo();
    const staying = steppedIo();

    void turn(leaving.io, 1);
    const isStillWanted = leaving.io.tapCarStep.mock.calls[0]![1];

    void turn(staying.io, 2);
    leaving.io.stillValid.mockReturnValue(false);
    expect(isStillWanted()).toBe(true);

    staying.io.stillValid.mockReturnValue(false);
    expect(isStillWanted()).toBe(false);
  });

  it("a turn back cancels steps not yet made and taps nothing, for one whose own binding is unset (#1911)", async () => {
    const { io, land, taps } = steppedIo();

    void turn(io, 5);
    cancelTrackOrderSteps(-2);
    await land();
    expect(taps()).toEqual(["next", "next"]);

    cancelTrackOrderSteps(-9);

    for (let i = 0; i < 5; i++) await land();

    expect(taps()).toEqual(["next", "next"]);

    void turn(io, 1);
    expect(taps()).toEqual(["next", "next", "next"]);
  });

  it("forgets the steps left when a lap press starts, whose walk they would interrupt", async () => {
    const { io, land, taps } = steppedIo();

    void turn(io, 4);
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

    void turn(io, 4);
    await waitForQueuedKeys();

    for (let i = 0; i < 4; i++) await land();

    expect(taps()).toEqual(["next"]);
  });

  it("taps each step in the context of the turn it is for, whose focus setting it follows", async () => {
    const context = new AsyncLocalStorage<string>();
    const seen: (string | undefined)[] = [];
    const first = steppedIo();
    const second = fakeIo();
    second.tapCarStep.mockImplementation(async () => {
      seen.push(context.getStore());

      return true;
    });

    void context.run("first", () => turn(first.io, 1));
    void context.run("second", () => turn(second, 1));
    await first.land();

    expect(seen).toEqual(["second"]);
  });

  it("goes on for the dial that turned last when the first leaves the screen", async () => {
    const first = steppedIo();
    const second = steppedIo();

    void turn(first.io, 1);
    void turn(second.io, 2);
    first.io.stillValid.mockReturnValue(false);
    await first.land();

    for (let i = 0; i < 2; i++) await second.land();

    expect([first.taps(), second.taps()]).toEqual([["next"], ["next", "next"]]);
  });

  it("holds the steps left behind a jump that starts between them", async () => {
    const { io, land, taps } = steppedIo();
    let settle!: (outcome: ReplaySettledOutcome) => void;

    io.jumps.waitToSettle.mockReturnValue(new Promise<ReplaySettledOutcome>((resolve) => (settle = resolve)));
    void turn(io, 2);
    io.jumps.isUnderWay.mockReturnValue(true);
    await land();

    expect(taps()).toHaveLength(1);
    expect(isCameraSwitchWaiting()).toBe(true);

    io.jumps.isUnderWay.mockReturnValue(false);
    settle("settled");
    await vi.advanceTimersByTimeAsync(0);
    expect(taps()).toHaveLength(2);
  });

  /** A turn of three waiting behind a jump that `settle` ends. */
  function parkedTurn() {
    const stepped = steppedIo();
    const { io } = stepped;
    let landJump!: (outcome: ReplaySettledOutcome) => void;

    io.jumps.waitToSettle.mockReturnValue(new Promise<ReplaySettledOutcome>((resolve) => (landJump = resolve)));
    io.jumps.isUnderWay.mockReturnValue(true);
    void turn(io, 3);
    expect(isCameraSwitchWaiting()).toBe(true);

    const settle = async (): Promise<void> => {
      io.jumps.isUnderWay.mockReturnValue(false);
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
    void turn(io, -1);
    await settle();

    for (let i = 0; i < 3; i++) await land();

    expect(taps()).toEqual(["previous"]);
  });
});
