import { defineCalloutFamily } from "../define.js";

export const FASTER_CLASS_CALLOUTS = defineCalloutFamily({
  id: "faster-class",
  callouts: {
    /**
     * A faster class coming up behind (issue #1119): every call about such a
     * car, from the `fasterClassNoticeSeconds` before it is right behind until it
     * is there, on one opt-in. Under the Traffic heading with the pit-exit call:
     * both are about cars on the road, not rivals. Silent in a single-class
     * session without a setting.
     */
    approaching: { key: "calloutEnabledFasterClassApproaching", label: "Faster class approaching" },
  },
});
