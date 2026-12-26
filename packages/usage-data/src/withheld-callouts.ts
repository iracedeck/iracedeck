/**
 * What the daily summary never counts (#1883, decision 2): every callout the
 * player's own incident or pit stop causes, directly or by re-arming it, and
 * the names of the events behind them.
 *
 * The session note says roughly how many stops and incidents a race had, and
 * has no id. The summary has one. Counting these callouts there would give a
 * day with one race nearly the same numbers twice, so the two could be matched,
 * and with them the install's tracks and cars, which is what keeping the
 * reports apart exists to prevent. They are left out entirely: as `other` their
 * total would stand there alone, since nothing else normally lands in it.
 *
 * `plugin-runtime`'s `withheld-callouts.test.ts` holds both lists to the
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

/**
 * The events a withheld callout or the session note is made from. An error a
 * handler throws on one is counted without the event's name: a handler that
 * always throws would otherwise report the exact number of incidents or stops.
 */
export const WITHHELD_EVENTS: ReadonlySet<string> = new Set([
  "damage.repairNeeded.raised",
  "flag.black.raised",
  "flag.disqualify.raised",
  "flag.dq-scoring-invalid.raised",
  "flag.furled.cleared",
  "flag.furled.raised",
  "flag.meatball.raised",
  "fuel.lapsLeft.crossed",
  "fuel.lapsLeft.raceCovered",
  "incident.occurred",
  "incident.scored",
  "limiter.dropped",
  "limiter.missing",
  "limiter.speeding",
  "pitBox.countdown",
  "pitLane.approaching",
  "pitLane.entered",
  "pitLane.exited",
  "pitService.autoFuelSwitched",
  "pitService.positioningRepeat",
  "pitService.readbackRequested",
  "pitService.statusChanged",
  "pitService.stopEmpty",
  "pitStop.completed",
  "position.pitVisitSettled",
  "tireWear.reported",
  "traffic.pitExit",
  "traffic.pitExitMerge",
  "traffic.rejoin",
]);
