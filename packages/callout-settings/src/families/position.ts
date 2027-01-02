import { defineCalloutFamily } from "../define.js";

export const POSITION_CALLOUTS = defineCalloutFamily({
  id: "position",
  callouts: {
    /**
     * Opt-in for the position-change callout (issues #566 + #569). One boolean
     * for the family — the engineer announces the driver's current position
     * after a qualifying or race lap whose effective position changed. In
     * qualifying the engineer also speaks a status line when position holds on
     * a non-PB lap and a dedicated pole call on an improvement to P1; in race
     * only real changes fire, because the every-3-laps race-status callout
     * (`calloutEnabledRaceStatus`) owns hold-position updates. Practice /
     * test sessions stay silent. Defaults `true`; the user can silence it
     * mid-session and the change takes effect on the next lap completion
     * without cutting an in-flight clip. Canonical id↔key mapping in this family.
     */
    change: { key: "calloutEnabledPositionChange", label: "Position changed" },
    /**
     * Opt-in for the places-gained-or-lost-in-the-pits line (issue #1756): about
     * ten seconds after the player rejoins the circuit from a stop or a
     * drive-through, the engineer says it cost or gained places, then the
     * current position. Races only. A visit that
     * changed nothing is said only when that is certain (issue #2027).
     * Ships on (no `default`). Switching it off silences the line only: the
     * translator still holds the overtake calls through the visit, so its places
     * are never announced as overtakes.
     */
    "pit-visit": { key: "calloutEnabledPositionPitVisit", label: "Places gained or lost in the pits" },
  },
});
