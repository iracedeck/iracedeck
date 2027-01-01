/**
 * Sector comparison (issues #1572, #2251): at the player's line in a race, how
 * their pace compares with the cars around them and, now and then, with the
 * class leader. Five contracts off `lap.completed`:
 *
 *   pit-crew.sector-comparison-ahead   "Car twelve ahead is slower than us in
 *                                      sector two." Within 3 seconds.
 *   pit-crew.pace-comparison-ahead     "Car twelve ahead is slower than us by
 *                                      zero point three seconds. Most of it is
 *                                      in sector two." Any distance.
 *   pit-crew.sector-comparison-behind  The same two about the car behind.
 *   pit-crew.pace-comparison-behind
 *   pit-crew.sector-comparison-leader  "Pace check. The leader is quicker by
 *                                      zero point five seconds." With sectors
 *                                      only in the fight for the lead.
 *
 * The translator keeps the facts (each car's last laps, their measured sector
 * times, whether each was clean, and the player's class position) and the
 * catalog keeps the policy, here, beside its thresholds: the reference (the
 * per-sector median of the last {@link SECTOR_REFERENCE_LAPS} clean laps among
 * the last {@link SECTOR_RECENT_LAPS}), the pictures and the selection of the
 * one line that speaks. WHAT is said lives in the active voice's
 * `callouts.json` under the five ids. The two pace contracts are their own, so
 * that a pack written for the sector calls never says "is slower than us in
 * sector two" about a car that is quicker.
 *
 * **One selection for all five.** {@link selectSectorCall} is the one pure
 * function every contract's `where:` asks, and its answer is computed once
 * per `lap.completed` envelope and kept for the others, so they can never
 * disagree about which line speaks. The `where:` is the pure half (#1137): it
 * stashes the selection keyed by the event envelope (#1138, the
 * qualifying-invalidation shape) for the vars and the gate to read through
 * `ctx.event`. The `speakGate` is the claim: after its refusals, LAST, it
 * records the picture as spoken for that line and the lap of the call. A
 * picture is recorded nowhere else, so a call that never plays leaves its line
 * due.
 *
 * **Not against what the driver has just heard** ({@link paceLineHolds}): a
 * pace line is refused while the gap to that car moves the other way or was
 * told moments ago. The gate asks it, and the selection asks it first, so a
 * line that would be refused lap after lap does not starve the ones after it.
 *
 * **At the line, after the lap time**: a
 * {@link SECTOR_COMPARISON_TRIGGER_DELAY_MS} delay lets every lap call of the
 * same tick reach the bus first, and `queueBehind` keeps the sector call
 * behind whichever of them waits.
 *
 * Module state: the spoken pictures, the lap of the last call, the time of the
 * last leader line, what the last claim replaced, the lines tried and not
 * heard and the per-envelope selections;
 * {@link readSectorComparisonDebugState} reads them and a `session.changed`
 * or a race started again clears them (`registerPitCrew`).
 */
import { AudioBus, AudioChannel } from "@iracedeck/audio-service";
import { type CalloutIdOf, SECTOR_COMPARISON_CALLOUTS } from "@iracedeck/callout-settings";
import type { SessionClass, SimEventName, SimEventOf } from "@iracedeck/event-bus";

import type { ScenarioContext, ScenarioContract } from "../../dsl.js";
import { poolRef, WEIGHT } from "../../dsl.js";
import type { IScenarioEngine } from "../../interpreter.js";
import { GAP_JUST_SAID_MS, type RacingClassNeighborsResolver } from "./briefing.js";
import { carNumberRef } from "./car-number-clip.js";
import type { UnderCautionResolver } from "./caution.js";
import { lapStillCurrent } from "./lap-announcement.js";
import type { LapCompletedSnapshot, LapCompletedSnapshotResolver } from "./lap-time.js";
import { defineDriverName, type OtherDriverDeps } from "./other-driver.js";
import { isRaceSession } from "./race-start.js";
import { lastSaid } from "./said-about-car.js";

// ---------------------------------------------------------------------------
// The input: the catalog's own type, which `buildPitCrewDeps` maps the
// translator's snapshot onto (decision 10).
// ---------------------------------------------------------------------------

/** One completed lap of a car, as the translator recorded it. */
export type SectorLapInput = {
  /** The car's completed-lap count once this lap was done — the same number `lap.completed` carries as `lap` for the player. The race's opening lap is 1. */
  lap: number;
  /** One per sector, in order; null where that crossing was not measured. */
  sectorTimes: readonly (number | null)[];
  /**
   * Whether the lap counts for a comparison. One rule for every car, the
   * player included, so a strictly filtered lap is never compared with a
   * leniently filtered one: the car stayed on the racing surface the whole lap
   * (never in the pit lane or its stall, never off track, always in the
   * world), no full-course caution was out on any part of it, it is not the
   * race's opening lap, and every sector was measured and is positive. The
   * family relies on each part: a pit, off-track or caution lap of the
   * player's says nothing, and the first comparison comes from lap 4.
   */
  clean: boolean;
};

/** One car of the comparison. */
export type SectorCarInput = {
  carIdx: number;
  /** The car number as the session spells it ("12", "007"), null when unknown. */
  carNumber: string | null;
  /** The live gap to the player in seconds (the gap display's reading); null for the player or when unknown. */
  gapSeconds: number | null;
  /**
   * How many laps the car has completed now, counted the way
   * {@link SectorLapInput.lap} is, whether or not its sector times were
   * measured; null when the sim reports none for the car (it is out of the
   * world: in the garage or retired).
   */
  lapsCompleted: number | null;
  /** Recorded laps, newest last (at most 8); a lap the timer could not measure is missing. */
  recentLaps: readonly SectorLapInput[];
};

/** The comparison as it stands: the track's sector count, the player and the three targets. */
export type SectorComparisonInput = {
  sectorCount: number;
  player: SectorCarInput;
  /** The player's position in class, 1 for the leader; null when unknown. */
  classPosition: number | null;
  /** The class leader; null when the player leads the class or no leader is known. May be the same car as `ahead`. */
  leader: SectorCarInput | null;
  /** The class neighbours; null when there is none. */
  ahead: SectorCarInput | null;
  behind: SectorCarInput | null;
};

/** The comparison read live; `null` outside a race, with no sectors, or before the translator started. */
export type SectorComparisonResolver = () => SectorComparisonInput | null;

// ---------------------------------------------------------------------------
// The thresholds. Each is the policy's own number.
// ---------------------------------------------------------------------------

/** Clean laps a reference is the median of. */
export const SECTOR_REFERENCE_LAPS = 3;
/** The most recent completed laps a reference may draw from, clean or not. */
export const SECTOR_RECENT_LAPS = 5;
/** A sector counts as quicker or slower only from this many seconds. */
export const SECTOR_DELTA_MIN_S = 0.1;
/** The attack and defence calls name a sector only from this many seconds. */
export const SECTOR_CHANCE_MIN_S = 0.15;
/** A pace gap under this many seconds a lap is level: nothing is said. */
export const PACE_LEVEL_S = 0.2;
/** A pace gap above this many seconds a lap is not about racing: nothing is said. */
export const PACE_GAP_MAX_S = 5;
/** "Most of it" when the named sector carries at least this share of the time lost, or gained, over the lap. */
export const SECTOR_MOST_SHARE = 0.5;
/** The attack and defence calls need the live gap to that neighbour at or under this many seconds. */
export const SECTOR_BATTLE_GAP_S = 3.0;
/** A pace line is due again once its pace gap has moved this many seconds a lap since it was spoken… */
export const PACE_DRIFT_S = 0.3;
/** …and by at least this share of the pace gap as it was spoken. */
export const PACE_DRIFT_SHARE = 1 / 3;
/** The leader is compared in full only within this many seconds a lap, from second or third in class. */
export const LEADER_FIGHT_PACE_S = 1.0;
/** The last class position that fights for the lead. */
export const LEADER_FIGHT_POSITION = 3;
/** The short leader line comes this long after the last leader line of either kind, at the earliest. */
export const LEADER_CONTEXT_MS = 15 * 60_000;
/** After a sector call on lap N, none before lap N + this. */
export const SECTOR_CALL_MIN_LAPS = 2;
/** How long after `lap.completed` the sector call is attempted, so the lap's own lines reach the bus first. */
export const SECTOR_COMPARISON_TRIGGER_DELAY_MS = 500;

/**
 * Tolerance on every threshold comparison. Sector times are sums and
 * differences of binary fractions, so a delta of exactly 0.10 s on the
 * timing screen can arrive as 0.0999999999; a threshold is met "at or
 * above" its value as a person reads it, never by a rounding artefact.
 */
const EPS = 1e-9;

// ---------------------------------------------------------------------------
// The pure policy.
// ---------------------------------------------------------------------------

/** A sector time that can be compared: finite and positive. */
function isSectorTime(t: number | null): t is number {
  return typeof t === "number" && Number.isFinite(t) && t > 0;
}

/** The median of a non-empty list. */
function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);

  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * A car's per-sector reference: for each sector, the median of the last
 * {@link SECTOR_REFERENCE_LAPS} usable laps among its last
 * {@link SECTOR_RECENT_LAPS} completed laps, or `null` when there are fewer
 * than that many (decision 5).
 *
 * The five are the car's own last five completed laps by number, counted
 * back from `lapsCompleted`, measured or not: the timer leaves out a lap it
 * could not measure, so the last five recorded laps can reach back a whole
 * stint. A car the sim reports no lap count for (`lapsCompleted` null) is
 * not running and has no reference, so no call compares with it. A recorded
 * lap numbered above the count is not one of them either: the counter has
 * stepped back since it was recorded, and the lap belongs to an earlier run.
 *
 * A usable lap is a clean lap with a time for every one of `sectorCount`
 * sectors. A clean lap with a sector unmeasured, or recorded against a
 * different sector count, still counts as one of the five recent laps but
 * not toward the three: a median taken per sector over different laps would
 * stop the pace gap and its split by sector being the same numbers, and the
 * translator only marks a lap clean when every crossing was measured, so the
 * case is a guard, not a policy.
 */
export function sectorReference(car: SectorCarInput, sectorCount: number): number[] | null {
  if (car.lapsCompleted === null) return null;

  const newest = car.lapsCompleted;
  const oldestOutside = newest - SECTOR_RECENT_LAPS;
  const usable = car.recentLaps
    .filter((lap) => lap.lap > oldestOutside && lap.lap <= newest)
    .filter((lap) => lap.clean && lap.sectorTimes.length === sectorCount && lap.sectorTimes.every(isSectorTime))
    .slice(-SECTOR_REFERENCE_LAPS);

  if (usable.length < SECTOR_REFERENCE_LAPS) return null;

  return Array.from({ length: sectorCount }, (_, k) => median(usable.map((lap) => lap.sectorTimes[k] as number)));
}

/**
 * Per sector, the player's reference minus the target's: positive where the
 * player is slower. `null` when either has no reference.
 */
export function sectorDeltas(input: SectorComparisonInput, target: SectorCarInput): number[] | null {
  const player = sectorReference(input.player, input.sectorCount);
  const other = sectorReference(target, input.sectorCount);

  if (player === null || other === null) return null;

  return player.map((t, k) => t - other[k]);
}

/** The pace gap: the sum of the per-sector deltas, positive when the player is slower (decision 5). */
export function paceGapOf(deltas: readonly number[]): number {
  return deltas.reduce((sum, d) => sum + d, 0);
}

/** Whom a sector call is about. */
export type SectorTarget = "ahead" | "behind" | "leader";

/**
 * The lines there are, in the order a lap's due lines are served: about a
 * neighbour the sector call before the pace, and the leader last, compared in
 * full or by the pace alone. The neighbour last spoken of goes second
 * ({@link selectSectorCall}).
 */
export const SECTOR_LINES = ["ahead", "pace-ahead", "behind", "pace-behind", "leader", "leader-short"] as const;

export type SectorLine = (typeof SECTOR_LINES)[number];

/** Whom each line is about. */
export const SECTOR_LINE_TARGET: Readonly<Record<SectorLine, SectorTarget>> = {
  ahead: "ahead",
  "pace-ahead": "ahead",
  behind: "behind",
  "pace-behind": "behind",
  leader: "leader",
  "leader-short": "leader",
};

/** The keys of `sectorComparison.paceShape`. */
export type SectorPaceShape = "slower" | "quicker";

/** The keys of `sectorComparison.lossShape`. `every` is declared for the packs that script it and never produced (#2251). */
export type SectorLossShape = "most" | "largest" | "every";

/** The keys of `sectorComparison.gainShape`. */
export type SectorGainShape = "most" | "largest";

/**
 * What a sector call says about its car: the picture. Sectors are numbered
 * from 1. `lossSector` is where the player loses the most to the car,
 * `gainSector` where the player gains the most, each only beyond its bar:
 *
 *   ahead            gainSector (the attack sector), sectorDelta
 *   behind           lossSector (the defence sector), sectorDelta
 *   pace, slower     shape, pace, lossShape + lossSector
 *   pace, quicker    shape, pace, gainShape + gainSector
 *   leader, slower   shape, pace, lossShape + lossSector, gainSector
 *   leader, quicker  shape, pace, lossSector (the leader's best sector)
 *   leader-short     shape, pace
 */
export type SectorPicture = {
  line: SectorLine;
  target: SectorTarget;
  carIdx: number;
  carNumber: string | null;
  /** The player against the car over a lap; null for a sector call. */
  shape: SectorPaceShape | null;
  /** The pace gap in seconds a lap, positive when the player is slower; null for a sector call. */
  pace: number | null;
  lossShape: SectorLossShape | null;
  lossSector: number | null;
  gainShape: SectorGainShape | null;
  gainSector: number | null;
  /** What the named sector of a sector call is worth, in seconds, unsigned; null for a pace line. */
  sectorDelta: number | null;
};

/** A picture of a car with nothing to say yet. */
function emptyPicture(line: SectorLine, car: SectorCarInput): SectorPicture {
  return {
    line,
    target: SECTOR_LINE_TARGET[line],
    carIdx: car.carIdx,
    carNumber: car.carNumber,
    shape: null,
    pace: null,
    lossShape: null,
    lossSector: null,
    gainShape: null,
    gainSector: null,
    sectorDelta: null,
  };
}

/** The sector (1-based) whose value `score` ranks highest at or above `min`; null when none reaches it. */
function bestSector(deltas: readonly number[], score: (d: number) => number, min: number): number | null {
  let best: number | null = null;

  deltas.forEach((d, k) => {
    if (score(d) < min - EPS) return;

    if (best === null || score(d) > score(deltas[best - 1])) best = k + 1;
  });

  return best;
}

/**
 * Whether the named sector carries most of what is lost (`score` positive
 * where time is lost) or gained over the lap, or only the largest part of it.
 */
function shareShape(deltas: readonly number[], score: (d: number) => number, sector: number): "most" | "largest" {
  const total = deltas.reduce((sum, d) => sum + Math.max(0, score(d)), 0);

  return score(deltas[sector - 1]) >= SECTOR_MOST_SHARE * total - EPS ? "most" : "largest";
}

const lost = (d: number): number => d;
const gained = (d: number): number => -d;

/**
 * The player's sectors against a car and the pace gap they add up to, or null
 * when no pace may be said: level (under {@link PACE_LEVEL_S}), beyond
 * {@link PACE_GAP_MAX_S}, a track with fewer than two sectors, or no reference
 * on either side.
 */
function paceAgainst(input: SectorComparisonInput, car: SectorCarInput): { deltas: number[]; pace: number } | null {
  const deltas = input.sectorCount < 2 ? null : sectorDeltas(input, car);

  if (deltas === null) return null;

  const pace = paceGapOf(deltas);
  const magnitude = Math.abs(pace);

  return magnitude < PACE_LEVEL_S - EPS || magnitude > PACE_GAP_MAX_S + EPS ? null : { deltas, pace };
}

/**
 * The full comparison with the leader. Slower: the sector the most is lost in
 * and the one the most is gained in. Quicker: the sector where the leader is
 * quicker. Each is left out when no sector reaches {@link SECTOR_DELTA_MIN_S}.
 */
export function leaderPicture(input: SectorComparisonInput): SectorPicture | null {
  const leader = input.leader;
  const against = leader && paceAgainst(input, leader);

  if (!leader || !against) return null;

  const { deltas, pace } = against;
  const lossSector = bestSector(deltas, lost, SECTOR_DELTA_MIN_S);
  const base = { ...emptyPicture("leader", leader), pace, lossSector };

  if (pace < 0) return { ...base, shape: "quicker" };

  return {
    ...base,
    shape: "slower",
    lossShape: lossSector === null ? null : shareShape(deltas, lost, lossSector),
    gainSector: bestSector(deltas, gained, SECTOR_DELTA_MIN_S),
  };
}

/** The short leader line: the pace alone. */
export function leaderShortPicture(input: SectorComparisonInput): SectorPicture | null {
  const leader = input.leader;
  const against = leader && paceAgainst(input, leader);

  if (!leader || !against) return null;

  return {
    ...emptyPicture("leader-short", leader),
    pace: against.pace,
    shape: against.pace < 0 ? "quicker" : "slower",
  };
}

/**
 * The pace against a neighbour, whatever the gap: the difference over a lap
 * and the one sector that contributes the most to it, when one reaches
 * {@link SECTOR_DELTA_MIN_S}. A sector that goes the other way is not named.
 */
export function neighbourPacePicture(input: SectorComparisonInput, side: "ahead" | "behind"): SectorPicture | null {
  const car = input[side];
  const against = car && paceAgainst(input, car);

  if (!car || !against) return null;

  const { deltas, pace } = against;
  const base = { ...emptyPicture(`pace-${side}`, car), pace };

  if (pace < 0) {
    const gainSector = bestSector(deltas, gained, SECTOR_DELTA_MIN_S);

    return {
      ...base,
      shape: "quicker",
      gainShape: gainSector === null ? null : shareShape(deltas, gained, gainSector),
      gainSector,
    };
  }

  const lossSector = bestSector(deltas, lost, SECTOR_DELTA_MIN_S);

  return {
    ...base,
    shape: "slower",
    lossShape: lossSector === null ? null : shareShape(deltas, lost, lossSector),
    lossSector,
  };
}

/** Whether a neighbour is close enough for a sector fight: a known gap at or under {@link SECTOR_BATTLE_GAP_S}. */
function inBattleRange(car: SectorCarInput): boolean {
  const gap = car.gapSeconds;

  return gap !== null && Number.isFinite(gap) && Math.abs(gap) <= SECTOR_BATTLE_GAP_S + EPS;
}

/**
 * The sector call about a neighbour: for the car ahead, the sector where the
 * player is quicker by the most; for the car behind, the sector where it is
 * quicker than the player by the most, each at or above
 * {@link SECTOR_CHANCE_MIN_S}, with the neighbour within
 * {@link SECTOR_BATTLE_GAP_S}. `null` otherwise, and on a track with fewer
 * than two sectors.
 */
export function neighbourPicture(input: SectorComparisonInput, side: "ahead" | "behind"): SectorPicture | null {
  const car = input[side];

  if (car === null || input.sectorCount < 2 || !inBattleRange(car)) return null;

  const deltas = sectorDeltas(input, car);

  if (deltas === null) return null;

  const sector = bestSector(deltas, side === "ahead" ? gained : lost, SECTOR_CHANCE_MIN_S);

  if (sector === null) return null;

  return {
    ...emptyPicture(side, car),
    [side === "ahead" ? "gainSector" : "lossSector"]: sector,
    sectorDelta: Math.abs(deltas[sector - 1]),
  };
}

/** A picture as spoken, and the lap of the call. */
export type SpokenSectorPicture = { picture: SectorPicture; lap: number };

/** What the selection remembers: the last picture spoken per line, the lap of the last call and when the leader was last spoken of. */
export type SectorCallMemory = {
  spoken: ReadonlyMap<SectorLine, SpokenSectorPicture>;
  lastCallLap: number | null;
  /** When the last leader line of either kind was spoken (`Date.now()`); null when none was. */
  lastLeaderAt: number | null;
};

/**
 * Whether a line may be selected at all: its opt-in is on AND the active
 * voice scripts its contract, so a voice that scripts one of them never has it
 * starved by the others.
 */
export type SectorLineSelectableResolver = (line: SectorLine) => boolean;

/** Whether a sector call on `lap` falls inside the spacing after the last one. */
function insideSpacing(lap: number, lastCallLap: number | null, minLaps: number): boolean {
  return lastCallLap !== null && lap >= lastCallLap && lap - lastCallLap < minLaps;
}

/**
 * Whether a pace line has news since it was last spoken: another car, the
 * other direction, or a pace gap that moved by {@link PACE_DRIFT_S} and by
 * {@link PACE_DRIFT_SHARE} of what was said. Another sector alone is no news:
 * the largest of several similar sectors changes with every lap.
 */
function paceIsNews(picture: SectorPicture, last: SectorPicture): boolean {
  if (picture.carIdx !== last.carIdx || picture.shape !== last.shape) return true;

  const said = last.pace ?? 0;
  const moved = Math.abs((picture.pace ?? 0) - said);

  return moved >= PACE_DRIFT_S - EPS && moved >= Math.abs(said) * PACE_DRIFT_SHARE - EPS;
}

/**
 * Whether a line is due. The short leader line goes by the clock alone. Any
 * other is due when it was never spoken; after that a sector call needs
 * another car or another sector, and a pace line {@link paceIsNews}.
 */
export function pictureDue(picture: SectorPicture, now: number, memory: SectorCallMemory): boolean {
  if (picture.line === "leader-short") {
    return memory.lastLeaderAt === null || now - memory.lastLeaderAt >= LEADER_CONTEXT_MS;
  }

  const last = memory.spoken.get(picture.line)?.picture;

  if (last === undefined) return true;

  if (picture.pace !== null) return paceIsNews(picture, last);

  return (
    picture.carIdx !== last.carIdx || picture.lossSector !== last.lossSector || picture.gainSector !== last.gainSector
  );
}

/**
 * What may be said about the leader now: nothing when the player leads the
 * class, or when the leader is the car ahead and its own calls are available;
 * the full comparison from second or third in class within
 * {@link LEADER_FIGHT_PACE_S}; the pace alone otherwise, an unknown position
 * included.
 */
function leaderLine(input: SectorComparisonInput, isSelectable: SectorLineSelectableResolver): SectorPicture | null {
  const { leader, ahead, classPosition } = input;

  if (leader === null || classPosition === 1) return null;

  if (leader.carIdx === ahead?.carIdx && (isSelectable("ahead") || isSelectable("pace-ahead"))) return null;

  const full = leaderPicture(input);
  const isFight =
    classPosition !== null &&
    classPosition <= LEADER_FIGHT_POSITION &&
    Math.abs(full?.pace ?? 0) <= LEADER_FIGHT_PACE_S + EPS;

  return isFight ? full : leaderShortPicture(input);
}

/** What a lap's selection goes by besides the comparison itself. */
export type SectorSelectionContext = {
  isSelectable: SectorLineSelectableResolver;
  memory: SectorCallMemory;
  /** `Date.now()`, as `memory.lastLeaderAt` is kept. */
  now: number;
  /** Whether nothing the driver has just heard speaks against the line. */
  holds: (picture: SectorPicture) => boolean;
  /** Lines that go last, the one tried longest ago first ({@link unheard}). */
  last?: ReadonlySet<SectorLine>;
  /** The laps between two calls; given only by a test that removes the spacing. */
  minLaps?: number;
};

/** The lap a neighbour was last spoken of in either of its lines; -1 when it was not. */
function lastSpokenLap({ spoken }: SectorCallMemory, side: "ahead" | "behind"): number {
  return Math.max(spoken.get(side)?.lap ?? -1, spoken.get(`pace-${side}`)?.lap ?? -1);
}

/**
 * The one sector call of the player's lap `lap`, or `null`: none within
 * {@link SECTOR_CALL_MIN_LAPS} of the last call; otherwise the first line, in
 * the order of {@link SECTOR_LINES}, that may be selected, has something to
 * say and is due. The car behind goes before the car ahead when the car ahead
 * was spoken of more recently: in a close fight one car's best sector can
 * change on every eligible lap, and it would keep the other from being heard.
 */
export function selectSectorCall(
  input: SectorComparisonInput,
  lap: number,
  { isSelectable, memory, now, holds, last, minLaps = SECTOR_CALL_MIN_LAPS }: SectorSelectionContext,
): SectorPicture | null {
  if (insideSpacing(lap, memory.lastCallLap, minLaps)) return null;

  const behindFirst = lastSpokenLap(memory, "ahead") > lastSpokenLap(memory, "behind");
  const sides = behindFirst ? (["behind", "ahead"] as const) : (["ahead", "behind"] as const);

  const pictures = [
    ...sides.flatMap((side) => [neighbourPicture(input, side), neighbourPacePicture(input, side)]),
    leaderLine(input, isSelectable),
  ];

  const due = pictures.filter(
    (p) => p !== null && isSelectable(p.line) && pictureDue(p, now, memory) && holds(p),
  ) as SectorPicture[];

  const triedOrder = [...(last ?? [])];

  // The sort is stable, so lines not tried (-1) keep their order and come first.
  return due.sort((a, b) => triedOrder.indexOf(a.line) - triedOrder.indexOf(b.line))[0] ?? null;
}

// ---------------------------------------------------------------------------
// Module state, its reader and its reset.
// ---------------------------------------------------------------------------

/** The selection a `lap.completed` envelope produced, kept for the five `where:`s, the vars and the gate. */
type EnvelopeSelection = { lap: number; picture: SectorPicture | null };

/** The last picture spoken per line. Written only by a gate's claim. */
let spokenPictures = new Map<SectorLine, SpokenSectorPicture>();

/** The player's lap of the last sector call. Written only by a gate's claim. */
let lastCallLap: number | null = null;

/** When the last leader line of either kind was spoken. Written only by a gate's claim. */
let lastLeaderAt: number | null = null;

/**
 * What the last claim replaced, by the event of its line: put back when that
 * line was cut before the driver heard it whole.
 */
let lastClaim: {
  event: SimEventOf<SimEventName>;
  line: SectorLine;
  before: Pick<SectorCallMemory, "spoken" | "lastLeaderAt">;
} | null = null;

/**
 * The lines tried since the last call and not heard, oldest first: one whose
 * sector or car the voice has no clip for is dropped before its gate is
 * asked, one the gate refuses is not said, and one that was cut is released.
 * Each stays due, so it lets the others go first, or it would win lap after
 * lap and nothing else be heard.
 */
let unheard = new Set<SectorLine>();

/**
 * The selection per `lap.completed` envelope (#1138: a stash the gate reads
 * is per fire). A `Map` rather than a `WeakMap` so the snapshot can count
 * it; every entry of an older lap is pruned when a newer lap's envelope is
 * first selected on, by which point a fire of that older lap would be
 * refused at its gate anyway, so it holds one lap's envelopes at a time.
 */
let selections = new Map<SimEventOf<SimEventName>, EnvelopeSelection>();

/**
 * What the family remembers, for the Telemetry Snapshot (#1387): the picture
 * last spoken per line, the lap of the last call, the time of the last leader
 * line, the lines tried and not heard and how many envelopes' selections
 * are held. A pure read; the pictures are copied into a plain
 * object so the section stays JSON as it is.
 */
export function readSectorComparisonDebugState(): {
  spokenPictures: Partial<Record<SectorLine, SpokenSectorPicture>>;
  lastCallLap: number | null;
  lastLeaderAt: number | null;
  unheard: SectorLine[];
  pendingSelections: number;
} {
  return {
    spokenPictures: Object.fromEntries(spokenPictures),
    lastCallLap,
    lastLeaderAt,
    unheard: [...unheard],
    pendingSelections: selections.size,
  };
}

/**
 * Forget everything: the spoken pictures, the last calls and every
 * stashed selection. `registerPitCrew` calls it on `session.changed`, since
 * a new session's laps count from one again and its cars are other cars, and
 * on `position.startSettled`, since a race started again begins anew; tests
 * call it between cases.
 */
export function resetSectorComparison(): void {
  forgetSpoken();
  selections = new Map();
}

/** Puts a line last among those tried and not heard. */
function markUnheard(line: SectorLine): void {
  unheard.delete(line);
  unheard.add(line);
}

/** Forgets what was said, not what is selected now. */
function forgetSpoken(): void {
  spokenPictures = new Map();
  lastCallLap = null;
  lastLeaderAt = null;
  lastClaim = null;
  unheard = new Set();
}

/** The stashed selection of the fire being expanded, or `null` (an imperative fire, an unknown envelope). */
function stashedPicture(ctx: ScenarioContext): SectorPicture | null {
  return ctx.event === null ? null : (selections.get(ctx.event)?.picture ?? null);
}

// ---------------------------------------------------------------------------
// The contracts and the vocabulary.
// ---------------------------------------------------------------------------

/** What the family reads besides its event. */
export type SectorComparisonDeps = OtherDriverDeps & {
  getSectorComparison: SectorComparisonResolver;
  getSessionClass: () => SessionClass | null;
  getUnderFullCourseCaution: UnderCautionResolver;
  getRaceFinishedFired: () => boolean;
  getLapCompletedSnapshot: LapCompletedSnapshotResolver;
  /** The class neighbours racing now and which way each gap moves; `undefined` where nobody can say. */
  getRacingClassNeighbors: RacingClassNeighborsResolver;
  /** Built in `registerPitCrew` from the three opt-ins and the active voice's script. */
  isSelectable: SectorLineSelectableResolver;
};

type SectorComparisonContractId = (typeof SECTOR_COMPARISON_CONTRACT_IDS)[SectorLine];

/** Whether a picture is spoken by this contract. */
function isLineOf(id: SectorComparisonContractId, picture: SectorPicture | null): boolean {
  return picture !== null && SECTOR_COMPARISON_CONTRACT_IDS[picture.line] === id;
}

/** What the family needs of the engine to register its vocabulary. */
type SectorVocabularyEngine = Pick<IScenarioEngine, "defineVar" | "defineCond" | "defineCase" | "recordedBases">;

/** Each line's contract id; the leader's two lines share one. */
export const SECTOR_COMPARISON_CONTRACT_IDS = {
  ahead: "pit-crew.sector-comparison-ahead",
  "pace-ahead": "pit-crew.pace-comparison-ahead",
  behind: "pit-crew.sector-comparison-behind",
  "pace-behind": "pit-crew.pace-comparison-behind",
  leader: "pit-crew.sector-comparison-leader",
  "leader-short": "pit-crew.sector-comparison-leader",
} as const satisfies Readonly<Record<SectorLine, string>>;

/** The lap-time lines the sector call is heard after (#1571, #555, #1163). */
export const SECTOR_COMPARISON_QUEUE_BEHIND: readonly string[] = [
  "pit-crew.fastest-lap-race",
  "pit-crew.lap-time-best",
  "pit-crew.lap-time-last",
];

const SECTOR_NUMBER_GROUP = "sector-comparison-sector";
const SECONDS_GROUP = "lap-time-second";
const DECIMAL_GROUP = "lap-time-decimal";
const SECTOR_COMPARISON_GROUP = "sector-comparison";

/** The declared key set of `sectorComparison.paceShape`. */
export const SECTOR_PACE_SHAPE_KEYS: Readonly<Record<SectorPaceShape, string>> = {
  slower: "The car the call is about is quicker than the driver over a lap.",
  quicker: "The driver is quicker than the car the call is about over a lap.",
};

/** The declared key set of `sectorComparison.lossShape`. */
export const SECTOR_LOSS_SHAPE_KEYS: Readonly<Record<SectorLossShape, string>> = {
  most: "One sector carries at least half of the time the driver loses over the lap.",
  largest: "The time lost is spread, and one sector loses the most of it.",
  every:
    "No longer produced: a driver slower in every sector now hears the worst one, under most or largest. Kept so that a script with this branch still loads.",
};

/** The declared key set of `sectorComparison.gainShape`. */
export const SECTOR_GAIN_SHAPE_KEYS: Readonly<Record<SectorGainShape, string>> = {
  most: "One sector carries at least half of the time the driver gains over the lap.",
  largest: "The time gained is spread, and one sector gains the most of it.",
};

/** A sector number as a `sector-comparison-sector` pool reference; `null` for none. */
function sectorRef(sector: number | null): string | null {
  return sector === null ? null : poolRef(SECTOR_NUMBER_GROUP, String(sector));
}

/**
 * A time difference as it is read aloud: unsigned, rounded half up to the tenth, as
 * whole seconds and tenths. The rounding carries the thresholds' tolerance
 * ({@link EPS}): a pace summed from sector deltas that is 0.75 s on the
 * timing screen can arrive as 0.7499999, and is read "point eight", as a
 * person would read it, never "point seven".
 */
export function paceTenths(pace: number): { seconds: number; tenths: number } {
  const totalTenths = Math.round(Math.abs(pace) * 10 + EPS);

  return { seconds: Math.floor(totalTenths / 10), tenths: totalTenths % 10 };
}

/** A pool reference to the whole seconds or the tenths of a time difference; `null` for none. */
function timeRef(value: number | null | undefined, part: "seconds" | "tenths"): string | null {
  if (value === null || value === undefined) return null;

  return poolRef(part === "seconds" ? SECONDS_GROUP : DECIMAL_GROUP, String(paceTenths(value)[part]));
}

/**
 * Whether the car a picture names is, in the live comparison, still the one
 * on that side: the same class leader or neighbour, still running, and within
 * {@link SECTOR_BATTLE_GAP_S} for a sector call. No live comparison is a no.
 */
export function stillTheNamedCar(picture: SectorPicture, live: SectorComparisonInput | null): boolean {
  if (live === null) return false;

  const car = live[picture.target];

  if (car === null || car.carIdx !== picture.carIdx) return false;

  // A leader retired while the call waited stays frozen at the front of the
  // order with no lap count; a neighbour in range is necessarily running.
  return picture.pace === null ? inBattleRange(car) : car.lapsCompleted !== null;
}

/**
 * Whether nothing the driver has just heard speaks against a neighbour's pace
 * line; any other line holds. It doesn't when that car is not racing (in the
 * pits, say), when the gap moves the other way ("we're catching", then "is
 * quicker than us": the trend is the last lap's, the pace a median of three),
 * or when the gap to it was told within {@link GAP_JUST_SAID_MS}, by any line.
 * A steady or unknown trend, and a reader that can't say, allow the line.
 */
export function paceLineHolds(
  picture: SectorPicture,
  now: number,
  getRacingClassNeighbors: RacingClassNeighborsResolver,
): boolean {
  const { target, pace, carIdx } = picture;

  if (target === "leader" || pace === null) return true;

  const racing = getRacingClassNeighbors();

  if (racing !== undefined) {
    const neighbor = racing?.[target] ?? null;

    if (neighbor?.carIdx !== carIdx) return false;

    const paceCloses = target === "ahead" ? pace < 0 : pace > 0;

    if (neighbor.trend === (paceCloses ? "opening" : "closing")) return false;
  }

  const said = lastSaid(carIdx, "gap");

  return said === null || now - said.at >= GAP_JUST_SAID_MS;
}

/** Whether the player's lap the event closed was recorded clean (decision 4), read from the comparison. */
function playerLapClean(input: SectorComparisonInput, lap: number): boolean {
  return input.player.recentLaps.some((l) => l.lap === lap && l.clean);
}

/**
 * Build the sector-comparison family over its reads: the vocabulary its
 * scripts may name and its five contracts, sharing one selection per lap.
 */
export function buildSectorComparison(deps: SectorComparisonDeps): {
  registerVocabulary(engine: SectorVocabularyEngine): void;
  contracts: readonly ScenarioContract[];
} {
  /**
   * Decide this envelope once, for the first `where:` that gets past the
   * cheap gates: build the comparison, check the player's lap was recorded
   * clean (a pit lap or an off-track lap of the player's produces no call),
   * and select. The answer is stored, a refusal as a null picture, so the
   * other `where:`s read it without building the comparison again and all see
   * one answer even if it moves between their timers.
   * Older laps' entries are pruned here.
   */
  const decide = (ev: SimEventOf<SimEventName>, lap: number): SectorPicture | null => {
    for (const [key, entry] of selections) {
      if (entry.lap < lap) selections.delete(key);
    }

    // Laps that count from an earlier one belong to a race started again, which
    // `position.startSettled` does not tell of when the player starts from the pits.
    if (lastCallLap !== null && lap < lastCallLap) forgetSpoken();

    const input = deps.getSectorComparison();
    const now = Date.now();
    const picture =
      input !== null && playerLapClean(input, lap)
        ? selectSectorCall(input, lap, {
            isSelectable: deps.isSelectable,
            memory: { spoken: spokenPictures, lastCallLap, lastLeaderAt },
            now,
            holds: (p) => paceLineHolds(p, now, deps.getRacingClassNeighbors),
            last: unheard,
          })
        : null;

    if (picture !== null) markUnheard(picture.line);

    selections.set(ev, { lap, picture });

    return picture;
  };

  const registerVocabulary = (engine: SectorVocabularyEngine): void => {
    defineDriverName(engine, "sectorComparison", (ctx) => stashedPicture(ctx)?.carIdx ?? null, deps);

    engine.defineVar(
      "sectorComparison.paceSeconds",
      (ctx) => timeRef(stashedPicture(ctx)?.pace, "seconds"),
      "The whole seconds of the pace gap over a lap to the car the call is about, rounded to the tenth, from the lap-time-second clip group; nothing for a call about one sector.",
    );

    engine.defineVar(
      "sectorComparison.paceDecimal",
      (ctx) => timeRef(stashedPicture(ctx)?.pace, "tenths"),
      'The tenths of the pace gap over a lap to the car the call is about ("point five seconds."), from the lap-time-decimal clip group; nothing for a call about one sector.',
    );

    engine.defineVar(
      "sectorComparison.sectorSeconds",
      (ctx) => timeRef(stashedPicture(ctx)?.sectorDelta, "seconds"),
      "The whole seconds that the sector of a call about one sector is worth, rounded to the tenth, from the lap-time-second clip group; nothing for a call about the pace over a lap.",
    );

    engine.defineVar(
      "sectorComparison.sectorDecimal",
      (ctx) => timeRef(stashedPicture(ctx)?.sectorDelta, "tenths"),
      'The tenths that the sector of a call about one sector is worth ("point two seconds."), from the lap-time-decimal clip group; nothing for a call about the pace over a lap.',
    );

    engine.defineVar(
      "sectorComparison.lossSector",
      (ctx) => sectorRef(stashedPicture(ctx)?.lossSector ?? null),
      "The sector where the driver loses the most to the car the call is about (the sector where that car is quicker), from the sector-comparison-sector clip group; a sector with no clip skips the call.",
    );

    engine.defineVar(
      "sectorComparison.gainSector",
      (ctx) => sectorRef(stashedPicture(ctx)?.gainSector ?? null),
      "The sector where the driver gains the most on the car the call is about (the sector where that car is slower), from the sector-comparison-sector clip group; a sector with no clip skips the call.",
    );

    engine.defineVar(
      "sectorComparison.carNumber",
      (ctx) => carNumberRef(stashedPicture(ctx)?.carNumber),
      "The number of the car the call is about, as the session spells it, from the car-number clip group; nothing when the sim gave the car no number, which skips a line that needs it.",
    );

    engine.defineCase(
      "sectorComparison.paceShape",
      (ctx) => stashedPicture(ctx)?.shape ?? null,
      SECTOR_PACE_SHAPE_KEYS,
      "Whether the driver is slower or quicker over a lap than the car the call is about; nothing for a call about one sector.",
    );

    engine.defineCase(
      "sectorComparison.lossShape",
      (ctx) => stashedPicture(ctx)?.lossShape ?? null,
      SECTOR_LOSS_SHAPE_KEYS,
      "How the time lost to a quicker car is spread: mostly in one sector, or the largest share in one sector; nothing when the driver is quicker, no sector stands out, or the call gives the pace alone.",
    );

    engine.defineCase(
      "sectorComparison.gainShape",
      (ctx) => stashedPicture(ctx)?.gainShape ?? null,
      SECTOR_GAIN_SHAPE_KEYS,
      "How the time gained on a slower car ahead or behind is spread: mostly in one sector, or the largest share in one sector; nothing when the driver is slower, no sector stands out, or the call is about the leader.",
    );

    engine.defineCond(
      "sectorComparison.hasGain",
      (ctx) => (stashedPicture(ctx)?.gainSector ?? null) !== null,
      "The call names a sector where the driver gains on the car it is about.",
    );
  };

  const buildContract = (id: SectorComparisonContractId, description: string): ScenarioContract => ({
    id,
    description,
    when: {
      event: "lap.completed",
      where: (ev) => {
        if (ev.event !== "lap.completed") return false;

        // Decided already by a sibling's `where:` for this lap: its answer.
        const known = selections.get(ev);

        if (known !== undefined) return isLineOf(id, known.picture);

        // Race only, as the neighbours read the session.
        if (!isRaceSession(deps.getSessionClass())) return false;

        const data = ev.data as LapCompletedSnapshot;

        // A lap the sim did not count, a lap under or ending a caution
        // (#1127, R16), a caution out now, and the player's finish (#569):
        // the lap-time family's gates, applied alike.
        if (data.lapIsValid === false || data.wasCaution === true) return false;

        if (deps.getUnderFullCourseCaution() || deps.getRaceFinishedFired()) return false;

        return isLineOf(id, decide(ev, data.lap));
      },
    },
    speakGate: {
      description:
        "No new lap since, no full-course caution, the named car still where the call puts it, no gap told or moving against a pace line, and no other sector call this lap; speaking it records what was said.",
      admit: (ctx) => {
        if (ctx.event === null) return false;

        const stashed = selections.get(ctx.event);

        if (!stashed?.picture || !isLineOf(id, stashed.picture)) return false;

        if (!lapStillCurrent(stashed.lap, deps.getLapCompletedSnapshot())) return false;

        if (deps.getUnderFullCourseCaution()) return false;

        // One call per spacing, whichever line: a second approval for the
        // same lap (the comparison moved between timers) is turned away here.
        if (insideSpacing(stashed.lap, lastCallLap, SECTOR_CALL_MIN_LAPS)) return false;

        // The named car must still be the one on that side: a call waiting
        // for the radio while the player passes the car it names would name
        // it on the wrong side. Read live, and refused without a claim, so
        // the line stays due for a later lap.
        if (!stillTheNamedCar(stashed.picture, deps.getSectorComparison())) return false;

        // Asked again: a gap call may have gone first while this one waited.
        if (!paceLineHolds(stashed.picture, ctx.now, deps.getRacingClassNeighbors)) return false;

        // The claim, last (#1137): only a fire that goes on to play records
        // its picture, so a refused one leaves its line due.
        lastClaim = {
          event: ctx.event,
          line: stashed.picture.line,
          before: { spoken: new Map(spokenPictures), lastLeaderAt },
        };
        unheard = new Set();
        spokenPictures.set(stashed.picture.line, { picture: stashed.picture, lap: stashed.lap });
        lastCallLap = stashed.lap;

        if (stashed.picture.target === "leader") lastLeaderAt = ctx.now;

        return true;
      },
      // Cut before it was heard whole: the line is due again, the 15 minutes
      // of the leader included, after the others and with the same spacing.
      release: (event) => {
        if (lastClaim === null || lastClaim.event !== event) return;

        lastLeaderAt = lastClaim.before.lastLeaderAt;
        spokenPictures = new Map(lastClaim.before.spoken);
        markUnheard(lastClaim.line);
        lastClaim = null;
      },
    },
    channel: AudioChannel.Voice,
    bus: AudioBus.Voice,
    base: "voice/{voice}",
    family: "sector-comparison",
    supersedeGroup: "sector-comparison",
    weight: WEIGHT.CHATTER,
    interrupt: false,
    queueable: true,
    // A call an interrupt cuts is dropped, never replayed: a replay is not
    // asked the speak gate again, so it could speak under the caution or
    // about the car that cut in (#1681). One waiting its first turn still
    // queues and passes the gate.
    dropWhenCut: true,
    maxQueueWaitMs: 20_000,
    triggerDelay: SECTOR_COMPARISON_TRIGGER_DELAY_MS,
    queueBehind: SECTOR_COMPARISON_QUEUE_BEHIND,
  });

  return {
    registerVocabulary,
    contracts: [
      buildContract(
        SECTOR_COMPARISON_CONTRACT_IDS.leader,
        "You cross the line in a race on a clean lap and you and the class leader differ in pace, at most every 15 minutes unless you are fighting for the lead.",
      ),
      buildContract(
        SECTOR_COMPARISON_CONTRACT_IDS.ahead,
        "You cross the line in a race on a clean lap and the car ahead within 3 seconds is clearly slower than you in one sector, at most every other lap.",
      ),
      buildContract(
        SECTOR_COMPARISON_CONTRACT_IDS.behind,
        "You cross the line in a race on a clean lap and the car behind within 3 seconds is clearly quicker than you in one sector, at most every other lap.",
      ),
      buildContract(
        SECTOR_COMPARISON_CONTRACT_IDS["pace-ahead"],
        "You cross the line in a race on a clean lap and your pace against the car ahead in your class, at any distance, is new or has moved clearly.",
      ),
      buildContract(
        SECTOR_COMPARISON_CONTRACT_IDS["pace-behind"],
        "You cross the line in a race on a clean lap and your pace against the car behind in your class, at any distance, is new or has moved clearly.",
      ),
    ],
  };
}

/** Stable identifier for each sector-comparison callout (issue #1572). */
export type SectorComparisonCalloutId = CalloutIdOf<typeof SECTOR_COMPARISON_CALLOUTS>;

// `as const` for the compile-time completeness check on `SCENARIO_ID_TO_SECTOR_COMPARISON_ID`.
export const SECTOR_COMPARISON_SCENARIO_IDS = [
  "pit-crew.sector-comparison-leader",
  "pit-crew.sector-comparison-ahead",
  "pit-crew.sector-comparison-behind",
  "pit-crew.pace-comparison-ahead",
  "pit-crew.pace-comparison-behind",
] as const;

export const SCENARIO_ID_TO_SECTOR_COMPARISON_ID: Record<
  (typeof SECTOR_COMPARISON_SCENARIO_IDS)[number],
  SectorComparisonCalloutId
> = {
  "pit-crew.sector-comparison-leader": "leader",
  "pit-crew.sector-comparison-ahead": "ahead",
  "pit-crew.sector-comparison-behind": "behind",
  "pit-crew.pace-comparison-ahead": "ahead",
  "pit-crew.pace-comparison-behind": "behind",
};

/**
 * The `sector-comparison` group bases the first-party scripts address, each
 * one take: the leader intros that lead into the pace gap (`leader-slower`,
 * `leader-quicker`), the clauses that lead into a sector (`loss-most`,
 * `loss-largest`, `gain`, `gain-most`, `leader-gain`) or end the line
 * (`loss-every`, for a key that is no longer produced), the tails after a car
 * that lead into a sector (`ahead-slower`, `behind-quicker`) or into a pace
 * gap (`pace-*`), and what a sector is worth (`sector-worth`). The numbers,
 * the sectors and the car numbers are vars', drawing from their own groups.
 */
export const SECTOR_COMPARISON_CLIP_SOURCES: readonly { group: "sector-comparison"; base: string }[] = [
  { group: SECTOR_COMPARISON_GROUP, base: "leader-slower" },
  { group: SECTOR_COMPARISON_GROUP, base: "leader-quicker" },
  { group: SECTOR_COMPARISON_GROUP, base: "loss-most" },
  { group: SECTOR_COMPARISON_GROUP, base: "loss-largest" },
  { group: SECTOR_COMPARISON_GROUP, base: "loss-every" },
  { group: SECTOR_COMPARISON_GROUP, base: "gain" },
  { group: SECTOR_COMPARISON_GROUP, base: "leader-gain" },
  { group: SECTOR_COMPARISON_GROUP, base: "ahead-slower" },
  { group: SECTOR_COMPARISON_GROUP, base: "behind-quicker" },
  { group: SECTOR_COMPARISON_GROUP, base: "pace-ahead-slower" },
  { group: SECTOR_COMPARISON_GROUP, base: "pace-ahead-quicker" },
  { group: SECTOR_COMPARISON_GROUP, base: "pace-behind-quicker" },
  { group: SECTOR_COMPARISON_GROUP, base: "pace-behind-slower" },
  { group: SECTOR_COMPARISON_GROUP, base: "gain-most" },
  { group: SECTOR_COMPARISON_GROUP, base: "sector-worth" },
];
