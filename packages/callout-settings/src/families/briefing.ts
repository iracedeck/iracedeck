import { defineCalloutFamily } from "../define.js";

export const BRIEFING_CALLOUTS = defineCalloutFamily({
  id: "briefing",
  callouts: {
    /** The briefing on the cars one place ahead and behind in class (issue #1117), one opt-in per side. */
    ahead: { key: "calloutEnabledBriefingAhead", label: "Car ahead" },
    behind: { key: "calloutEnabledBriefingBehind", label: "Car behind" },
  },
});
