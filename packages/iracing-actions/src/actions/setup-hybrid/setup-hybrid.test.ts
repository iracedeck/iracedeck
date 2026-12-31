import { type IDeckActionHandler, withHoldsEnded } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { SetupHybrid } from "./setup-hybrid.js";

/**
 * What only Setup Hybrid does: HYS Boost and HYS Regen last while the key is
 * held. The rest is in `../setup-actions.test.ts`.
 */

let deck: NeutralDeck;
let action: SetupHybrid;
/** The action as a deck host is given it, which is what ends its holds. */
let hosted: IDeckActionHandler<any>;

beforeEach(async () => {
  vi.useFakeTimers();
  deck = await NeutralDeck.start();
  deck.car({ hybridRegenGain: 5 });
  action = new SetupHybrid(silentLogger);
  hosted = withHoldsEnded(action);
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

function keyEvent(settings: Record<string, unknown>, id = "key-1") {
  return {
    action: {
      id,
      isKey: () => true,
      isDial: () => false,
      dialCanvas: () => null,
      setTitle: async () => {},
      setImage: async () => {},
      setSettings: async () => {},
    },
    payload: { settings },
    isSuperseded: () => false,
    hasAppearanceEnded: () => false,
  } as any;
}

const HELD = [
  ["hys-boost", "setupHybridHysBoost"],
  ["hys-regen", "setupHybridHysRegen"],
] as const;

describe.each(HELD)("%s", (setting, binding) => {
  it("is held from the press to the release, however long that is", async () => {
    await hosted.onKeyDown?.(keyEvent({ setting }));
    await vi.advanceTimersByTimeAsync(20_000);

    expect(deck.hold.mock.calls.map(([id, held]) => [id, held])).toEqual([["key-1", binding]]);
    expect(deck.release).not.toHaveBeenCalled();
    expect(deck.tap).not.toHaveBeenCalled();

    await hosted.onKeyUp?.(keyEvent({ setting }));

    expect(deck.release.mock.calls).toEqual([["key-1"]]);
  });

  it("is let go when the key leaves the screen, and when the sim goes away", async () => {
    await hosted.onKeyDown?.(keyEvent({ setting }));
    await hosted.onWillDisappear?.(keyEvent({ setting }));

    expect(deck.release.mock.calls).toEqual([["key-1"]]);

    await hosted.onKeyDown?.(keyEvent({ setting }, "key-2"));
    deck.car(null);
    await vi.advanceTimersByTimeAsync(0);

    expect(deck.release.mock.calls).toEqual([["key-1"], ["key-2"]]);
  });

  it("is let go though the key's mode changed while it was held", async () => {
    await hosted.onKeyDown?.(keyEvent({ setting }));
    await hosted.onDidReceiveSettings?.(keyEvent({ setting: "mguk-regen-gain" }));
    await hosted.onKeyUp?.(keyEvent({ setting: "mguk-regen-gain" }));

    expect(deck.release.mock.calls).toEqual([["key-1"]]);
  });

  it("sounds as a hold", () => {
    deck.set({ dualPressThresholdMs: 700 });

    expect(action.keyPressShape(keyEvent({ setting }))).toEqual({ kind: "hold", thresholdMs: 700 });
  });
});

it("holds nothing for the other modes", async () => {
  for (const setting of ["hys-no-boost", "mguk-regen-gain"]) {
    await hosted.onKeyDown?.(keyEvent({ setting }));
    await hosted.onKeyUp?.(keyEvent({ setting }));

    expect(action.keyPressShape(keyEvent({ setting })), setting).toEqual({ kind: "tap" });
  }

  expect(deck.hold).not.toHaveBeenCalled();
  expect(deck.tap).toHaveBeenCalledTimes(2);
});
