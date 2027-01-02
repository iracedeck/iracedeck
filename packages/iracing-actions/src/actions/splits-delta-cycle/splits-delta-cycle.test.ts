import { type IDeckActionHandler, withHoldsEnded } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { eventOf, keyContext } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { SplitsDeltaCycle, SplitsDeltaCycleSettings } from "./splits-delta-cycle.js";

// What every mode draws and sends is in `moved-actions.replay.test.ts`, and what its dial does in
// `shared/command-dial-surface.test.ts`.

const RESET = { mode: "active-reset-run" };

let deck: NeutralDeck;
let action: IDeckActionHandler<SplitsDeltaCycleSettings>;

beforeEach(async () => {
  vi.useFakeTimers();
  deck = await NeutralDeck.start();
  action = withHoldsEnded(new SplitsDeltaCycle(silentLogger) as IDeckActionHandler<SplitsDeltaCycleSettings>);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

/** iRacing misses a key let go sooner than a tap takes. */
describe("Reset to Start Point on a key", () => {
  it("stays pressed for as long as the key (#1028)", async () => {
    await action.onKeyDown!(eventOf(keyContext(), RESET));
    await vi.advanceTimersByTimeAsync(3_000);
    expect(deck.release).not.toHaveBeenCalled();

    void action.onKeyUp!(eventOf(keyContext(), RESET));
    await vi.advanceTimersByTimeAsync(0);
    expect(deck.release.mock.calls).toEqual([["key"]]);
  });

  it("is let go no sooner than a tap would be (#1911)", async () => {
    await action.onKeyDown!(eventOf(keyContext(), RESET));

    expect(deck.minHoldMs()).toBe(100);
  });

  it("is let go when the key goes away", async () => {
    await action.onKeyDown!(eventOf(keyContext(), RESET));
    void action.onWillDisappear!(eventOf(keyContext(), RESET));
    await vi.advanceTimersByTimeAsync(100);

    expect(deck.release).toHaveBeenCalledWith("key");
  });
});

it("cycles forwards until the user chooses", () => {
  expect(SplitsDeltaCycleSettings.parse({})).toMatchObject({ mode: "cycle", direction: "next" });
});
