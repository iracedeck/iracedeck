import { defineCalloutFamily } from "../define.js";

export const RACE_LAPS_LEFT_CALLOUTS = defineCalloutFamily({
  id: "race-laps-left",
  callouts: {
    /**
     * Per-mark opt-ins for the laps-to-go calls (issue #1975), one for each of
     * `RACE_LAPS_REMAINING_MARKS`. The defaults are not uniform: 10 and 5 ship
     * ON, the pair the retired `calloutEnabledFlagTenToGo` /
     * `calloutEnabledFlagFiveToGo` carried, and the rest OFF.
     */
    "laps-left-400": { key: "calloutEnabledRaceLapsLeft400", label: "400 laps to go", default: false },
    "laps-left-300": { key: "calloutEnabledRaceLapsLeft300", label: "300 laps to go", default: false },
    "laps-left-200": { key: "calloutEnabledRaceLapsLeft200", label: "200 laps to go", default: false },
    "laps-left-100": { key: "calloutEnabledRaceLapsLeft100", label: "100 laps to go", default: false },
    "laps-left-50": { key: "calloutEnabledRaceLapsLeft50", label: "50 laps to go", default: false },
    "laps-left-25": { key: "calloutEnabledRaceLapsLeft25", label: "25 laps to go", default: false },
    "laps-left-20": { key: "calloutEnabledRaceLapsLeft20", label: "20 laps to go", default: false },
    "laps-left-15": { key: "calloutEnabledRaceLapsLeft15", label: "15 laps to go", default: false },
    "laps-left-10": { key: "calloutEnabledRaceLapsLeft10", label: "10 laps to go" },
    "laps-left-5": { key: "calloutEnabledRaceLapsLeft5", label: "5 laps to go" },
    "laps-left-3": { key: "calloutEnabledRaceLapsLeft3", label: "3 laps to go", default: false },
    "laps-left-2": { key: "calloutEnabledRaceLapsLeft2", label: "2 laps to go", default: false },
  },
});
