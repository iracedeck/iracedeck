/**
 * What the Race Engineer's test mode (issue #2200) is HEARD to do: a call the
 * user switched off is spoken while test mode is on, and is silent again once it
 * is off, with the switch itself never written. On the harness's whole stack
 * (`heard-rig.test-util.ts`), so it holds the lookup, the wiring and the
 * catalog's gate together.
 */
import { getGlobalSettings, isCalloutChosen, setCalloutEnabled, updateGlobalSettings } from "@iracedeck/settings";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useHeardRig } from "./heard-rig.test-util.js";

const KEY = "calloutEnabledTrafficRejoin";
const BUTTON = "traffic-rejoin-right-behind";

describe("what test mode is heard to do (issue #2200)", () => {
  const { boot, press, heardAndCleared } = useHeardRig([]);

  let seeded: boolean;

  beforeEach(() => {
    seeded = isCalloutChosen(KEY);
  });

  afterEach(() => {
    setCalloutEnabled(KEY, seeded);
    updateGlobalSettings({ raceEngineerCalloutTestMode: false });
  });

  it("speaks a call that is switched off, and only while it is on", () => {
    boot("race");
    setCalloutEnabled(KEY, false);

    press(BUTTON);
    expect(heardAndCleared()).toEqual([]);

    updateGlobalSettings({ raceEngineerCalloutTestMode: true });
    press(BUTTON);
    expect(heardAndCleared()[0]).toBe("traffic/rejoin-right-behind");

    updateGlobalSettings({ raceEngineerCalloutTestMode: false });
    press(BUTTON);
    expect(heardAndCleared()).toEqual([]);
    expect(getGlobalSettings()[KEY]).toBe(false);
  });
});
