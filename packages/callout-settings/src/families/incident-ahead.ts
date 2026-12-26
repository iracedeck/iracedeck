import { defineCalloutFamily } from "../define.js";

export const INCIDENT_AHEAD_CALLOUTS = defineCalloutFamily({
  id: "incident-ahead",
  callouts: {
    /** Opt-in for the warning about a stopped or crashed car on the road ahead (issue #1979). */
    "incident-ahead": { key: "calloutEnabledIncidentAhead", label: "Incident ahead" },
  },
});
