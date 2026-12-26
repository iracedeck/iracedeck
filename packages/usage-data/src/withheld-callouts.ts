/**
 * The callouts the daily summary never counts (#1883, decision 2): every one an
 * incident or the player's own pit stop triggers.
 *
 * The session note says roughly how many stops and incidents a race had, and
 * has no id. The summary has one. Counting these callouts there would give a
 * day with one race nearly the same numbers twice, so the two could be matched,
 * and with them the install's tracks and cars, which is what keeping the
 * reports apart exists to prevent. They are left out entirely: as `other` their
 * total would stand there alone, since nothing else normally lands in it.
 *
 * `plugin-runtime`'s `withheld-callouts.test.ts` holds this list to the
 * registered catalog: a contract on a pit, tire, limiter or incident event
 * fails there until it is named here, or there as one that may be counted.
 */
export const WITHHELD_CALLOUTS: ReadonlySet<string> = new Set([
  // Incidents.
  "pit-crew.incident-collision-car",
  "pit-crew.incident-collision-world",
  "pit-crew.incident-contact-car",
  "pit-crew.incident-contact-world",
  "pit-crew.incident-off-track",
  "pit-crew.incident-out-of-control",
  "pit-crew.qualifying-invalidation-lap-invalidated",
  // Coming in, on pit road and going out.
  "pit-crew.no-limiter-entry",
  "pit-crew.no-limiter-speeding",
  "pit-crew.limiter-dropped",
  "pit-crew.limiter-missing",
  "pit-crew.limiter-on-track",
  "pit-crew.limiter-speeding",
  "pit-crew.pit-box-five",
  "pit-crew.pit-box-four",
  "pit-crew.pit-box-three",
  "pit-crew.pit-box-two",
  "pit-crew.pit-box-one",
  "pit-crew.pit-box-pit-now",
  "pit-crew.traffic-pit-exit-clear",
  "pit-crew.traffic-pit-exit-merge",
  "pit-crew.traffic-pit-exit-traffic",
  // The stop itself, and what is said of it afterwards.
  "pit-crew.pit-readback-entry",
  "pit-crew.pit-readback-exit",
  "pit-crew.pit-status-bad-angle",
  "pit-crew.pit-status-bad-angle-repeat",
  "pit-crew.pit-status-cant-fix-that",
  "pit-crew.pit-status-complete",
  "pit-crew.pit-status-in-progress",
  "pit-crew.pit-status-nothing-to-do",
  "pit-crew.pit-status-too-far-back",
  "pit-crew.pit-status-too-far-back-repeat",
  "pit-crew.pit-status-too-far-forward",
  "pit-crew.pit-status-too-far-forward-repeat",
  "pit-crew.pit-status-too-far-left",
  "pit-crew.pit-status-too-far-left-repeat",
  "pit-crew.pit-status-too-far-right",
  "pit-crew.pit-status-too-far-right-repeat",
  "pit-crew.position-pit-visit",
  "pit-crew.tire-wear-report",
]);
