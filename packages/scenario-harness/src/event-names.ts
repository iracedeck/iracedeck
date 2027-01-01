/**
 * Runtime list of every `SimEventName` plus a representative payload
 * template for each. Drives the harness UI's "raw event injector"
 * dropdown and pre-fills the JSON editor with a sensible starting point.
 *
 * Maintenance: when a new event lands in `@iracedeck/event-bus`'s
 * `SimEventMap`, add an entry here. The compile-time type check at the
 * bottom of this file fails if a name is missing or extra, so this list
 * cannot drift silently.
 */
import { OpponentPenaltyFlag } from "@iracedeck/event-bus";
import type { SimEventMap, SimEventName, TireWearReport } from "@iracedeck/event-bus";

/** The `pitLane.landmarkLearned` payload, read off the catalog (issue #1112). */
type PitLaneLandmarkLearnedData = SimEventMap["pitLane.landmarkLearned"]["data"];

/**
 * A tire-wear report as `tireWear.reported` carries it (issue #1108): each zone
 * in percent, the lowest zone as the tire's tread, and the most-worn tire and
 * zone. A longer stint than the captured stop the scenario shortcuts replay, so
 * every number differs and the heaviest spot is not the tie-break's first pick.
 * Shared by the raw-event template below and the "Report after a stop" shortcut.
 */
export const TIRE_WEAR_REPORT_EXAMPLE: TireWearReport = {
  corners: {
    lf: { inside: 89.2, middle: 90.4, outside: 91.1, tread: 89.2, zone: "inside" },
    rf: { inside: 90.6, middle: 91.3, outside: 92.8, tread: 90.6, zone: "inside" },
    lr: { inside: 87.9, middle: 87.4, outside: 88.6, tread: 87.4, zone: "middle" },
    rr: { inside: 85.3, middle: 86.1, outside: 88.0, tread: 85.3, zone: "inside" },
  },
  heaviest: { corner: "rr", zone: "inside" },
};

/**
 * Appended to the injector description of every event whose callouts check the
 * overtake gate (#1349): the harness runs the plugins' own wiring, so that gate
 * reads live telemetry, and on the mock's boot telemetry it refuses every fire.
 * The injector publishes exactly what it is given, so it says so instead of
 * arranging the telemetry itself; the shortcuts for these events do arrange it.
 * `overtake-gate-shortcuts.test.ts` derives which templates must carry it.
 */
export const OVERTAKE_GATE_NOTE =
  "Its callouts check the overtake gate, which refuses on the mock's boot telemetry: connect the mock SDK and apply " +
  "the hot-lap telemetry preset (on track, at racing speed, off pit road, nobody alongside) before firing, or the " +
  "line is silent for the wrong reason. The Overtakes, Gaps and Closing Car shortcuts arrange this themselves.";

/**
 * Appended to the injector description of the three events the rolling-start
 * formation calls ride (#1167). Each of those calls asks the translator at
 * speak time whether a formation is running, and a published event opens
 * none — so injected on its own the event reaches the bus, shows in the log,
 * and plays nothing. The injector publishes exactly what it is given, so it
 * says so; the shortcuts for these events put a formation in front of the
 * translator themselves. `rolling-start-shortcuts.test.ts` pins which
 * templates carry it, and `rolling-start-heard.test.ts` the silence itself.
 */
export const FORMATION_GATE_NOTE =
  "Its callout speaks only while the translator holds a rolling-start formation, and publishing the event opens " +
  "none: fired on its own it reaches the bus and plays nothing. Fire it while Rolling Start → Formation (oval, two " +
  "laps) is running, between the pace car pulling away and the green being held, or use the Rolling Start shortcuts " +
  "and Flags → One Lap to Green, which put a formation in front of the translator themselves.";

/**
 * Appended to the injector description of the two catch-up events (#1168),
 * for the reason {@link FORMATION_GATE_NOTE} is: both callouts ask the
 * translator at speak time whether the gap to the car ahead is still open
 * under a caution, and a published event makes nothing true. Pinned by
 * `caution-catch-up-shortcut.test.ts`; the silence by `caution-catch-up-heard.test.ts`.
 */
export const CATCH_UP_GATE_NOTE =
  "Its callout speaks only while the translator judges your gap to the car ahead open under a full-course caution, " +
  "and publishing the event opens none: fired on its own it reaches the bus and plays nothing. Use Flags → Caution " +
  "→ catch-up, which drives the caution and opens the gap through the translator.";

/**
 * Appended to the injector description of the two fuel events (#1702): their
 * callouts are heard per kind of session, which the Race Engineer reads from
 * the translator, so injected with no session preset applied, or with the
 * mock SDK disconnected, they reach the bus and play nothing. Pinned by
 * `fuel-countdown-shortcuts.test.ts`; the silence by `fuel-countdown-heard.test.ts`.
 */
export const FUEL_SESSION_GATE_NOTE =
  'Heard only in a session the Race Engineer can classify, with that kind\'s "Fuel countdown: speak in …" toggle ' +
  "on: apply a session preset and connect the mock SDK first, or it reaches the bus and plays nothing.";

export type EventTemplate = {
  name: SimEventName;
  description: string;
  /** Default payload — what `data` should look like in `bus.publish`. */
  data: Record<string, unknown>;
};

export const EVENT_TEMPLATES = [
  // ── Pit lane / stall ──
  { name: "pitLane.approaching", description: "Approaching pit entry", data: {} },
  {
    name: "pitLane.entryAbandoned",
    description:
      "Stayed out after a called pit entry (issue #2034) — ends the limiter reminder and the entry readback while they wait or are being spoken; says nothing of its own",
    data: {},
  },
  { name: "pitLane.entered", description: "Crossed onto pit road", data: {} },
  { name: "pitLane.exited", description: "Left pit road", data: {} },
  {
    name: "pitLane.landmarkLearned",
    description:
      "The translator accepted a pit-lane landmark edge from a car (issue #1112) — the landmark store folds the sample; no callout",
    // Checked against the catalog: this payload is a contract the store folds.
    data: {
      track: {
        sim: "iracing",
        trackId: 324,
        trackName: "tsukuba 2kfull",
        trackConfigName: "2000 Full",
        trackVersion: "2025.09.30.01",
        trackLength: "2.05 km",
        trackLengthM: 2050,
      },
      landmark: "pitRoadEnd",
      sample: { pct: 0.0634, estTime: 4.27, carClassId: 0, key: "0:0:7:pitRoadEnd:3", at: 1794225600000 },
      summary: { pct: 0.0631, estTimeByClass: { "0": 4.25 }, samples: 3, published: true },
    } satisfies PitLaneLandmarkLearnedData,
  },
  {
    name: "pitLane.zoneClipped",
    description:
      "A car drove through the pit approach zone, back onto the track, and stayed out of the pits (issue #2067) — the track store keeps it, so the next visit knows the racing line runs through the zone; no callout",
    data: {
      track: {
        sim: "iracing",
        trackId: 324,
        trackName: "tsukuba 2kfull",
        trackConfigName: "2000 Full",
        trackVersion: "2025.09.30.01",
        trackLength: "2.05 km",
        trackLengthM: 2050,
      },
      clip: { by: "player", subSessionId: 0, sessionNum: 0, carIdx: 7, lap: 3, at: "2026-12-27T10:04:11.512Z" },
    } satisfies SimEventMap["pitLane.zoneClipped"]["data"],
  },
  { name: "pitStall.entered", description: "Stopped in your pit stall", data: {} },
  { name: "pitStall.departed", description: "Left pit stall", data: {} },
  {
    name: "traffic.rejoin",
    description:
      "Stopped on track, which band the nearest coming car is in, only while one is under 10 s away (issue #1113, warnings only since 2026-11-20) — verdict: rightBehind (under 2 s) / near (2–9 s, with seconds, and first: true for the car-coming line, false for a later count) / pack (a group, the nearest under 10 s)",
    data: { verdict: "near", seconds: 6, first: true } satisfies SimEventMap["traffic.rejoin"]["data"],
  },
  {
    name: "traffic.rejoinTowed",
    description:
      "Towed or reset to the pits (or out of the car) during a stop on track (issue #1113, amended 2026-11-20) — cuts a rejoin line playing and drops one waiting; empty payload",
    data: {} satisfies SimEventMap["traffic.rejoinTowed"]["data"],
  },
  {
    name: "classNeighbor.offered",
    description:
      "The car one place ahead or behind in class, offered in a race when it has settled there and again on every lap (issue #1117). reason: new (just became the neighbor) or lap; lapsCompleted: counts the laps to the next briefing, and the harness raises it by twenty on every publish, so each press is due; driver: its license, safety rating in hundredths and iRating, or null; gapSeconds and trend: null when unknown. " +
      OVERTAKE_GATE_NOTE,
    data: {
      side: "ahead",
      carIdx: 14,
      reason: "lap",
      lapsCompleted: 5,
      driver: { licenseClass: "b", safetyRatingHundredths: 320, irating: 1500 },
      driverFirstName: null,
      approachId: null,
      gapSeconds: 2.4,
      trend: "closing",
    } satisfies SimEventMap["classNeighbor.offered"]["data"],
  },
  {
    name: "closingCar.entered",
    description:
      "The nearest car ahead or behind on the road is within four seconds in a race (issue #1199), repeated every five seconds while it stays. driver: its license, safety rating in hundredths and iRating, or null when unknown; approachId: the harness stamps a new one on every publish, so each press is a new approach. " +
      OVERTAKE_GATE_NOTE,
    data: {
      side: "behind",
      carIdx: 12,
      approachId: 1,
      isOwnClass: true,
      classPace: "same",
      isClosing: true,
      driver: { licenseClass: "b", safetyRatingHundredths: 310, irating: 4400 },
      gapSeconds: 1.8,
    } satisfies SimEventMap["closingCar.entered"]["data"],
  },
  {
    name: "traffic.fasterClassClosing",
    description:
      "A car of a faster class is coming up behind (issue #1119). call: first (it is coming), update (fewer cars in between) or last (about to be there); arrivalSeconds: until it is with you; carsBetween: how many cars are on the road in between; followers: the cars arriving with it, which make it a group; firstCallId: which first call an update belongs to, silent unless that one was spoken",
    data: {
      carIdx: 7,
      call: "first",
      arrivalSeconds: 20,
      carsBetween: 2,
      followers: [],
      firstCallId: 1,
    } satisfies SimEventMap["traffic.fasterClassClosing"]["data"],
  },
  {
    name: "incidentAhead.raised",
    description:
      "A car has stopped or crashed on the road ahead (issue #1978): the first car you reach, how many are there, " +
      "how far ahead, the corners in between and the corner it is in (null without corner data); " +
      "trigger: crash (within your range) / entered-range (you came up to it)",
    data: {
      carIdx: 12,
      carCount: 2,
      distanceMeters: 640,
      cornersAhead: 1,
      corner: { name: "Eau Rouge", slug: "eau-rouge", startPct: 0.15 },
      trigger: "crash",
    },
  },
  {
    name: "traffic.pitExitApproaching",
    description:
      "Seven seconds short of the end of pit road on the way out of the pits, or past it already (issue #1999) — once per exit; routine Race Engineer lines wait from here until traffic.pitExitEnded, 20 s at most; no callout; empty payload",
    data: {} satisfies SimEventMap["traffic.pitExitApproaching"]["data"],
  },
  {
    name: "traffic.pitExit",
    description:
      'Leaving the pits, whether a car reaches the exit blend when you do (issue #1113) — first 3 s short of the end of pit road, or as you leave a stall nearer the end than that (or past it already when the landmarks arrive late); again only when a different verdict holds for two evaluations in a row before the end of the blend, and never after the merge warning ("Watch for cars.", traffic.pitExitMerge) — verdict: clear / traffic; seconds: the nearest car\'s arrival relative to yours (negative before), not spoken',
    data: { verdict: "traffic", seconds: 1.5 } satisfies SimEventMap["traffic.pitExit"]["data"],
  },
  {
    name: "traffic.pitExitMerge",
    description:
      "In the pit exit lane, a timed car reaches the exit blend within the merge threshold of you (issue #1113, amended 2026-11-20) — once per exit; seconds: that car's arrival relative to yours (negative before), not spoken",
    data: { seconds: 0.8 } satisfies SimEventMap["traffic.pitExitMerge"]["data"],
  },
  {
    name: "traffic.pitExitEnded",
    description:
      "The pit exit is over (issue #1113): past the end of the blend or on the racing surface, back in the stall, out of the world or the car, or your lap position missing for 1 s (the position grace); or the translator's teardown wiping the exit — a replay view (the garage too), a session change, a disconnect — drops a pit-exit line or merge warning still waiting for the radio, lets one playing finish; empty payload",
    data: {} satisfies SimEventMap["traffic.pitExitEnded"]["data"],
  },
  {
    name: "pitBox.countdown",
    description: "Pit-box count-in mark (issue #600) — five 120 m → pit-now 20 m to the box",
    data: { mark: "three" },
  },
  {
    name: "opponentPit.entered",
    description:
      "Another driver is entering the pits (issue #622) — relation: leader / ahead / behind / nearby / others",
    data: { relation: "leader", carIdx: 3, position: 1 },
  },
  {
    name: "opponentFlag.flagged",
    description: "A penalty flag on a nearby car in our class (issues #936, #1274) — relation: ahead / behind / others",
    data: {
      relation: "ahead",
      carIdx: 7,
      flag: OpponentPenaltyFlag.Black,
      trigger: "raised",
      position: 5,
      carNumber: "42",
      gapSeconds: 1.8,
    },
  },
  {
    name: "cornerName.approaching",
    description: "Approaching a named corner in practice/test (issue #888)",
    data: { name: "Eau Rouge", slug: "eau-rouge" },
  },
  {
    name: "sectorStart.approaching",
    description: "Approaching a sector start in practice/test (issue #1573)",
    data: { sector: 3, sectorCount: 4 },
  },
  {
    name: "pitService.readbackRequested",
    description: "Engineer pit-service readback (entry / refire / exit)",
    data: {
      reason: "entry",
      fuel: { queued: true, auto: false },
      tires: { lf: true, rf: true, lr: true, rr: true },
      compoundChange: null,
      fastRepair: { queued: false, available: true },
      windshield: { queued: false, available: true },
      limiterEngaged: false,
    },
  },
  {
    name: "pitStop.completed",
    description:
      "Drove out after a pit stop (issue #1883), published right after `pitLane.exited` — whether fuel went in and whether tires were changed, null when the sim did not say; no callout, counted by the usage data",
    data: { refuelled: true, tiresChanged: false },
  },
  {
    name: "tireWear.reported",
    description: "Tire wear after a pit stop (issue #1108) — tread per zone in percent, lowest zone per tire",
    data: TIRE_WEAR_REPORT_EXAMPLE,
  },

  // ── Flags ──
  { name: "flag.yellow.raised", description: "Yellow flag raised", data: { scope: "local" } },
  { name: "flag.yellow.cleared", description: "Yellow flag cleared", data: {} },
  { name: "flag.blue.raised", description: "Blue flag (faster car approaching)", data: {} },
  { name: "flag.green.raised", description: "Green flag (go racing)", data: {} },
  { name: "flag.checkered.raised", description: "Checkered flag", data: {} },
  { name: "flag.black.raised", description: "Black flag", data: {} },
  { name: "flag.white.raised", description: "White flag (final lap coming up)", data: {} },
  { name: "flag.white-last-lap.raised", description: "Last lap started (crossed S/F under the white flag)", data: {} },
  { name: "flag.red.raised", description: "Red flag (session stopped)", data: {} },
  { name: "flag.debris.raised", description: "Debris on track", data: {} },
  { name: "flag.meatball.raised", description: "Meatball flag (orange-and-black, come to pits)", data: {} },
  { name: "flag.crossed.raised", description: "Crossed flags (halfway / leaders lapping)", data: {} },
  {
    name: "flag.one-pace-lap-to-go.raised",
    description: `One lap to green at a rolling start: the pace car completed the first of two pace laps. ${FORMATION_GATE_NOTE}`,
    data: {},
  },
  { name: "flag.green-held.raised", description: "Green held (green imminent; pace car may still be out)", data: {} },
  { name: "flag.disqualify.raised", description: "Disqualified", data: {} },
  { name: "flag.furled.raised", description: "Furled black flag (warning)", data: {} },
  { name: "flag.furled.cleared", description: "Furled black flag cleared", data: {} },
  { name: "flag.dq-scoring-invalid.raised", description: "Disqualified — scoring invalid", data: {} },
  { name: "flag.yellow-waving.raised", description: "Yellow flag waving (slow down now)", data: {} },
  { name: "flag.caution-waving.raised", description: "Full-course caution waving", data: {} },
  {
    name: "flag.white-leader.raised",
    description: "The overall leader is starting their final lap (issue #936)",
    data: {},
  },

  // ── Full-course caution (issue #1127) ──
  { name: "paceCar.deployed", description: "Pace car reached the track", data: {} },
  { name: "paceCar.off", description: "Pace car left for pit road", data: {} },
  { name: "caution.fieldCaught", description: "Pace car picked up the field — two to green", data: {} },
  { name: "caution.extraLap", description: "Another lap under caution", data: {} },
  { name: "caution.oneLapToGreen", description: "One lap to green", data: {} },
  { name: "caution.lastLapCheckpoint", description: "35% into the one-to-green lap — the position call", data: {} },
  {
    name: "caution.lineup.changed",
    description: "The car to follow changed",
    data: { followCarIdx: 5, followCarNumber: "09", line: "inside", isLeader: false },
  },
  {
    name: "caution.leaderCaughtPaceCar",
    description:
      "The leader has caught the pace car: the cars ahead are about to slow. Heard only while the caution is waving, so use Flags → Caution → leader catches the pace car; silent with playerAtFront true.",
    data: { leaderCarNumber: "99", playerAtFront: false },
  },
  {
    name: "caution.gapOpened",
    description: `The gap to the car ahead in your line has opened — close it up. ${CATCH_UP_GATE_NOTE}`,
    data: {},
  },
  {
    name: "caution.gapStillOpen",
    description: `Reminder: the gap is still open and not closing. ${CATCH_UP_GATE_NOTE}`,
    data: {},
  },
  { name: "caution.restarted", description: "The green that ends the caution", data: {} },

  // ── Start lights ──
  { name: "startLight.start-ready.raised", description: "Start gantry: Ready", data: {} },
  { name: "startLight.start-go.raised", description: "Start gantry: Go", data: {} },
  {
    name: "startLight.countdown.raised",
    description: "Start countdown number (one event per number — 90/60/30/10 s)",
    data: { seconds: 30 },
  },

  // ── Rolling start ──
  {
    name: "rollingStart.pace-car-moving.raised",
    description: `Rolling start: pace car begins moving the field into the formation lap. ${FORMATION_GATE_NOTE}`,
    data: {},
  },
  {
    name: "rollingStart.lineup.changed",
    description: `Rolling start: the car to form up behind changed during the formation. ${FORMATION_GATE_NOTE} This one also needs the car ahead to differ from the one the engineer last named, so even mid-formation it stays silent until the lineup has really moved: Rolling Start → Car ahead changed is the way to hear it.`,
    data: {},
  },

  // ── Service / car control toggles ──
  {
    name: "tireService.changed",
    description: "Tire service selection changed",
    data: { added: ["LF"], removed: [], current: ["LF"] },
  },
  {
    name: "tireService.compoundChanged",
    description: "Pit-service tire compound changed (iRacing: 0=dry, 1=wet)",
    data: { from: 0, to: 1 },
  },
  {
    name: "pitService.toggled",
    description: "Pit service toggled (fuel/windshield/fastRepair)",
    data: { service: "fuel", on: true },
  },
  {
    name: "pitService.autoFuelSwitched",
    description:
      "The sim's autofuel was switched on or off for the next stop; `refuel` is what the fuel request is LEFT at once the change settles. Its line checks the telemetry just before it speaks (issue #1869): both must still match the plan there, and the car must not be in its pit stall, so on the mock's boot telemetry this template stays silent. The matching Autofuel ON / OFF shortcut sets that plan first.",
    data: { on: true, refuel: false },
  },
  {
    name: "pitService.statusChanged",
    description:
      "Pit-service status transition (PlayerCarPitSvStatus). 0=None, 1=InProgress, 2=Complete, 100..105=positioning/cantFix",
    data: { from: 0, to: 1 },
  },
  {
    name: "pitService.positioningRepeat",
    description:
      "Pit-box positioning error still uncorrected (issue #951). Repeats every ~2 s while the car sits misaligned. 100=TooFarLeft, 101=TooFarRight, 102=TooFarForward, 103=TooFarBack, 104=BadAngle",
    data: { status: 102 },
  },
  {
    name: "pitService.stopEmpty",
    description:
      "A pit stop ended with nothing done while the car sat in its box (issue #1180). iRacing: a PitstopActive pulse shorter than a quarter-second, falling on the pit-stall surface",
    data: {},
  },
  { name: "carControl.drsToggled", description: "DRS toggled", data: { on: true } },
  { name: "carControl.p2pToggled", description: "Push-to-pass toggled", data: { on: true } },
  { name: "carControl.limiterToggled", description: "Pit limiter toggled", data: { on: true } },
  { name: "limiter.dropped", description: "Limiter dropped while still in pit lane", data: {} },
  { name: "limiter.missing", description: "Pit lane entered without limiter on", data: {} },
  { name: "limiter.speeding", description: "Speeding in pit lane", data: {} },
  {
    name: "pitSpeeding.started",
    description: "Went over the pit lane speed limit on pit road (issue #912) — starts the repeating cue",
    data: {},
  },
  {
    name: "pitSpeeding.ended",
    description: "No longer speeding on pit road — stops the cue",
    data: {},
  },

  // ── Damage ──
  {
    name: "damage.repairNeeded.raised",
    description:
      "Damage detected — fires after the rising-edge debounce on EngineWarnings & (MandRepNeeded | OptRepNeeded)",
    data: {},
  },

  // ── Incidents / off-track ──
  {
    name: "incident.scored",
    description:
      "The player's incident count moved (issue #1122) — the type-blind signal every counted burst emits, `delta` the raw count movement; the translator publishes it BEFORE `incident.occurred` on the same flush",
    data: { delta: 1 },
  },
  {
    name: "incident.occurred",
    description:
      "Player picked up an incident — `type` is the IncidentType discriminator (issue #530); `points` is the spoken Sporting Code value of the type, `delta` the raw count movement (issue #938), `replaces` the points already announced for the same incident, null for a new one (issue #1883)",
    data: { delta: 1, points: 1, type: "off-track", replaces: null },
  },
  {
    name: "incident.unannounced",
    description:
      "An incident the player left the track, the car or the live view on before it settled (issue #1883) — `points` and `replaces` as on `incident.occurred`; nothing speaks on it, usage data counts it",
    data: { points: 4, replaces: null },
  },
  { name: "offTrack.started", description: "Player went off track", data: {} },
  { name: "offTrack.ended", description: "Player returned to track", data: {} },

  // ── Overtake ──
  {
    name: "overtake.completed",
    description:
      "Overtake gained — sustained long enough to count (issue #574). Payload carries the new + previous overall and class position, the physical gap to the just-passed car, and an `isLeader` flag the gained scenario branches on. " +
      OVERTAKE_GATE_NOTE,
    data: {
      carIdx: 7,
      sustained: 3000,
      position: 5,
      previousPosition: 6,
      gapBehindMeters: 15,
      isLeader: false,
    },
  },
  {
    name: "overtake.lost",
    description:
      "Player just lost a position and the new (worse) spot has held (issue #574). Mirror of overtake.completed for the loss direction. " +
      OVERTAKE_GATE_NOTE,
    data: {
      carIdx: 7,
      sustained: 3000,
      position: 5,
      previousPosition: 4,
      gapAheadMeters: 15,
    },
  },

  // ── Lifecycle / lap ──
  { name: "driver.firstOnTrack", description: "Driver first leaves the garage", data: {} },
  {
    name: "session.changed",
    description: "Session changed (a new session number, or a new event at the same one: from === to)",
    data: { from: 0, to: 1 },
  },
  { name: "engine.startup", description: "Engine started", data: {} },
  { name: "lap.started", description: "New lap started", data: { lap: 2 } },
  {
    name: "lap.completed",
    description: "Lap just completed at S/F (issue #555) — best-lap callout triggers when isBest is true",
    data: {
      lap: 5,
      lapTime: 63.4,
      isBest: true,
      isFirstValid: false,
      bestLapTime: 63.4,
      previousBestLapTime: 64.1,
      sessionType: "race",
    },
  },
  {
    name: "fastestLap.set",
    description:
      "A new fastest lap of the race in our class (issue #1571) — the car ahead (P4 to our P5) beat the player's record; isPlayer: true for our own lap",
    data: {
      carIdx: 7,
      isPlayer: false,
      lap: 5,
      lapTime: 83.412,
      previous: { carIdx: 0, lapTime: 83.9, isPlayer: true, carNumber: "1" },
      carNumber: "42",
      position: 4,
      playerPosition: 5,
      playerLapsCompleted: 5,
      isMultiClass: false,
    },
  },
  {
    name: "position.changed",
    description:
      "Effective position changed at a lap boundary (issue #569) — plumbing for future per-change race callouts",
    data: { lap: 5, position: 4, previousPosition: 5 },
  },
  {
    name: "race.lapsRemaining.crossed",
    description:
      "The laps to go in a race the lap limit ends came down to a mark (issue #939): 400, 300, 200, 100, 50, 25, " +
      "20, 15, 10, 5, 3 or 2. atHalfway marks the one the halfway event says too",
    data: { count: 10, atHalfway: false },
  },
  {
    name: "race.timeRemaining.crossed",
    description:
      "The time left in a race the clock ends came down to a mark (issue #939), in minutes: every full hour from " +
      "1380 to 60, then 50, 40, 30, 20, 15, 10 and 5. atHalfway marks the one the halfway event says too",
    data: { minutes: 30, atHalfway: false },
  },
  {
    name: "race.halfway.crossed",
    description: "The race is half done, by the limit that ends it (issue #939), with what is left in laps or minutes",
    data: { unit: "minutes", remaining: 15 },
  },
  {
    name: "position.startSettled",
    description:
      "The race start has settled part way round the first lap (issue #623): places net of the starters of the " +
      "player's class, the starting slot among the starters and the position now, and the full laps after this one " +
      "when the lap cap ends the race",
    data: { places: 2, previousPosition: 8, position: 6, isMultiClass: false, lapsAfterThis: 14 },
  },
  {
    name: "position.pitVisitSettled",
    description:
      "The player's position has settled after a pit stop or a drive-through (issue #1756): the position on the " +
      "last circuit tick before the pit lane, the position a settle time after rejoining, and the net places lost " +
      "counted car by car, with how many of the cars behind were and were not followed. The line reads the live position from the translator, not from this payload, so it is " +
      "silent without a ranked order and on pit road: connect the mock SDK, apply the race preset, and use the " +
      "position-pit-visit shortcuts, which seed the order",
    data: {
      placesLost: 3,
      carsBehindCounted: 12,
      carsBehindUncounted: 0,
      previousPosition: 5,
      position: 8,
      isMultiClass: false,
    },
  },
  {
    name: "position.pittedCarsPassed",
    description:
      "The player gained places on cars in their pit box or the pit lane and is now past the pit lane (issue #943): " +
      "one event per pass of the pits, never for a gain that also passed a car racing on track. `places` is the net " +
      "gain, in class in a multi-class race; the positions are before the first of these gains and now. The line " +
      "reads the live position from the translator, not from this payload, so it is silent without a ranked order " +
      "and on pit road: connect the mock SDK, apply the race preset, and use the pitted-cars shortcuts, which seed " +
      "the order",
    data: { places: 2, previousPosition: 7, position: 5, isMultiClass: false },
  },
  {
    name: "gap.trendChanged",
    description: `Relevant gap development — a contact projection entered the horizon, or a breakaway (issue #933). ${OVERTAKE_GATE_NOTE}`,
    data: {
      side: "ahead",
      direction: "closing",
      gapSeconds: 1.8,
      ratePerLap: -0.8,
      lapsToContact: 2.3,
      carIdx: 3,
    },
  },
  {
    name: "gap.thresholdCrossed",
    description: `Live gap to a standings neighbor dropped under the alert threshold (issue #933). ${OVERTAKE_GATE_NOTE}`,
    data: { side: "behind", gapSeconds: 0.9, thresholdSeconds: 1.0, carIdx: 5 },
  },
  {
    name: "race.finished",
    description: "Race finished — fires once when checkered + S/F crossing land in a race session (issue #569)",
    data: { position: 3 },
  },

  // ── Replay record (issues #1203, #1354, #1426) — no callout; @iracedeck/replay-store consumes these ──
  {
    name: "replay.lapStarted",
    description: "A car crossed the line and started a lap at a live replay frame (issue #1203) — no callout",
    data: {
      subSessionId: 86697546,
      sessionNum: 2,
      sessionUniqueId: 4,
      carIdx: 7,
      carNumberRaw: 2,
      userId: 123456,
      lap: 2,
      frame: 36305,
    },
  },
  {
    name: "replay.lapTimed",
    description: "The sim published the time of a lap a car completed (issue #1203) — no callout",
    data: { subSessionId: 86697546, sessionNum: 2, sessionUniqueId: 4, carIdx: 7, lap: 1, timeMs: 91433 },
  },
  {
    name: "replay.greenFlag",
    description:
      "A race went green at a live replay frame — the start, or a caution restart (issue #1354) — no callout",
    data: {
      subSessionId: 86697546,
      sessionNum: 2,
      sessionUniqueId: 4,
      kind: "start",
      frame: 30215,
      sessionTimeMs: 512433,
    },
  },
  {
    name: "replay.sessionStarted",
    description: "A session was first seen live, with the replay frame it began at (issue #1426) — no callout",
    data: { subSessionId: 86697546, sessionNum: 2, sessionUniqueId: 4, frame: 27994 },
  },
  {
    name: "replay.incident",
    description: "A car's incident count rose at a live replay frame (issue #1426) — no callout",
    data: {
      subSessionId: 86697546,
      sessionNum: 2,
      sessionUniqueId: 4,
      carIdx: 7,
      carNumberRaw: 2,
      frame: 41210,
      sessionTimeMs: 786533,
      delta: 2,
      source: "sessionInfo",
    },
  },

  // ── Value-change ──
  {
    name: "radar.changed",
    description: "Proximity radar state changed. The spotter speaks only while the mock SDK is connected (issue #1890)",
    data: { from: "clear", to: "left" },
  },
  {
    name: "fuel.lapsLeft.crossed",
    description: `Estimated laps-of-fuel-left crossed down to a new count (issue #838), in any live session since #1702 — count 0 is the box-this-lap call. ${FUEL_SESSION_GATE_NOTE}`,
    data: { count: 3, lapsLeft: 3.4 },
  },
  {
    name: "fuel.lapsLeft.raceCovered",
    description: `The tank covers what's left of the race (issue #880) — fires once per stint, inside the race's last 10 laps. A race line: heard in a race session only. ${FUEL_SESSION_GATE_NOTE}`,
    data: {},
  },
  {
    name: "fuel.lapRecorded",
    description:
      "The player completed a lap whose fuel use counts (issue #1081) — the track store keeps it per car and track; no callout",
    // Checked against the catalog: this payload is a contract the store folds.
    data: {
      track: {
        sim: "iracing",
        trackId: 324,
        trackName: "tsukuba 2kfull",
        trackConfigName: "2000 Full",
        trackVersion: "2025.09.30.01",
        trackLength: "2.05 km",
        trackLengthM: 2050,
      },
      car: { carId: 67, carPath: "mx5 mx52016" },
      lap: {
        subSessionId: 0,
        sessionNum: 0,
        lap: 7,
        endedAt: "2026-12-25T18:04:11.512Z",
        sessionKind: "practice",
        fuelUsed: 1.183,
        lapTime: 62.41,
      },
    } satisfies SimEventMap["fuel.lapRecorded"]["data"],
  },
  {
    name: "telemetryReadout.requested",
    description:
      "A Session Info key press with Speak value on press (issue #466) — value already in the display unit; a null fuel value means no clean lap yet",
    data: { kind: "fuel-last-lap", value: 2.44, unit: "liters", laps: null },
  },
  {
    name: "track.wetness.changed",
    description: "Track-wetness state stepped (irsdk_TrackWetness 1..7)",
    data: { from: 1, to: 2 },
  },
  {
    name: "pitsOpen.changed",
    description: "Pit road opened / closed for the player (issue #655) — to=true opened, to=false closed",
    data: { from: false, to: true },
  },

  // ── Sim state (issue #1759) ──
  {
    name: "sim.pauseChanged",
    description:
      "The sim's clock stopped (to=true) or runs again (to=false), still connected (issue #1759). The translator publishes it from the controller's pause rule (no SessionTick advance for 500 ms); injected, it reaches every audio owner as a real pause would, while the mock's own pause state does not follow",
    data: { from: false, to: true } satisfies SimEventMap["sim.pauseChanged"]["data"],
  },
  {
    name: "sim.liveViewChanged",
    description:
      "The live view of the driver's own car left the screen (to=true: a replay opened, a saved replay loaded, out of the car) or came back (to=false) (issue #1759). The translator publishes it on its replay guard's edges; injected, the translator's own state does not follow",
    data: { from: false, to: true } satisfies SimEventMap["sim.liveViewChanged"]["data"],
  },
] as const satisfies readonly EventTemplate[];

export const ALL_EVENT_NAMES: readonly SimEventName[] = EVENT_TEMPLATES.map((t) => t.name);

// ── Compile-time completeness check ─────────────────────────────────────────
// If a new event is added to SimEventMap and not added above, this fails to
// type-check. If a name above is misspelled or removed from the map, it fails
// the same way. Either way, the harness can't compile until the list is back
// in sync with the canonical catalog.

type CoveredNames = (typeof EVENT_TEMPLATES)[number]["name"];
type Diff = Exclude<SimEventName, CoveredNames> | Exclude<CoveredNames, SimEventName>;
// When `Diff` is non-never (an event name in the catalog is missing here, or
// vice versa), the inferred type for `_coverageCheck` becomes `never`, and
// `true` is not assignable to `never` — the file fails to compile, listing
// the missing/extra names in the error.
const _coverageCheck: [Diff] extends [never] ? true : never = true;
void _coverageCheck;
