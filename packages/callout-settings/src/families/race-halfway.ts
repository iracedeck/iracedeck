import { defineCalloutFamily } from "../define.js";

export const RACE_HALFWAY_CALLOUTS = defineCalloutFamily({
  id: "race-halfway",
  callouts: {
    /**
     * Opt-in for the halfway call (issue #1977). While it is on, a laps- or
     * time-to-go mark that falls on the race's midpoint stays quiet, since this
     * call says the same number; while it is off, the mark is called.
     */
    "race-halfway": { key: "calloutEnabledRaceHalfway", label: "Halfway through the race" },
  },
});
