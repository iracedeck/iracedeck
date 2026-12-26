import { defineCalloutFamily } from "../define.js";

export const FASTER_CLASS_CALLOUTS = defineCalloutFamily({
  id: "faster-class",
  callouts: {
    /**
     * A faster class coming up behind (issue #1119): the notice at the
     * `fasterClassNoticeSeconds` window and the follow-up at about three
     * seconds, one opt-in for both. Under the Traffic heading with the
     * pit-exit call: both are about cars on the road, not rivals. Silent in a
     * single-class session without a setting.
     */
    approaching: { key: "calloutEnabledFasterClassApproaching", label: "Faster class approaching" },
  },
});
