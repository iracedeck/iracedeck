import { defineCalloutFamily } from "../define.js";

export const RACE_START_CALLOUTS = defineCalloutFamily({
  id: "race-start",
  callouts: {
    /**
     * Opt-in for the race-start greeting + qualifying-position readout (issue
     * #568). One boolean for the family — the engineer fires ~3 s after the
     * iRacing session changes to a race session (even if the driver is still
     * in pit/garage), greets the driver by name, reports the grid position,
     * and reads the track + air temperature + wetness brief. **Replaces** the
     * session-start callout in race sessions so there is no double-greeting.
     * Defaults `true` so a fresh install hears it; the user can silence it
     * from the PI mid-session and the change takes effect on the next
     * `session.changed` without cutting an in-flight clip. Canonical id↔key
     * mapping in this family.
     */
    "race-start": { key: "calloutEnabledRaceStart", label: "Race start" },
    /**
     * Opt-in for the start review (epic #623, issue #1925): part way round the
     * first lap, once the start has settled, one graded line on how many
     * places the start won or lost and the position now. Ships on, like every
     * new Race Engineer call. Switched off, the translator still publishes
     * `position.startSettled`; only the line is silent, so a toggle mid-race
     * takes effect at the next start.
     */
    "start-review": {
      key: "calloutEnabledRaceStartReview",
      label: "Start review",
      description:
        "Part way round the first lap, the engineer tells you how many places the start won or lost and where you are now.",
    },
  },
});
