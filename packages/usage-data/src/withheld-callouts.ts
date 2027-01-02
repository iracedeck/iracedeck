/**
 * The callouts the daily summary never counts (#1883, decision 2): every one the
 * player's own incident or pit stop causes, directly or by re-arming it, and
 * every one that says how long the race was.
 *
 * The session note says roughly how many stops and incidents a race had, and
 * has no id. The summary has one. Counting these callouts there would give a
 * day with one race nearly the same numbers twice, so the two could be matched,
 * and with them the install's tracks and cars, which is what keeping the
 * reports apart exists to prevent. They are left out entirely: as `other` their
 * total would stand there alone, since nothing else normally lands in it.
 *
 * The laps and time to go are left out for the other thing both reports share,
 * the scheduled length. The summary keeps it to a bucket (#1814, §1), while the
 * marks heard in a race would say it far finer: 23 hourly ones are a 24-hour
 * race, and the first lap mark is most of a lap limit the summary never names.
 *
 * `iracing-runtime`'s `withheld-callouts.test.ts` holds this list to the
 * registered catalog: every contract is either named here, or on an event named
 * there as one whose callouts may be counted, with the reason.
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
  // What an incident brings: damage, a penalty, a car standing beside the track.
  "pit-crew.damage-repair-needed",
  "pit-crew.flag-black",
  "pit-crew.flag-disqualify",
  "pit-crew.flag-dq-scoring-invalid",
  "pit-crew.flag-furled",
  "pit-crew.flag-furled-cleared",
  "pit-crew.flag-meatball",
  "pit-crew.traffic-rejoin-near-first",
  "pit-crew.traffic-rejoin-near-update",
  "pit-crew.traffic-rejoin-pack",
  "pit-crew.traffic-rejoin-right-behind",
  // Spoken once a stint and armed again by refuelling, so they number the stops.
  "pit-crew.fuel-laps-left-1",
  "pit-crew.fuel-laps-left-2",
  "pit-crew.fuel-laps-left-3",
  "pit-crew.fuel-laps-left-4",
  "pit-crew.fuel-laps-left-5",
  "pit-crew.fuel-laps-left-6",
  "pit-crew.fuel-laps-left-7",
  "pit-crew.fuel-laps-left-8",
  "pit-crew.fuel-laps-left-9",
  "pit-crew.fuel-laps-left-10",
  "pit-crew.fuel-laps-left-box",
  "pit-crew.fuel-laps-left-race-covered",
  // The sim makes this switch by itself on the way in to a stop (#1869).
  "pit-crew.auto-fuel-off-no-refuel",
  "pit-crew.auto-fuel-off-refuel",
  "pit-crew.auto-fuel-on-no-refuel",
  "pit-crew.auto-fuel-on-refuel",
  // Coming in, on pit road and going out.
  "pit-crew.no-limiter-entry",
  "pit-crew.no-limiter-speeding",
  "pit-crew.limiter-dropped",
  "pit-crew.limiter-entry",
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
  // How long the race was, finer than the length bucket the summary gives.
  "pit-crew.race-laps-left-400",
  "pit-crew.race-laps-left-300",
  "pit-crew.race-laps-left-200",
  "pit-crew.race-laps-left-100",
  "pit-crew.race-laps-left-50",
  "pit-crew.race-laps-left-25",
  "pit-crew.race-laps-left-20",
  "pit-crew.race-laps-left-15",
  "pit-crew.race-laps-left-10",
  "pit-crew.race-laps-left-5",
  "pit-crew.race-laps-left-3",
  "pit-crew.race-laps-left-2",
  "pit-crew.race-time-left-hourly",
  "pit-crew.race-time-left-50",
  "pit-crew.race-time-left-40",
  "pit-crew.race-time-left-30",
  "pit-crew.race-time-left-20",
  "pit-crew.race-time-left-15",
  "pit-crew.race-time-left-10",
  "pit-crew.race-time-left-5",
]);
