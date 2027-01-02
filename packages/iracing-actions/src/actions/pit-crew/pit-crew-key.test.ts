/**
 * Pit Crew's keys on the real deck-core and the real settings: what is on
 * screen follows the plugin-wide settings, and the radio check follows the sim.
 * What the check plays is in `pit-crew-radio-check.test.ts`; what a press toggles
 * and what each key looks like is in `pit-crew.test.ts`.
 */
import { _resetAudio } from "@iracedeck/audio-service";
import { silentLogger } from "@iracedeck/logger";
import { getGlobalSettings } from "@iracedeck/settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetFeatureGateSync } from "../../audio/feature-gates.js";
import { eventOf, keyContext, lastImage, textsOf } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { initializeSilentAudio } from "../../shared/silent-audio.test-support.js";
import { _setLastTelemetryConnectedForTests, PitCrew } from "./pit-crew.js";

const TRACK_CALLS = { mode: "corner-names" };
const CORNERS = "calloutEnabledCornerNames";
const SECTORS = "calloutEnabledSectorStarts";

let deck: NeutralDeck;
let action: PitCrew;

beforeEach(async () => {
  _setLastTelemetryConnectedForTests(null);
  _resetFeatureGateSync();
  deck = await NeutralDeck.start();
  initializeSilentAudio();
  action = new PitCrew(silentLogger);
});

afterEach(() => {
  deck.stop();
  _resetAudio();
});

async function shown(id: string, settings: Record<string, unknown>) {
  const key = keyContext(id);

  await action.onWillAppear(eventOf(key, settings));

  return key;
}

describe("what a key shows", () => {
  it("is drawn for new settings", async () => {
    const key = await shown("key", TRACK_CALLS);

    await action.onDidReceiveSettings(eventOf(key, { mode: "radar-volume", titleOverrides: { titleText: "MINE" } }));

    expect(textsOf(lastImage(key))).toEqual(["MINE"]);
  });

  it("follows a press on another key", async () => {
    deck.set({ radarVolume: 40 });
    const up = await shown("up", { mode: "radar-volume", direction: "up" });
    const down = await shown("down", { mode: "radar-volume", direction: "down" });

    await action.onKeyDown(eventOf(up, { mode: "radar-volume", direction: "up" }));

    expect(getGlobalSettings()).toMatchObject({ radarVolume: 45 });
    await vi.waitFor(() => {
      expect(textsOf(lastImage(up))).toContain("45%");
      expect(textsOf(lastImage(down))).toContain("45%");
    });
  });

  it("follows a call switched off in the Settings window (#1699)", async () => {
    deck.set({ [CORNERS]: true, [SECTORS]: true });
    const key = await shown("key", TRACK_CALLS);

    expect(textsOf(lastImage(key))).toEqual(["ON"]);

    deck.set({ [SECTORS]: false });

    await vi.waitFor(() => expect(textsOf(lastImage(key))).toEqual(["CORNER", "SECTOR"]));
  });
});

describe("the radio check (#554)", () => {
  const checks = (): number =>
    vi.mocked(action["logger"].debug).mock.calls.filter(([line]) => String(line).startsWith("Radio check skipped"))
      .length;

  beforeEach(() => {
    // No voice pack is installed, so the check says why it is silent.
    action["logger"] = { ...silentLogger, debug: vi.fn() };
    deck.set({ pitCrewRaceEngineerEnabled: true });
  });

  it("is made once per connection, however many keys see the sim", async () => {
    await shown("one", {});
    await shown("two", { mode: "radar" });
    expect(checks()).toBe(0);

    deck.car({});
    deck.car({ gear: 1 });
    expect(checks()).toBe(1);

    deck.car(null);
    deck.car({});
    expect(checks()).toBe(2);
  });

  it("is made for a sim that was there before the key", async () => {
    deck.car({});

    await shown("one", {});

    expect(checks()).toBe(1);
  });

  it("ends with the last key", async () => {
    const key = await shown("one", {});

    await action.onWillDisappear(eventOf(key, {}));
    deck.car({});

    expect(checks()).toBe(0);
    expect(deck.listenerCount()).toBe(0);
  });
});
