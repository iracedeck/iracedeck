import { dataUriToSvg, type KeyLook } from "@iracedeck/deck-core";
import type { CarState } from "@iracedeck/sim-contract";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { setupKeyView } from "../../shared/setup-key-view.js";
import { SETUP_BRAKES, type SetupBrakesSettings } from "./setup-brakes.js";

/** What only Setup Brakes has: the ABS toggle. The rest is in `../setup-actions.test.ts`. */

describe("the ABS toggle (#827)", () => {
  const keys = setupKeyView<SetupBrakesSettings>(SETUP_BRAKES.key);
  const settings = SETUP_BRAKES.parse({ setting: "abs-toggle" });
  let deck: NeutralDeck;

  beforeEach(async () => {
    deck = await NeutralDeck.start();
  });

  afterEach(() => deck.stop());

  const draw = (car: Partial<CarState>, look: Partial<KeyLook> = {}): string =>
    dataUriToSvg(
      keys.draw(keys.view(simState({ car }), settings, undefined), settings, { bindingMissing: false, ...look }, {}),
    );

  it.each([
    [true, "ON"],
    [false, "OFF"],
    [null, "N/A"],
  ])("draws the ABS lamp over a status bar: %s is %s", (absOn, bar) => {
    const svg = draw({ absOn });

    expect(svg).toContain(`>${bar}</text>`);
    expect(svg).toContain(">ABS</text>");
  });

  it("is about whether ABS is on, not about its level", () => {
    expect(keys.view(simState({ car: { absLevel: 4 } }), settings, undefined).toggle).toBe("na");
    expect(keys.view(null, settings, undefined).toggle).toBe("na");
  });

  it("gives the border the colour of the state", () => {
    const border = { borderOverrides: { enabled: true } };

    expect(draw({ absOn: false }, border)).toContain("#e74c3c");
    expect(draw({ absOn: true }, border)).not.toContain("#e74c3c");
  });

  it("is dimmed behind the warning while its binding is missing", () => {
    expect(draw({ absOn: true })).not.toContain("<polygon");
    expect(draw({ absOn: true }, { bindingMissing: true })).toContain("<polygon");
  });

  it("promises on the dial what the gesture will do", () => {
    const { outcome } = SETUP_BRAKES.dial.gestures["toggle-abs"];

    expect(outcome?.(simState({ car: { absOn: true } }), "brake-bias")).toEqual({ text: "ABS OFF" });
    expect(outcome?.(simState({ car: { absOn: false } }), "brake-bias")).toEqual({ text: "ABS ON" });
    expect(outcome?.(simState({}), "brake-bias")).toBeNull();
  });
});
