/**
 * When a pit entry that was called will not happen after all (#2034): the
 * driver stayed out, or the racing line only clipped the entry zone.
 *
 * Coming back onto the track proves nothing yet, since a car can waver over
 * the zone's edge on its way in. So an entry is off once the car has been on
 * the track long enough, or has sped up there as no car on its way into the
 * pits does. Reaching pit road closes the entry, and so does leaving the
 * world: neither is a driver staying out.
 *
 * It works on times and never counts readings, so it answers the same however
 * often a sim reports.
 */

/** Faster than its slowest since it came back onto the track by this much (m/s, about 11 km/h), the car is not pitting. */
export const PIT_ABANDON_SPEED_GAIN_MPS = 3;

/** This long on the track (seconds) the car is not pitting, whatever its speed: it may be flat out already, or held up. */
export const PIT_ABANDON_ON_TRACK_S = 2;

/** Where the player's car is, as far as a pit entry goes. */
export type PitEntryPlace = "track" | "entry-zone" | "off-track" | "in-pits-or-gone";

/** One reading of the player's car. */
export type PitEntryReading = {
  /** A pit entry was called on this reading. */
  wasCalled: boolean;
  place: PitEntryPlace;
  /** m/s; `null` when the sim gives none, and then only the time on the track counts. */
  speedMps: number | null;
  /** Session time in seconds; `null` when the sim gives none, and then only the speed counts. */
  sessionTimeS: number | null;
};

/** The called entry being followed. */
export type PitEntryAbandonedState = {
  /** An entry was called, and the car has neither reached the pits nor stayed out. */
  isOpen: boolean;
  /** Seconds on the track since the car was last in the entry zone. */
  onTrackS: number;
  /** Its slowest on the track since then, m/s; `null` before the first reading. */
  slowestMps: number | null;
  /** The last reading was on the track, so the time up to this one counts. */
  wasOnTrack: boolean;
  /** The last session time read. */
  lastTimeS: number | null;
};

/** No entry called. */
export function createPitEntryAbandonedState(): PitEntryAbandonedState {
  return { isOpen: false, ...notBackOnTrack(), lastTimeS: null };
}

function notBackOnTrack(): Pick<PitEntryAbandonedState, "onTrackS" | "slowestMps" | "wasOnTrack"> {
  return { onTrackS: 0, slowestMps: null, wasOnTrack: false };
}

/** Follow a called entry. `true` on the one reading on which it is off. */
export function stepPitEntryAbandoned(state: PitEntryAbandonedState, reading: PitEntryReading): boolean {
  const { wasCalled, place, speedMps, sessionTimeS } = reading;
  const isClockStill = sessionTimeS !== null && sessionTimeS === state.lastTimeS;

  // A pause, or the same reading twice: nothing has happened since.
  if (isClockStill && !wasCalled) return false;

  const elapsed = sessionTimeS === null || state.lastTimeS === null ? 0 : sessionTimeS - state.lastTimeS;

  if (sessionTimeS !== null) state.lastTimeS = sessionTimeS;

  if (wasCalled) Object.assign(state, notBackOnTrack(), { isOpen: true });

  if (!state.isOpen) return false;

  // Another session, or time taken back: what was being followed is gone.
  if (place === "in-pits-or-gone" || (elapsed < 0 && !wasCalled)) {
    Object.assign(state, notBackOnTrack(), { isOpen: false });

    return false;
  }

  // Back in the zone both measures start over. Off the track they hold: a car
  // can run wide on its way in.
  if (place === "entry-zone") Object.assign(state, notBackOnTrack());

  if (place !== "track") {
    state.wasOnTrack = false;

    return false;
  }

  if (state.wasOnTrack) state.onTrackS += elapsed;

  if (speedMps !== null) state.slowestMps = Math.min(speedMps, state.slowestMps ?? speedMps);

  const gained = speedMps === null || state.slowestMps === null ? 0 : speedMps - state.slowestMps;
  const isOff = gained >= PIT_ABANDON_SPEED_GAIN_MPS || state.onTrackS >= PIT_ABANDON_ON_TRACK_S;

  // Without a time, this reading cannot start a stretch to be counted.
  state.wasOnTrack = sessionTimeS !== null;

  if (isOff) Object.assign(state, notBackOnTrack(), { isOpen: false });

  return isOff;
}
