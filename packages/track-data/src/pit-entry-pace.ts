/**
 * Whether the player is slowing for the pits, judged by how they usually drive
 * the same stretch of road (issue #2066).
 *
 * At a few tracks (Oran Park) the racing line runs through the sim's pit
 * approach zone, so being in the zone says nothing, and waiting for the
 * pit-road line is too late for the limiter reminder. What does say something
 * is a car that brakes hard where its driver normally speeds up.
 *
 * - **The stretch** runs from {@link PIT_ENTRY_RUN_UP_M} before the learned
 *   start of the zone to {@link PIT_ENTRY_ZONE_M} after it, or past the pit-road line on a longer
 *   approach. The speed is kept
 *   at a mark every {@link PIT_ENTRY_MARK_M}, interpolated between two ticks,
 *   so a sim with 5 updates a second is measured like one with 60.
 * - **A pass** is one drive along all of it without pitting. It counts once
 *   the car has stayed on the track for {@link PIT_ENTRY_SETTLE_S} after it.
 *   Not one that began just out of the pits, during which the translator said
 *   "don't judge now", or on which the car was moved rather than driven.
 * - **The usual speed** is the median at each mark over the last
 *   {@link PIT_ENTRY_PASSES} passes, known from {@link PIT_ENTRY_MIN_PASSES}
 *   on. Following the latest laps keeps worn tires, rain and fuel saving from
 *   reading as a pit stop.
 * - **Slowing for the pits** is {@link PIT_ENTRY_SPEED_LOSS_MPS} lost over the
 *   last {@link PIT_ENTRY_SPEED_LOSS_M}, where the usual speed does not fall.
 *
 * A translator holds one {@link PitEntryPace} and steps it on every live tick,
 * at every track, so that the usual speed is there when the track turns out to
 * need it. It puts an empty one in its place at a disconnect, another track or
 * another car, and at nothing else: a practice teaches the race after it.
 * Whether the car is in the zone, whether an entry is confirmed, and every
 * sign of "don't judge now" are the translator's to read. This module does no
 * IO and reads no clock.
 *
 * Design: `docs/superpowers/specs/2026-12-27-issue-2066-pit-entry-by-pace.md`.
 */
import { pitLaneSignedDeltaPct } from "./pit-lane-landmarks.js";

/** How far before the start of the zone the stretch begins: a car already braking there is judged on its first tick in the zone. */
export const PIT_ENTRY_RUN_UP_M = 150;

/**
 * How far past the start of the zone it was laid out from the stretch goes at least. Enough
 * to reach the pit-road line at Oran Park South, up to 147 m on (30 December
 * 2026, #2227). Where the line is learned and further on, the stretch goes
 * {@link PIT_ENTRY_PAST_LINE_M} past it instead, up to {@link PIT_ENTRY_MAX_ZONE_M}.
 */
export const PIT_ENTRY_ZONE_M = 200;

/** How far past the learned pit-road line the stretch goes on a long approach, so that a line that moves a little stays on it. */
export const PIT_ENTRY_PAST_LINE_M = 20;

/** The longest zone the stretch covers: the longest approach learned so far is 502 m, at Misano. */
export const PIT_ENTRY_MAX_ZONE_M = 600;

/**
 * How far a car drives in the zone before the distance alone confirms its
 * entry, in metres, the same for the player and every other car (#1728). It
 * gives most of a long approach back (443 m at Bathurst, 502 m at Misano); on
 * the short ones the pit-road line comes first.
 *
 * A known limit: a sim may paint the zone past some pit exits too, and a car
 * that drives on in it for this far is taken for a pitting one. One car did at
 * Spa: some 500 m beyond the blend line, without pitting. Back on the track it
 * says nothing of the pit entry (`isPastPitEntry`, `pit-zone.ts`).
 */
export const PIT_ENTRY_CONFIRM_M = 100;

/** The distance between two marks of the stretch. */
export const PIT_ENTRY_MARK_M = 5;

/** Passes kept for the usual speed. */
export const PIT_ENTRY_PASSES = 5;

/** Passes from which on the usual speed is known. */
export const PIT_ENTRY_MIN_PASSES = 2;

/** How long the car stays on the track after the stretch before the pass counts, in seconds. */
export const PIT_ENTRY_SETTLE_S = 5;

/** How long after the car left pit road neither a pass nor an early call can begin, in seconds. */
export const PIT_ENTRY_REJOIN_S = 20;

/** How long a "don't judge now" lasts after its last sign, in seconds. */
export const PIT_ENTRY_HOLD_S = 3;

/**
 * How close a car ahead, in any lane, says "don't judge now", in metres. A
 * translator compares it with its sim's own distance. Replayed over two races
 * at Paul Ricard (27 December 2026) with the zone laid out at every hundredth
 * of the lap, 2,438 passes in all: no limit makes 17 false calls, 15 m makes 9
 * and 30 m makes 3, all of one braking point with the nearest car 83 m away.
 */
export const PIT_ENTRY_CLEAR_AHEAD_M = 30;

/** The distance the speed loss is measured over. */
export const PIT_ENTRY_SPEED_LOSS_M = 15;

/**
 * The speed lost over {@link PIT_ENTRY_SPEED_LOSS_M} that is a car slowing for
 * the pits. In two recordings at Oran Park (25 and 27 December 2026) ten stops
 * lost 6.2 to 11.6 m/s there and a lift-and-coast lap 1.0.
 */
export const PIT_ENTRY_SPEED_LOSS_MPS = 3;

/** How far below the usual speed a car enters the zone by mistake rather than on the racing line, as a fraction. */
export const PIT_ENTRY_SLOW_FRACTION = 0.1;

/**
 * How far the learned start of the zone may move before the stretch is laid
 * out again and the passes start over. The speeds are kept by position on the
 * lap, so a start that moves makes none of them wrong; the stretch only has to
 * go on covering the zone. At Oran Park South cars enter the zone up to 65 m
 * apart, by their line through the corner, and the learned start moves with
 * them (#2227).
 */
export const PIT_ENTRY_START_TOLERANCE_M = 100;

/** The longest gap between two ticks a speed is interpolated across, in seconds: a longer one is a break in the drive. */
const MAX_TICK_GAP_S = 1;

/** How much further than its speed allows a car may move between two ticks and still have been driven. */
const POSITION_SLACK_M = 10;

/** One tick of the player's car, as a translator reads it. */
export type PitEntryPaceReading = {
  /** The car's lap fraction; `null` when unknown. */
  pct: number | null;
  /** Its speed in m/s; `null` when unknown. */
  speedMps: number | null;
  /** The sim's clock in seconds; `null` when unknown. */
  timeS: number | null;
  /** The track length in metres; `null` when unknown. */
  trackLengthM: number | null;
  /** The learned start of the zone under this track length, as a lap fraction; `null` when not published: the last one then stands. */
  zoneStartPct: number | null;
  /** The learned pit-road line, likewise; `null` when not published. */
  pitRoadStartPct: number | null;
  /** Whether the car is on the racing surface, the zone and the ground beside the track excluded. */
  onTrack: boolean;
  /** Whether the car is in the approach zone. */
  inZone: boolean;
  /** Whether the car is in the pits, or its entry was confirmed and it has not been back on the track since. */
  entered: boolean;
  /** How long ago the car last left pit road, in seconds; `null` when not seen to. */
  sincePitRoadS: number | null;
  /** Whether the racing line is known to run through the zone at this track. */
  zoneClipped: boolean;
  /** Whether the player has completed the first racing lap; always outside a race. */
  firstRacingLapDone: boolean;
  /** "Don't judge now": a car close by, a flag, an incident, or a sign of those that is missing. */
  hold: boolean;
};

/** Which signs of a pit entry count on this tick, short of its confirmation. */
export type PitEntrySigns = {
  /**
   * An arrival in the zone is a pit entry by itself. Not where the racing line
   * runs through it, and at no track before the first racing lap is done: lap 1
   * is where cars are pushed wide, and hardly anyone pits at the end of it.
   */
  atZoneEdge: boolean;
  /**
   * The car is slowing for the pits. Asked only where the zone's edge says
   * nothing because of the racing line. It is judged on the run-up too, so that
   * the first tick in the zone has its answer; it means a pit entry only while
   * the car is in the zone and its entry still open.
   */
  slowing: boolean;
};

/** No sign counts: the entry waits for its confirmation. */
export const NO_PIT_ENTRY_SIGNS: PitEntrySigns = Object.freeze({ atZoneEdge: false, slowing: false });

/**
 * How far a car must drive in the zone before that confirms its entry; `null`
 * where no distance does, since the racing line runs through the zone (#2227).
 * At Oran Park South it stays in it for up to some 135 m of the 140 m to the
 * pit-road line, so no number tells a clip from a stop.
 */
export function pitEntryConfirmDistanceM(zoneClipped: boolean): number | null {
  return zoneClipped ? null : PIT_ENTRY_CONFIRM_M;
}

/** Within how long a car slowing for the pits is confirmed by {@link PIT_ENTRY_CONFIRM_M}, in seconds: it takes 4 to 6. */
export const PIT_ENTRY_CONFIRM_WAIT_S = 10;

/** The same where only the pit-road line confirms it, some 20 s on the longest approach learned so far (502 m, at Misano). */
export const PIT_ENTRY_LINE_WAIT_S = 25;

/**
 * The longest a pit entry takes from the edge of the zone to its confirmation,
 * in seconds: how long a reader that asks "was that a car on its way in?" has
 * to wait.
 *
 * @param confirmDistanceM {@link pitEntryConfirmDistanceM}'s answer
 */
export function pitEntryConfirmWaitS(confirmDistanceM: number | null): number {
  return confirmDistanceM === null ? PIT_ENTRY_LINE_WAIT_S : PIT_ENTRY_CONFIRM_WAIT_S;
}

/** How the car's speed on entering the zone compared with the usual one there. */
export type PitZoneEntryPace = "usual" | "slow" | "unknown";

/** One drive along the stretch, in progress. */
type PitEntryDrive = {
  /** The speed at each mark reached so far, m/s. */
  speeds: number[];
  /** Whether nothing yet keeps it from being a pass. */
  clean: boolean;
};

/** What is known of how the player drives the stretch at one track in one car. */
export type PitEntryPace = {
  /** The lap fraction the stretch begins at, its length, and the zone start it was laid out from; `null` before the first drive. */
  stretch: { startPct: number; lengthM: number; zoneStartPct: number; trackLengthM: number } | null;
  /** The speeds at the marks of the last passes, oldest first. One from before the stretch grew ends earlier. */
  passes: number[][];
  /** The median of {@link passes} at each mark that enough of them have; `null` until there is one. */
  usual: number[] | null;
  drive: PitEntryDrive | null;
  /** A finished drive that has not settled yet, and how long the car has been on the track since. */
  settling: { speeds: number[]; onTrackS: number } | null;
  /** The last tick with a position, a speed and a time. */
  last: { pct: number; speedMps: number; timeS: number } | null;
  /** When "don't judge now" was last said, on the sim's clock. */
  heldAtS: number | null;
  /** The zone entry the car is on or was last on; `null` before the first one. */
  zoneEntry: { inZone: boolean; judged: boolean; pace: PitZoneEntryPace } | null;
};

/** Nothing known: a new connection, another track or another car. */
export function createPitEntryPace(): PitEntryPace {
  return {
    stretch: null,
    passes: [],
    usual: null,
    drive: null,
    settling: null,
    last: null,
    heldAtS: null,
    zoneEntry: null,
  };
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;

  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/** The speed `offsetM` into the stretch, between the marks around it; `null` where there is none. */
function speedAt(speeds: readonly number[] | null, offsetM: number): number | null {
  if (speeds === null || offsetM < 0) return null;

  const at = offsetM / PIT_ENTRY_MARK_M;
  const before = speeds[Math.floor(at)];
  const after = speeds[Math.ceil(at)];

  if (before === undefined || after === undefined) return null;

  return before + (after - before) * (at - Math.floor(at));
}

/** How far past the start of the zone the pit-road line is; 0 when it is not known, or too far to be this zone's. */
function zoneToLineM(zoneStartPct: number, pitRoadStartPct: number | null, trackLengthM: number): number {
  if (pitRoadStartPct === null) return 0;

  const lineM = pitLaneSignedDeltaPct(zoneStartPct, pitRoadStartPct) * trackLengthM;

  return lineM > PIT_ENTRY_MAX_ZONE_M ? 0 : lineM;
}

/** How long a stretch must be to end {@link PIT_ENTRY_PAST_LINE_M} past a line `lineM` after its start, in whole marks. */
function lengthToLineM(lineM: number): number {
  return Math.ceil((lineM + PIT_ENTRY_PAST_LINE_M) / PIT_ENTRY_MARK_M) * PIT_ENTRY_MARK_M;
}

/**
 * Lay the stretch out from where the zone starts. A start that moved far starts
 * the passes over; a pit-road line learned beyond the end only makes the
 * stretch longer, since the speeds before it stay true.
 */
function layOutStretch(
  memory: PitEntryPace,
  zoneStartPct: number,
  pitRoadStartPct: number | null,
  trackLengthM: number,
): NonNullable<PitEntryPace["stretch"]> {
  const { stretch } = memory;
  const lineM = zoneToLineM(zoneStartPct, pitRoadStartPct, trackLengthM);

  if (stretch !== null) {
    const startMovedM = pitLaneSignedDeltaPct(stretch.zoneStartPct, zoneStartPct) * trackLengthM;
    const fits = stretch.trackLengthM === trackLengthM && Math.abs(startMovedM) <= PIT_ENTRY_START_TOLERANCE_M;

    if (fits && (memory.passes.length > 0 || memory.drive !== null || memory.settling !== null)) {
      const lineAtM = PIT_ENTRY_RUN_UP_M + startMovedM + lineM;

      if (lineM > 0 && lineAtM > stretch.lengthM) stretch.lengthM = lengthToLineM(lineAtM);

      return stretch;
    }

    if (!fits) {
      memory.passes = [];
      memory.usual = null;
      memory.drive = null;
      memory.settling = null;
    }
  }

  memory.stretch = {
    startPct: (((zoneStartPct - PIT_ENTRY_RUN_UP_M / trackLengthM) % 1) + 1) % 1,
    lengthM: Math.max(PIT_ENTRY_RUN_UP_M + PIT_ENTRY_ZONE_M, lengthToLineM(PIT_ENTRY_RUN_UP_M + lineM)),
    zoneStartPct,
    trackLengthM,
  };

  return memory.stretch;
}

/** The median speed at each mark, as far as {@link PIT_ENTRY_MIN_PASSES} passes go; `null` when they don't. */
function usualOf(passes: readonly (readonly number[])[]): number[] | null {
  const usual: number[] = [];

  for (;;) {
    const there = passes.map((speeds) => speeds[usual.length]).filter((speed) => speed !== undefined);

    if (there.length < PIT_ENTRY_MIN_PASSES) return usual.length > 0 ? usual : null;

    usual.push(median(there));
  }
}

/** Let a finished drive count as a pass once the car has stayed on the track. */
function settle(memory: PitEntryPace, reading: PitEntryPaceReading, elapsedS: number): void {
  const { settling } = memory;

  if (settling === null) return;

  if (reading.entered) {
    memory.settling = null;

    return;
  }

  settling.onTrackS = reading.onTrack ? settling.onTrackS + elapsedS : 0;

  if (settling.onTrackS < PIT_ENTRY_SETTLE_S) return;

  memory.passes = [...memory.passes, settling.speeds].slice(-PIT_ENTRY_PASSES);
  memory.usual = usualOf(memory.passes);
  memory.settling = null;
}

/** Take in one live tick of the player's car, and say which signs of a pit entry count on it. */
export function stepPitEntryPace(memory: PitEntryPace, reading: PitEntryPaceReading): PitEntrySigns {
  // Stepped at every track: the usual speed is there when the track turns out to need it.
  const slowing = stepSpeeds(memory, reading);
  const { zoneClipped, firstRacingLapDone } = reading;

  return { atZoneEdge: firstRacingLapDone && !zoneClipped, slowing: firstRacingLapDone && zoneClipped && slowing };
}

/** Follow the car along the stretch; whether it is slowing for the pits on this tick. */
function stepSpeeds(memory: PitEntryPace, reading: PitEntryPaceReading): boolean {
  const { pct, speedMps, timeS, trackLengthM } = reading;
  // Cars entering the zone at several places can leave no start published for a while: the last one stands.
  const laidOut = memory.stretch?.trackLengthM === trackLengthM ? memory.stretch.zoneStartPct : null;
  const zoneStartPct = reading.zoneStartPct ?? laidOut;

  if (timeS !== null) {
    // Said later than now: the sim's clock started over.
    if (reading.hold || (memory.heldAtS !== null && memory.heldAtS > timeS)) memory.heldAtS = timeS;
  }

  if (pct === null || speedMps === null || timeS === null || trackLengthM === null || zoneStartPct === null) {
    memory.last = null;
    memory.drive = null;
    memory.settling = null;
    noteZoneEntry(memory, reading, null);

    return false;
  }

  const { last } = memory;
  const held = memory.heldAtS !== null && timeS - memory.heldAtS <= PIT_ENTRY_HOLD_S;
  const elapsedS = last === null ? Number.NaN : timeS - last.timeS;
  const movedM = last === null ? Number.NaN : pitLaneSignedDeltaPct(last.pct, pct) * trackLengthM;
  const driven =
    last !== null &&
    elapsedS >= 0 &&
    elapsedS <= MAX_TICK_GAP_S &&
    movedM >= 0 &&
    movedM <= Math.max(last.speedMps, speedMps) * elapsedS + POSITION_SLACK_M;

  memory.last = { pct, speedMps, timeS };

  if (!driven) {
    memory.drive = null;
    memory.settling = null;
  } else {
    settle(memory, reading, elapsedS);
  }

  const { startPct, lengthM } = layOutStretch(memory, zoneStartPct, reading.pitRoadStartPct, trackLengthM);
  const marks = lengthM / PIT_ENTRY_MARK_M + 1;
  const nearestM = pitLaneSignedDeltaPct(startPct, pct) * trackLengthM;
  // Forward from the start of the stretch, which on a short oval is more than half a lap long.
  const offsetM = nearestM < 0 && memory.drive !== null ? nearestM + trackLengthM : nearestM;

  noteZoneEntry(memory, reading, nearestM < 0 ? nearestM + trackLengthM : nearestM);

  if (!driven) return false;

  const lastOffsetM = offsetM - movedM;

  if (memory.drive === null && lastOffsetM < 0 && offsetM >= 0 && offsetM < lengthM) {
    const justOut = reading.sincePitRoadS !== null && reading.sincePitRoadS < PIT_ENTRY_REJOIN_S;

    memory.drive = { speeds: [], clean: !justOut };
  }

  const { drive } = memory;

  if (drive === null) return false;

  if (held || reading.entered) drive.clean = false;

  for (let mark = drive.speeds.length; mark < marks && mark * PIT_ENTRY_MARK_M <= offsetM; mark++) {
    const share = movedM === 0 ? 1 : (mark * PIT_ENTRY_MARK_M - lastOffsetM) / movedM;

    drive.speeds.push(last.speedMps + (speedMps - last.speedMps) * share);
  }

  const slowing = !held && isSlowingForPits(drive.speeds, memory.usual, offsetM, speedMps);

  if (drive.speeds.length === marks) {
    memory.settling = drive.clean ? { speeds: drive.speeds, onTrackS: 0 } : null;
    memory.drive = null;
  }

  return slowing;
}

function isSlowingForPits(
  speeds: readonly number[],
  usual: readonly number[] | null,
  offsetM: number,
  speedMps: number,
): boolean {
  const from = offsetM - PIT_ENTRY_SPEED_LOSS_M;
  const before = speedAt(speeds, from);
  const usualBefore = speedAt(usual, from);
  const usualNow = speedAt(usual, offsetM);

  if (before === null || usualBefore === null || usualNow === null) return false;

  return before - speedMps >= PIT_ENTRY_SPEED_LOSS_MPS && usualNow >= usualBefore;
}

/** Compare the speed with the usual one as the car enters the zone: on the first tick there that has every value. */
function noteZoneEntry(memory: PitEntryPace, reading: PitEntryPaceReading, offsetM: number | null): void {
  if (!reading.inZone) {
    if (memory.zoneEntry !== null) memory.zoneEntry.inZone = false;

    return;
  }

  if (memory.zoneEntry?.inZone === true && memory.zoneEntry.judged) return;

  const judged = offsetM !== null && reading.speedMps !== null;
  const usual = judged ? speedAt(memory.usual, offsetM) : null;
  let pace: PitZoneEntryPace = "unknown";

  if (usual !== null && reading.speedMps !== null) {
    pace = reading.speedMps <= usual * (1 - PIT_ENTRY_SLOW_FRACTION) ? "slow" : "usual";
  }

  memory.zoneEntry = { inZone: true, judged, pace };
}

/**
 * How the player's last drive into the zone compared with their usual speed
 * there. One that was `slow` was a mistake, not the racing line, so its clip
 * says nothing about the track; `unknown` while the usual speed is.
 */
export function lastZoneEntryPace(memory: PitEntryPace): PitZoneEntryPace {
  return memory.zoneEntry?.pace ?? "unknown";
}
