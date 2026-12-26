import { defineCalloutFamily } from "../define.js";

export const RACE_TIME_LEFT_CALLOUTS = defineCalloutFamily({
  id: "race-time-left",
  callouts: {
    /**
     * Opt-ins for the time-remaining calls (issue #1976), over the marks of
     * `RACE_TIME_REMAINING_MARKS`: one for all the full hours, which are a
     * uniform set nobody picks from one by one, and one for each minute mark.
     */
    "time-left-hourly": {
      key: "calloutEnabledRaceTimeLeftHourly",
      label: "Every full hour to go",
    },
    "time-left-50": { key: "calloutEnabledRaceTimeLeft50", label: "50 minutes to go", default: false },
    "time-left-40": { key: "calloutEnabledRaceTimeLeft40", label: "40 minutes to go", default: false },
    "time-left-30": { key: "calloutEnabledRaceTimeLeft30", label: "30 minutes to go" },
    "time-left-20": { key: "calloutEnabledRaceTimeLeft20", label: "20 minutes to go", default: false },
    "time-left-15": { key: "calloutEnabledRaceTimeLeft15", label: "15 minutes to go", default: false },
    "time-left-10": { key: "calloutEnabledRaceTimeLeft10", label: "10 minutes to go" },
    "time-left-5": { key: "calloutEnabledRaceTimeLeft5", label: "5 minutes to go" },
  },
});
