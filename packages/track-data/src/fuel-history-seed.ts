/**
 * Loading a car's stored fuel laps for the session (issue #1081): when the
 * loader is asked and which of its laps are still news. The sim-neutral half
 * of the seeding, as `pit-lane-learner.ts` is for the landmarks: a sim's
 * translator owns the identity and the buffer the laps go into, and calls this
 * every tick.
 *
 * It does no IO and reads no clock: the loader is a callback, `now` is the
 * caller's, and an outcome is returned for the caller to act on and to log.
 */
import { type FuelCarIdentity, type FuelHistoryLap, isFuelHistoryLap } from "./fuel-history.js";
import { isLoadRetryDue, type LoadRetry, nextLoadRetry } from "./load-retry.js";
import type { PitLaneTrackIdentity } from "./pit-lane-landmarks.js";

/**
 * What a loader answers when the stored laps exist but cannot be read right
 * now (a lock, a scanner): ask again later, unlike `null`, which is final.
 */
export const FUEL_LAPS_UNAVAILABLE = "unavailable";

/** The car and track a history belongs to. */
export type FuelHistoryIdentity = { track: PitLaneTrackIdentity; car: FuelCarIdentity };

/**
 * Where the plugin's store hands over the stored laps of a car at a track,
 * oldest first: `null` when there are none, {@link FUEL_LAPS_UNAVAILABLE} when
 * they cannot be read yet.
 */
export type FuelLapsLoader = (
  track: PitLaneTrackIdentity,
  car: FuelCarIdentity,
) => readonly FuelHistoryLap[] | null | typeof FUEL_LAPS_UNAVAILABLE;

/** What a buffer has been seeded for. A new one ({@link createFuelHistorySeed}) asks for the laps again. */
export type FuelHistorySeed = {
  /** The identity as last handed in; `null` = not seeded. */
  identity: FuelHistoryIdentity | null;
  /** When the loader was first asked for {@link identity}, epoch ms. */
  askedAt: number;
  /** Set while the loader's last answer was {@link FUEL_LAPS_UNAVAILABLE}. */
  retry: LoadRetry | null;
};

/** A seed that has asked for nothing yet. */
export function createFuelHistorySeed(): FuelHistorySeed {
  return { identity: null, askedAt: 0, retry: null };
}

/**
 * Whether two identities are one history: the sim, the track and the car, by
 * id. A renamed car or a changed track version keeps its laps.
 */
export function isSameFuelHistory(a: FuelHistoryIdentity, b: FuelHistoryIdentity): boolean {
  return a.track.sim === b.track.sim && a.track.trackId === b.track.trackId && a.car.carId === b.car.carId;
}

/**
 * What {@link loadFuelHistorySeed} did.
 *
 * - `kept`: nothing to do. No identity yet, this one is already loaded, or a
 *   retry is not due.
 * - `loaded`: the stored laps to put before whatever the buffer holds, oldest
 *   first; empty when there are none.
 * - `threw`: the loader threw. Not asked again for this identity.
 * - `unavailable`: ask again in `retryInMs`; `attempt` counts the answers in a
 *   row, so a caller can warn on the first alone.
 */
export type FuelHistorySeedLoad =
  | { kind: "kept" }
  | { kind: "loaded"; laps: readonly FuelHistoryLap[] }
  | { kind: "threw"; error: unknown }
  | { kind: "unavailable"; attempt: number; retryInMs: number };

const KEPT: FuelHistorySeedLoad = { kind: "kept" };

/**
 * Ask for the stored laps of `identity`, once per identity and again on a
 * back-off while they cannot be read.
 *
 * A load that a retry answers leaves out the laps that ended since the first
 * ask: the store merges this process's unwritten laps into its answer, and
 * those are in the buffer already.
 *
 * @param now The caller's clock, epoch ms.
 */
export function loadFuelHistorySeed(
  seed: FuelHistorySeed,
  identity: FuelHistoryIdentity | null,
  loader: FuelLapsLoader | null,
  now: number,
): FuelHistorySeedLoad {
  if (identity === null) return KEPT;

  const same = seed.identity !== null && isSameFuelHistory(seed.identity, identity);
  const retry = same ? seed.retry : null;

  // Taken even when nothing is loaded: laps are recorded under it, and one
  // recorded under a track's former name or length would read as another
  // track's file to the store.
  seed.identity = identity;

  // A clock set back while a retry waits moves the mark with it, or a lap that
  // ended since would pass for an older one and count twice.
  if (!same || now < seed.askedAt) seed.askedAt = now;

  if (same && (retry === null || !isLoadRetryDue(retry, now))) return KEPT;

  // Set only by the unavailable answer: a loader that throws is not asked again.
  seed.retry = null;

  let answer: ReturnType<FuelLapsLoader>;

  try {
    answer = loader === null ? null : loader({ ...identity.track }, { ...identity.car });
  } catch (error: unknown) {
    return { kind: "threw", error };
  }

  if (answer === FUEL_LAPS_UNAVAILABLE) {
    seed.retry = nextLoadRetry(retry, now);

    return { kind: "unavailable", attempt: seed.retry.attempts, retryInMs: seed.retry.delayMs };
  }

  const laps = (answer ?? []).filter(isFuelHistoryLap);

  return {
    kind: "loaded",
    laps: retry === null ? laps : laps.filter((lap) => Date.parse(lap.endedAt) < seed.askedAt),
  };
}
