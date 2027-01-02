import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADJUST_REPEAT_INTERVAL_MS } from "./adjust-styles.js";
import { stepWhileHeld } from "./hold-to-repeat.js";
import { NeutralDeck } from "./neutral-deck.test-support.js";
import { RepeatController } from "./repeat-controller.js";

/** The long-press threshold unless the user changes it. */
const HOLD_MS = 500;

let deck: NeutralDeck;
let repeat: RepeatController;

beforeEach(async () => {
  vi.useFakeTimers();
  deck = await NeutralDeck.start();
  repeat = new RepeatController(silentLogger);
});

afterEach(() => {
  repeat.clear("key");
  deck.stop();
  vi.useRealTimers();
});

const steps = (...sent: boolean[]) => vi.fn(async (_isRepeat: boolean) => sent.shift() ?? true);

describe("stepWhileHeld", () => {
  it("takes the press's step at once, and the others once the key counts as held", async () => {
    const step = steps();

    await stepWhileHeld(repeat, "key", step);
    expect(step.mock.calls).toEqual([[false]]);

    await vi.advanceTimersByTimeAsync(HOLD_MS + 2 * ADJUST_REPEAT_INTERVAL_MS);
    repeat.onKeyUp("key");
    const taken = step.mock.calls.length;

    expect(taken).toBeGreaterThanOrEqual(3);
    expect(step.mock.calls.slice(1).every(([isRepeat]) => isRepeat)).toBe(true);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(step).toHaveBeenCalledTimes(taken);
  });

  it("waits for as long as a long press takes", async () => {
    deck.set({ dualPressThresholdMs: 900 });
    const step = steps();

    await stepWhileHeld(repeat, "key", step);
    await vi.advanceTimersByTimeAsync(850);

    expect(step).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the press's own step", [false], 1],
    ["a later one", [true, false], 2],
  ])("ends when %s does not go out", async (_case, sent, taken) => {
    const step = steps(...sent);

    await stepWhileHeld(repeat, "key", step);
    await vi.advanceTimersByTimeAsync(3_000);

    expect(step).toHaveBeenCalledTimes(taken);
  });

  it("is ended by a release while the press's own step is under way", async () => {
    let finish!: (sent: boolean) => void;
    const step = vi.fn(() => new Promise<boolean>((resolve) => (finish = resolve)));
    const pressed = stepWhileHeld(repeat, "key", step);

    repeat.onKeyUp("key");
    finish(true);
    await pressed;
    await vi.advanceTimersByTimeAsync(3_000);

    expect(step).toHaveBeenCalledTimes(1);
  });

  it("leaves a newer press's repeat alone when an older one's step fails", async () => {
    let fail!: (sent: boolean) => void;
    const older = stepWhileHeld(repeat, "key", () => new Promise<boolean>((resolve) => (fail = resolve)));

    repeat.onKeyUp("key");
    const step = steps();
    const newer = stepWhileHeld(repeat, "key", step);

    fail(false);
    await Promise.all([older, newer]);
    await vi.advanceTimersByTimeAsync(HOLD_MS + 2 * ADJUST_REPEAT_INTERVAL_MS);

    expect(step.mock.calls.length).toBeGreaterThan(1);
  });
});
