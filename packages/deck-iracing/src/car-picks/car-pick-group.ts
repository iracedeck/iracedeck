/**
 * The camera group a car pick takes along (#1989, decision 2 of
 * `docs/superpowers/specs/2026-12-23-issue-1989-auto-group-speed.md`).
 *
 * iRacing's camera broadcast names the car and the group in one message, so a
 * pick of a car by number can change both in one cut. The car picks
 * (`car-picks.ts`) ask here, as their send goes out, whether something wants
 * the group changed with the car; Auto Group on Car Change is the one source,
 * while it is on. A seam rather than an import, since the picks are
 * shared by several actions and know nothing of the automation.
 */

/** A pick's answer from the source: the group to send, and how the send ended. */
export interface CarPickGroup {
  /** The camera group to send with the car, or null to send the pick as it is. */
  readonly groupNum: number | null;
  /** Called once the broadcast went out, with what the SDK returned. */
  sent(success: boolean): void;
}

/**
 * Answers a pick of the car with this `CarNumberRaw`, or of one the pick could
 * not name (null); null when it has nothing to say about it. A pick that asks
 * for a camera group of its own (`ownGroup`, #2023) goes out with that one
 * whatever the answer: it asks so that the source knows of it.
 */
export type CarPickGroupSource = (carNumberRaw: number | null, ownGroup: number | null) => CarPickGroup | null;

let source: CarPickGroupSource | null = null;

/** Sets the one source, or clears it with null. */
export function setCarPickGroupSource(next: CarPickGroupSource | null): void {
  source = next;
}

/** The source's answer for a pick of this car (null when it is not known), asked as the pick goes out. */
export function carPickGroup(carNumberRaw: number | null, ownGroup: number | null = null): CarPickGroup | null {
  return source === null ? null : source(carNumberRaw, ownGroup);
}
