import { defineCalloutFamily } from "../define.js";

export const CLOSING_CAR_CALLOUTS = defineCalloutFamily({
  id: "closing-car",
  callouts: {
    /**
     * The license and safety rating of a car coming within two seconds in a
     * race (issue #1199), one opt-in per band: 2.50 and above, and below.
     */
    readout: { key: "calloutEnabledClosingCarReadout", label: "Safety rating readout" },
    warning: { key: "calloutEnabledClosingCarWarning", label: "Low safety rating warning" },
    /** A clause at the end of either line, not a line of its own. */
    irating: { key: "calloutEnabledClosingCarIrating", label: "Add the driver's iRating" },
  },
});
