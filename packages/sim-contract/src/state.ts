/**
 * The state a sim fills and every button and callout reads (#714).
 *
 * - A field holds the final answer. Which of a sim's sources counts in which
 *   phase is decided where the field is filled, never by a reader.
 * - `null` is "not available", now or on this car. Never 0 or a sentinel. A
 *   whole state of `null` is "no sim".
 * - Units are fixed: m/s, metres, litres, °C, seconds, and shares as 0 to 1. A
 *   setting without a unit is the number the car shows.
 * - A field is added when a reader needs it, with its entry in
 *   `STATE_FIELDS`. A group is added with its first field.
 */

/** The driver's own car. */
export interface CarState {
  /** Whether traction control is on, or `null` when the car has none or doesn't say. */
  readonly tractionControlOn: boolean | null;
  /** Traction control 1 as the car shows it, or `null` when the car has none. */
  readonly tractionControl1: number | null;
  /** Traction control 2 as the car shows it, or `null` when the car has none. */
  readonly tractionControl2: number | null;
  /** Traction control 3 as the car shows it, or `null` when the car has none. */
  readonly tractionControl3: number | null;
  /** Traction control 4 as the car shows it, or `null` when the car has none. */
  readonly tractionControl4: number | null;
}

/** The replay on screen. */
export interface ReplayState {
  /**
   * How fast it plays: 1 as it was driven, 0.25 a quarter of it, negative
   * backwards, 0 paused. A speed just asked for counts at once, before the sim
   * reports it. `null` when the sim doesn't say.
   */
  readonly speed: number | null;
  /** Whether it has a race whose start can be jumped to, or `null` when the sim doesn't say. */
  readonly hasRace: boolean | null;
}

/**
 * Everything a sim says, in groups. One object is one moment: a change is a new
 * object, never a changed one. An object read in the middle of an update is
 * replaced once the update has settled, so compare values, not objects.
 */
export interface SimState {
  readonly car: CarState;
  readonly replay: ReplayState;
}

/** The name of a {@link SimState} group. */
export type SimStateGroup = keyof SimState;
