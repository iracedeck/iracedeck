/**
 * Self-managed running order (issue #603).
 *
 * iRacing zeroes a car's `CarIdxLapCompleted` / `CarIdxLapDistPct` /
 * `CarIdxTrackSurface` to `-1` the instant the car is `NotInWorld` (proven by
 * dump-file inspection: `car8` went `lc6 dp0.142 ts3` → `lc-1 dp-1 ts-1` in a
 * single tick during a connection blip while running a lap ahead). Re-deriving
 * the running order from raw realtime telemetry on every tick therefore
 * reshuffles the player on every blip / teleport — that's the root of #603,
 * and it shows up in three guises (finishers leaving the world, tows
 * teleporting into the pit, and brief `NotInWorld` blinks of cars ahead).
 *
 * **The model.** A car's position is its last lap + distance; iRacing forgets
 * it when the car blinks out, so we remember it ourselves. We maintain a
 * per-car last-known good score from continuous on-track motion. A car's
 * **effective score** is its live `lc + dp` while it's moving normally on
 * track, and is **frozen at its last-known good value** whenever its telemetry
 * is invalid (`NotInWorld`) or has drifted discontinuously from the last-known
 * point (teleport / tow). A frozen car is held at that score until it **resumes
 * continuous forward motion while back off pit road** — at which point its
 * position rolls back to live (issue #697). The pit-road gate matters because a
 * tow drops the car in its box at a high pit-box `dp`: releasing on the first
 * creep of service would snap its rank to that pit-box score and make it jump
 * ahead of cars still racing earlier on the lap, so it is held until it drives
 * back out. Release is judged tick-to-tick, NOT by distance from the now-stale
 * anchor: a towed car returns far from where it vanished, so an anchor-proximity
 * test could never re-open and pinned the car (and the player, after their own
 * tow) at a dead position for the rest of the race.
 *
 * One rule replaces the per-symptom patches:
 *   - **Blink** (`NotInWorld` for a tick) → held at last → the player's rank
 *     doesn't move during the blip; released as soon as the car is moving again.
 *   - **Disconnect** (`NotInWorld` indefinitely) → held at last → the player
 *     passes it naturally by racing past its point; no sudden reshuffle.
 *   - **Finished** (crosses S/F, drives to garage, vanishes) → held at the
 *     finishing score (last-known just before vanishing) → the player can't
 *     pass it without finishing too. No separate checkered detection needed.
 *   - **Tow** (teleport to pit stall) → score jumps discontinuously → held at
 *     the pre-tow on-track score for the whole pit visit → released only once
 *     the car drives back out of the pit (off pit road) and is moving, so it
 *     rejoins the order at its true (dropped-back) position instead of jumping
 *     ahead at its high pit-box distance or staying pinned where it was.
 *
 * **Celebration rule** (applied by `diffOvertakes`): when the player's rank
 * improves, the gain is `fromRetirement` (no "Nice pass") iff at least one car
 * that was ahead of the player last tick (of the player's class, in a
 * multi-class race; never the pace car) is now behind them and in
 * {@link TranslatorState.positionFrozen}, or was released from it this tick
 * (#697). The class screen and the crossing test on held cars are #1758's.
 * Celebrations are reserved for genuine on-track passes of active cars.
 *
 * **The score is the line reading (issue #1742, decision 4).** At the
 * start/finish line `CarIdxLapCompleted` can step a tick before or after
 * `CarIdxLapDistPct` wraps, so the plain `lc + dp` is a whole lap off for that
 * tick (6.9999 → 7.9999 → 7.0001). Read raw, that one-tick disagreement is a
 * jump past {@link TELEPORT_THRESHOLD}: the car froze for two ticks and was
 * released into `positionJustReleased`, and the retirement latch then took a
 * pass from the overtake diff. A disagreement at the line is none of the
 * things the freeze exists to catch, so the freeze and the ranking read the
 * tick's line readings (`readCarProgress`, handed in by the live
 * line-progress step), where such a crossing is the continuous step it is. A
 * tow, a reset to the pits and a hop across the line stay discontinuities:
 * `readCarProgress` corrects only a one-lap disagreement within one tick's
 * travel of the line and leaves everything else as the plain sum, so the
 * freeze catches them as before. A car leaving the world loses its line
 * memory, and the freeze holds it across the gap on its own
 * `positionPrevScore`, a different fact that stays the freeze's. Without
 * readings (a tick the live step threw on) both read the plain sum through
 * the same core (`carProgressThisTick` in `car-progress.ts`).
 */
import { calculateRacePositions, rankRaceScores, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";

import type { TranslatorState } from "../state.js";
import { carProgressThisTick, type ProgressReadings } from "./car-progress.js";
import { isPitLaneSurface } from "./track-surface.js";

/**
 * Maximum allowed change in a car's score (`lc + dp`) since its last-known
 * anchor before we treat it as discontinuous and freeze. A car at racing speed
 * covers ~0.0003 lap per 60 Hz tick (≈ 5 m at 300 km/h on a 5 km track), so
 * 0.05 lap is ~150× max continuous motion — well below any plausible teleport
 * (a tow to the pit stall typically jumps the dp by several tenths). Also
 * comfortably above the score-jump on a natural S/F crossing (`(N+1) + 0.001`
 * vs `N + 0.999` → delta ≈ 0.002) — and the score is the line reading, so a
 * crossing on which the two arrays disagree for a tick is that same small
 * step, not a whole lap (see the module header).
 */
export const TELEPORT_THRESHOLD = 0.05;

/**
 * Whether a car is in the world this tick, and its score when it is (issue
 * #1742, decision 4): it has a race-progress reading this tick
 * ({@link carProgressThisTick}) AND its `CarIdxTrackSurface` is not
 * `NotInWorld`. The surface test stays beside the reading: a car whose
 * surface reads `NotInWorld` while its arrays still hold valid-looking values
 * is out of the world, held at its anchor rather than ranked on a stale
 * reading. A missing surface array is no evidence either way and keeps the
 * reading.
 *
 * @returns The score, or `null` when the car is not in the world
 */
function inWorldScore(
  telemetry: TelemetryData,
  trackSurface: readonly number[] | undefined,
  carIdx: number,
  readings: ProgressReadings | null | undefined,
): number | null {
  if (trackSurface?.[carIdx] === TrkLoc.NotInWorld) return null;

  return carProgressThisTick(telemetry, carIdx, readings);
}

/**
 * Update the self-managed running order from this tick's telemetry. Call once
 * per tick, before `calculateFrozenRacePositions` and `diffOvertakes`.
 *
 * Two gates, both decided from per-tick motion (issue #697):
 *   - **Freeze on teleport only.** A car that goes `NotInWorld`, or whose score
 *     jumps discontinuously in a single tick (by more than {@link
 *     TELEPORT_THRESHOLD} — a tow teleporting to the pit stall), is held at its
 *     last known racing position so nothing reshuffles around it. A car that
 *     merely slows or stops is NOT frozen — it keeps its live position and
 *     correctly loses places to cars still racing.
 *   - **Release when it's moving again AND back on the racing surface.** A frozen
 *     car is released once it resumes continuous forward motion (a small positive
 *     per-tick advance) *and* is off pit road — judged from `CarIdxTrackSurface`
 *     (no longer `InPitStall` / `AproachingPits`), the reliable pit signal, NOT
 *     `CarIdxOnPitRoad`, which real telemetry shows reading `true` for on-track
 *     cars and `false` for cars in their box. At that point its position rolls to
 *     live. The check is tick-to-tick, NOT distance from the (now stale) anchor —
 *     the old anchor-proximity test never re-opened once a towed car returned far
 *     from where it vanished, so it pinned the car (and the player, after their
 *     own tow) at a dead position for the rest of the race. The pit-road gate is
 *     what keeps a car towed into its box — where it sits at a high pit-box
 *     LapDistPct — from releasing on the first creep of service and jumping ahead
 *     of cars still racing earlier on the lap; it stays held at its on-track
 *     anchor until it drives back out.
 *
 * Cars never seen in-world (no anchor) are seeded on their first in-world tick
 * and stay unfrozen from there.
 *
 * A car's score is its line reading this tick ({@link inWorldScore}; the
 * module header says why), so a crossing on which the two arrays disagree is
 * neither frozen nor released.
 *
 * The only in-place writer of `positionLastKnownScores` / `positionFrozen`:
 * any other must clear `canonicalOrderMemo` (its invariant, `translator.ts`,
 * #711).
 *
 * @param readings - The live line-progress step's readings for THIS telemetry (`null` or omitted = none: every car is read as the plain sum, `plainCarProgress`). The caller pairs them with their telemetry; this function trusts the pairing
 */
export function updatePositionTracking(
  state: TranslatorState,
  telemetry: TelemetryData,
  readings?: ProgressReadings | null,
): void {
  const lc = telemetry.CarIdxLapCompleted;
  const dp = telemetry.CarIdxLapDistPct;

  if (!Array.isArray(lc) || !Array.isArray(dp)) return;

  const ts = telemetry.CarIdxTrackSurface as number[] | undefined;
  const length = Math.min(lc.length, dp.length);

  // Reset the one-tick "just released from frozen" signal; the release branch
  // below repopulates it so `diffOvertakes` (later this tick) can still treat a
  // tow-released car as a retirement rather than a real on-track pass (#697).
  state.positionJustReleased.clear();

  for (let i = 0; i < length; i++) {
    const score = inWorldScore(telemetry, ts, i, readings);

    if (score === null) {
      // Out of the world (mid-tow teleport / disconnect). Hold the car at its
      // last known racing position if we'd ever seen it. The previous-tick score
      // is deliberately left as-is, so the first in-world tick after the gap is
      // measured against where the car vanished.
      if (state.positionLastKnownScores[i] !== undefined) state.positionFrozen.add(i);

      continue;
    }

    const prev = state.positionPrevScore[i];

    state.positionPrevScore[i] = score;

    const anchor = state.positionLastKnownScores[i];

    if (anchor === undefined) {
      // First sighting — seed the anchor, unfrozen.
      state.positionLastKnownScores[i] = score;
      state.positionFrozen.delete(i);

      continue;
    }

    // Continuous forward motion since the previous in-world tick — the car is
    // racing normally (a small fraction of a lap per tick). A teleport (tow)
    // shows up as a discontinuous jump; a stationary car shows no advance.
    const movingNormally = prev !== undefined && score > prev && score - prev <= TELEPORT_THRESHOLD;

    if (state.positionFrozen.has(i)) {
      // Held after a tow / teleport. Release once it resumes normal motion AND
      // is back on the racing surface (off pit road). A tow dumps the car in its
      // pit box at a high pit-box LapDistPct, so releasing the instant it merely
      // creeps forward in the box (the original #697 "wherever it is" rule)
      // snapped its anchor to that pit-box score and ranked it AHEAD of cars
      // still racing earlier on the lap — the car appeared to jump ahead, then
      // dropped back once you drove past the pits. Hold it at its last on-track
      // anchor while it is on pit road — its box (`InPitStall`) or the pit lane
      // (`AproachingPits`) — and roll to live only once it has rejoined the
      // track. We gate on `CarIdxTrackSurface`, NOT `CarIdxOnPitRoad`: the latter
      // is unreliable (real telemetry shows it `true` for cars on track and
      // `false` for cars sitting in their box — see template-context.test.ts), so
      // it would both miss towed cars and re-pin rejoined ones. A car that
      // retires in its box never rejoins, so it stays held at its pre-tow anchor
      // — the intended #603 retirement behavior (the player passes it by lapping
      // past its anchor). Flag the release for this tick so the overtake
      // retirement classifier doesn't read the player's resulting gain as a real
      // on-track pass.
      const onPitRoad = isPitLaneSurface(ts?.[i]);

      if (movingNormally && !onPitRoad) {
        state.positionFrozen.delete(i);
        state.positionJustReleased.add(i);
        state.positionLastKnownScores[i] = score;
      }

      continue;
    }

    // Racing normally. Freeze ONLY on a teleport: a discontinuous one-tick jump
    // (a tow). Anything continuous rolls the anchor forward to the live score.
    if (prev !== undefined && Math.abs(score - prev) > TELEPORT_THRESHOLD) {
      state.positionFrozen.add(i);
    } else {
      state.positionLastKnownScores[i] = score;
    }
  }
}

/**
 * Whether a held car was already held on its last tick in the world (issue
 * #943): a car towed to its box and then taken out of the world, held at the
 * place it was towed from rather than where it was last seen.
 *
 * Read from what {@link updatePositionTracking} leaves behind, which a tick
 * out of the world never touches. On every in-world tick of a car that is not
 * held, the anchor rolls to the live score, the same value as its previous
 * score; a car held in the world (a tow) keeps its pre-tow anchor while its
 * previous score follows it into its box. So the two differ exactly when the
 * car was held on its last in-world tick.
 */
export function heldBeforeLeavingWorld(
  state: Pick<TranslatorState, "positionFrozen" | "positionLastKnownScores" | "positionPrevScore">,
  carIdx: number,
): boolean {
  if (!state.positionFrozen.has(carIdx)) return false;

  const anchor = state.positionLastKnownScores[carIdx];
  const previous = state.positionPrevScore[carIdx];

  return anchor !== undefined && previous !== undefined && anchor !== previous;
}

/**
 * Race positions with the self-managed corrections applied (issue #603). For
 * each car, rank by its effective score:
 *   - frozen → `positionLastKnownScores[i]` (last on-track point),
 *   - active → its line reading this tick ({@link inWorldScore}: a reading
 *     and a surface other than `NotInWorld`),
 *   - never seen (no anchor and not in the world) → omitted.
 *
 * Returns the same shape as `calculateRacePositions` (1-based rank indexed by
 * carIdx; `0` for omitted cars), ranked by the same `rankRaceScores` so the
 * only difference is the per-car effective score.
 *
 * @param readings - The live line-progress step's readings for THIS telemetry (`null` or omitted = none, and the plain sum; see {@link updatePositionTracking})
 */
export function calculateFrozenRacePositions(
  state: TranslatorState,
  telemetry: TelemetryData,
  readings?: ProgressReadings | null,
): number[] {
  // Fast path: no anchors at all (the tracking has not yet seen a car in the
  // world), so nothing is frozen and the managed order is the raw one: the readings ranked as they
  // stand, or, with none, `calculateRacePositions` — the plain sums, ranked by
  // the same `rankRaceScores`. Neither applies the surface test, as the raw
  // order never did.
  const rawOrder = (): number[] =>
    readings === null || readings === undefined ? calculateRacePositions(telemetry) : rankRaceScores(readings);

  if (state.positionFrozen.size === 0 && state.positionLastKnownScores.length === 0) return rawOrder();

  const lc = telemetry.CarIdxLapCompleted;
  const dp = telemetry.CarIdxLapDistPct;

  if (!Array.isArray(lc) || !Array.isArray(dp)) return rawOrder();

  const ts = telemetry.CarIdxTrackSurface as number[] | undefined;
  const length = Math.min(lc.length, dp.length);
  const scores = new Array<number | null>(length).fill(null);

  for (let i = 0; i < length; i++) {
    if (state.positionFrozen.has(i)) {
      const anchor = state.positionLastKnownScores[i];

      // Anchor must exist (the updater only adds to the set when it does), but
      // guard defensively.
      if (anchor !== undefined) scores[i] = anchor;

      continue;
    }

    // Not frozen — use live, but only if the car is actually in the world. A
    // car not in the world that's also not frozen (i.e. we've never seen it)
    // is omitted.
    scores[i] = inWorldScore(telemetry, ts, i, readings);
  }

  // The one sort every race order shares (issue #1682).
  return rankRaceScores(scores);
}
