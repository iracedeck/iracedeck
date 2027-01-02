/**
 * Which of a session's two limits ends it, its laps or its clock, when it can
 * have both.
 *
 * In a race the two are compared in the leader's line crossings. The lap count
 * is one already. The clock doesn't end a race by itself: the leader drives on
 * to the line, and in some games one lap more.
 */

/** What is left of a session, and how fast its leader goes. */
export type SessionEndInput = {
  isRace: boolean;
  /** Laps to go, the one under way included; null = unknown or no such limit. */
  lapsLeft: number | null;
  /** Seconds left on the clock, 0 once it has run out; null = unknown or no such limit. */
  secondsLeft: number | null;
  /** The race's leader; null = nobody leads, or they have no racing lap done yet that can be trusted. */
  leader: {
    /** Where they are on the lap, 0 to 1; null = unknown. */
    lapFraction: number | null;
    /** Lap times (s); null = none. */
    lastLap: number | null;
    bestLap: number | null;
  } | null;
  /** Whether the race goes on for one more lap after the leader first crosses the line on an empty clock. */
  hasLapAfterClock: boolean;
};

/**
 * Which of a car's crossings of the line from now is the first at or after
 * `seconds`: its k-th comes at `(k - lapFraction) * lapSeconds`.
 *
 * @param toleranceLaps - Moves a near tie to the later crossing
 */
export function crossingAfter(
  seconds: number,
  lapSeconds: number,
  lapFraction: number,
  toleranceLaps: number = 0,
): number {
  return Math.ceil(seconds / lapSeconds + lapFraction + toleranceLaps);
}

/**
 * What ends a race, or `null` when neither limit is known. `"unknown"`: both
 * are, and the leader has no lap time yet to tell the clock by.
 *
 * For a clock that still runs: on an empty one it can't tell whether the leader
 * has crossed the line since.
 *
 * The leader's faster lap counts, the last or the best: one slowed by a stop
 * or a caution would end the race on the clock when it doesn't. A tie is the
 * laps', which count down for certain.
 */
export function raceEndsOn(input: Omit<SessionEndInput, "isRace">): "laps" | "time" | "unknown" | null {
  const { lapsLeft, secondsLeft, leader, hasLapAfterClock } = input;

  if (lapsLeft === null || secondsLeft === null) {
    if (lapsLeft !== null) return "laps";

    return secondsLeft !== null ? "time" : null;
  }

  const laps = [leader?.lastLap, leader?.bestLap].filter((lap) => typeof lap === "number" && lap > 0) as number[];

  if (laps.length === 0) return "unknown";

  // The leader has a crossing to go wherever they are, with the clock on 0 too.
  const last = Math.max(1, crossingAfter(secondsLeft, Math.min(...laps), leader?.lapFraction ?? 0));
  const crossings = last + (hasLapAfterClock ? 1 : 0);

  return lapsLeft <= crossings ? "laps" : "time";
}

/**
 * What ends the session first, for showing: `null` only when neither limit is
 * known.
 *
 * Outside a race nobody leads, so the laps stand while there are any. With
 * none left a race is over, but another session may go on until its clock
 * ends. In a race the laps also stand until the leader's pace is known. A
 * clock that has run out after that is what ends it.
 */
export function sessionEndsOn(input: SessionEndInput): "laps" | "time" | null {
  const { isRace, lapsLeft, secondsLeft } = input;

  if (lapsLeft === null || secondsLeft === null)
    return lapsLeft !== null ? "laps" : secondsLeft !== null ? "time" : null;

  if (lapsLeft === 0) return isRace ? "laps" : "time";

  if (!isRace) return "laps";

  // Before the leader has a racing lap a clock on 0 may not have started.
  if (secondsLeft === 0 && input.leader !== null) return "time";

  const end = raceEndsOn(input);

  return end === "unknown" ? "laps" : end;
}
