import { defineCalloutFamily } from "../define.js";

export const OVERTAKE_CALLOUTS = defineCalloutFamily({
  id: "overtake",
  callouts: {
    /**
     * Opt-ins for the overtake gain / loss callouts (issue #574). Two booleans
     * — independently toggleable so a driver who wants congratulations but not
     * chastisement (or vice versa) gets per-direction control. The engineer
     * fires mid-race when the driver gains a position ("Nice pass. That puts
     * us to P[n].") or loses one ("Come on, [name]. Don't give up positions
     * like that. We're now in P[n]."), and the gain side has a dedicated
     * "we're now leading race" line when the pass takes the player to P1.
     * Both default `true`. Canonical id↔key mapping in this family.
     */
    gained: { key: "calloutEnabledOvertakeGained", label: "Gained position" },
    lost: { key: "calloutEnabledOvertakeLost", label: "Lost position" },
    /**
     * Places gained on cars in their box or the pit lane (issue #943): one
     * line per pass of the pits, once the player is past the pit lane,
     * followed by the live position. Such a gain is never an
     * `overtake.completed`, so with this off it is silent, never a "Nice
     * pass.". Ships on, like all new Race Engineer functionality.
     */
    "pitted-cars": { key: "calloutEnabledOvertakePittedCars", label: "Gained on cars in the pits" },
    /**
     * The next car ahead after a pass, when it is less than three seconds away:
     * "Sam ahead." (issue #2239). Works without `gained`, and the other way round.
     */
    "next-ahead": { key: "calloutEnabledOvertakeNextAhead", label: "Car ahead after a pass" },
  },
});
