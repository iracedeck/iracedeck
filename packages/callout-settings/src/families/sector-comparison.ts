import { defineCalloutFamily } from "../define.js";

export const SECTOR_COMPARISON_CALLOUTS = defineCalloutFamily({
  id: "sector-comparison",
  callouts: {
    /**
     * Opt-ins for the sector comparison (issues #1572, #2251): at the
     * player's line in a race, how their pace compares with the class leader,
     * the car ahead and the car behind. One per car, so each can be silenced
     * alone, and a neighbour's covers both of its lines (the pace over a lap,
     * and the one sector to attack or defend within 3 seconds); all three
     * ship on. Rendered under Gaps, beside the gap calls about the same
     * neighbours.
     */
    leader: { key: "calloutEnabledSectorComparisonLeader", label: "Pace against the class leader" },
    ahead: { key: "calloutEnabledSectorComparisonAhead", label: "Pace against the car ahead" },
    behind: { key: "calloutEnabledSectorComparisonBehind", label: "Pace against the car behind" },
  },
});
