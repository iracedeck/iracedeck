/**
 * Flag transitions.
 *
 * Publishes flag.*.raised when a flag appears in SessionFlags that wasn't
 * active last tick, flag.yellow.cleared once all yellow-ish bits have
 * stayed clear for the sustain window (issue #671), and the furled pair
 * (issue #669): flag.furled.raised is debounced behind
 * {@link FURLED_DEBOUNCE_MS} (running briefly off track flashes the bit),
 * and flag.furled.cleared fires on the falling edge only when the raised
 * callout was actually announced — and only when the drop is a genuine
 * withdrawal: a falling edge with Black/Disqualify up is the ESCALATION
 * into the actual penalty (iRacing swaps Furled for Black in one
 * transition), so the announce is consumed silently and the black/DQ
 * raised callout speaks for it (issue #846).
 *
 * Yellow handling (issue #480 rework): a *static* yellow (`Yellow` without
 * `YellowWaving`) / *static* caution (`Caution` without `CautionWaving`)
 * drives the existing `flag.yellow.raised {scope}` event; the waving variants
 * (`YellowWaving`, `CautionWaving`) drive their own (more urgent) callouts.
 * `flag.yellow.cleared` fires only when EVERY yellow-ish bit goes clear (so a
 * static→waving escalation never mis-clears) — tracked via `slice.lastAnyYellow`.
 *
 * The pickup is not a fresh yellow (issue #1127): a static `Caution` rising in
 * an episode that has ALREADY been full-course is the waving bit giving way as
 * the pace car picks the field up — measured about 90 s into each captured
 * caution (333.57 s and 630.95 s) — so it raises nothing and
 * `caution.fieldCaught` speaks for it. Announcing it here put "Full course
 * yellow, pace car will be deployed" on the radio a minute and a half late,
 * with the pace car already leading the field. `slice.yellowEpisodeFullCourse`
 * (the same marker the local-only clear below consults) is what tells the two
 * apart, read before this tick can set it: a caution that BEGINS static finds
 * the marker false and still raises `{scope: "full"}`, because nothing else has
 * told the driver. The gate is deliberately narrow — `anyYellow` and
 * `fullCourseYellow` are unchanged, so the validated clear is untouched, and a
 * LOCAL static yellow always raises since it has no pace car and no pickup.
 *
 * Validated clear (issue #671): the yellow bits mirror the flag SHOWN to the
 * player and are transient per zone — `YellowWaving` drops the moment the
 * player passes out of the affected zone and re-raises next lap. So the
 * cleared edge is not announced on the drop tick; it is announced only after
 * the all-clear has been SUSTAINED for {@link YELLOW_CLEARED_HOLD_MS}, and a
 * yellow-ish re-raise meanwhile cancels the pending clear (CrewChief's
 * validated-clear approach).
 *
 * Local-only clear (issue #1127): the validated clear is ANNOUNCED only for
 * an episode that stayed LOCAL. A local yellow ends with no flag shown at
 * all, so the callout is the only way the driver learns the sector is clear.
 * A full-course caution ends with a restart instead, and the restart is
 * announced already. Measured on a paved oval (capture
 * `local/telemetry-watch-20260917-191825-092.jsonl`: Homestead-Miami, an AI
 * race, two cautions thrown with `!yellow`, each ending in a double-file
 * restart), the restart tick is `Green | Servicible | StartGo` with every
 * caution bit dropping on that same tick — so the start-light family's go
 * line speaks, `flag.green.raised` stays suppressed (below), and the cleared
 * line this issue removes landed about three seconds into each restart.
 * `slice.yellowEpisodeFullCourse` records whether a caution bit was seen at
 * any point in the episode and suppresses the announcement for it. A green
 * rising edge, with or without the start bits, additionally CANCELS a
 * pending clear and ends the episode, so a separate local yellow raised
 * seconds into the restart still gets its line. The measured restarts
 * dropped the caution bits on the green's own tick (the ordering case the
 * yellow-cleared block is written around); a drop that leads the green
 * inside the hold window was not observed there, and is cancelled the same
 * way. So is the third ordering, the caution bits dropping UNDER a green
 * that is already flying (they outlive the green at a yellow-checkered
 * finish): that drop ends the full-course episode too, with no clear armed,
 * rather than leaving the marker standing to silence a local yellow raised
 * inside the hold window — the marker is scoped to the episode it was set in,
 * never carried into the next one.
 *
 * Blue is suppressed when Green is active (race-start sets both). Green is
 * suppressed while `StartGo` or `StartSet` is set — that "go" is owned by the
 * start-light family (issue #480). It is not only the race start: in the
 * oval capture above the rolling start and both caution restarts all arrived
 * with `StartGo`, so none of them raised `flag.green.raised` and the go line
 * spoke each time. Green is ALSO suppressed when the tick ends a full-course
 * caution episode — `cautionOut` still reads the live phase here, since
 * this diff runs ahead of `diffCaution`, which ends the episode and emits
 * `caution.restarted` on this same rising edge — so a restart is announced
 * exactly once whether or not iRacing sends a start bit with it. Road-course
 * restarts have not been measured, and this is what keeps one that arrives
 * without `StartGo` from being called twice, the green line cut mid-word by
 * the restart's. A green that rises with neither bit set and no caution
 * phase behind it still fires.
 *
 * Checkered deferral (issue #771) — qualifying and race only: iRacing raises
 * the `Checkered` bit for the entire field the moment the session ends
 * (qualifying clock expires, race leader finishes) — often most of a lap
 * before the player takes the flag, and observed behavior shows the flag
 * ahead of a car's crossing even for the winner. So the checkered raise is
 * held until the player's own scored S/F crossing (a `LapCompleted`
 * increment) — including for the winner, whose deferral resolves seconds
 * later right at the line. Practice/testing speaks IMMEDIATELY at the raise:
 * the flag there just means the session is over, with no flag-taking lap.
 * The deferral also falls back to immediate when the player isn't in the
 * car or crossings can't be tracked (never hold a callout hostage to
 * missing data), when the player is already parked in the pits in
 * qualifying (no crossing is coming), and — as a safety net for any timing
 * where the bit instead lands at/after the race leader's scored crossing —
 * via the winner grace ({@link FLAG_CROSS_GRACE_MS}, gated on leading the
 * race per the canonical live order, which `handleTick` passes in as
 * `playerIsLeader`). The `LapCompleted` increment can land a tick after the
 * car crossed, so it resolves the deferral only when the crossing itself was
 * made under the flag (`crossedUnderCheckered`, issue #2122): a driver who
 * crossed as the flag came out has a lap left. The winner is again the
 * exception, since their own crossing is what brought the flag out.
 *
 * Two-stage white (issue #772) — RACE sessions only: iRacing shows the
 * White to the whole field while the LEADER is still ~5–10 s from starting
 * the final lap, so the raise precedes everyone's crossing. The raise stays
 * the heads-up (`flag.white.raised`, "about to start the final lap"), and a
 * second event (`flag.white-last-lap.raised`) fires at the player's own S/F
 * crossing under the flag — the start of THEIR last lap — guarded by
 * {@link WHITE_LAST_LAP_MIN_GAP_MS} so a crossing landing while the
 * heads-up is still playing skips the second line instead of preempting it
 * mid-sentence. Only the line is skipped: the sticky
 * `playerFinalLapStarted` marker is still set at such a crossing once the
 * leader, the player included, has started their final lap (issue #1773).
 * Should the bit ever land at/after the race leader's scored crossing, the
 * leader skip (`leaderTookTheLine`) speaks only the last-lap line — a safety
 * net mirroring the checkered grace. Practice/qualifying
 * keep the single raise-time callout: their white is shown to the player
 * when THEY start their own final lap, so a split would swallow the callout
 * entirely (the last-lap scenario is race-only).
 */
import type { FlagScope, SimEventName } from "@iracedeck/event-bus";
import {
  Flags,
  hasFlag,
  isPenaltyFlagActive,
  isPlayerInPitStall,
  isYellowFlagActive,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";

import type { FlagsState } from "../state.js";
import type { EmitFn } from "./types.js";

/**
 * How long (ms) the all-clear must be sustained before `flag.yellow.cleared`
 * is announced (issue #671). iRacing's yellow bits mirror the flag SHOWN to
 * the player (transient / per-zone — `YellowWaving` drops when the player
 * passes out of the affected zone and re-raises next lap), so the cleared
 * edge is only announced after the all-clear has held for this window; a
 * yellow-ish re-raise meanwhile cancels the pending clear. Value mirrors
 * CrewChief's `timeBetweenYellowAndClearFlagMessages`.
 */
export const YELLOW_CLEARED_HOLD_MS = 3000;

/**
 * How long (ms) the `Furled` bit must stay set before `flag.furled.raised`
 * is announced (issue #669). Running briefly off track flashes the bit for
 * ~0.5 s without a genuine furled-black-flag warning, so the rising edge only
 * arms this window; the bit clearing meanwhile drops the announcement.
 */
export const FURLED_DEBOUNCE_MS = 1000;

/**
 * Winner grace window (ms) for the checkered deferral (issue #771). iRacing
 * generally shows the checkered BEFORE a car reaches the line — even for the
 * winner — so the normal winner path is the deferral itself: the raise
 * pends and the callout fires at their crossing moments later. This grace
 * is a SAFETY NET for any timing where the bit instead lands on — or a
 * frame or two after — the race leader's scored crossing (waiting for the
 * NEXT crossing would then delay the winner's call by a whole cool-down
 * lap): a raise landing within this window of the player's latest crossing,
 * while the player leads a RACE (per the canonical live order — see
 * `.claude/rules/race-positions.md` — passed in by `handleTick`), speaks
 * immediately. The leader guard keeps a mid-pack car that crossed just
 * before the raise (about to be lapped at the line) from an early call —
 * that car is scored for one more lap; and the race guard keeps the grace
 * out of qualifying, where the clock (not anyone's crossing) raises the
 * flag and a provisional-pole crossing just before expiry still earns a
 * final lap.
 */
export const FLAG_CROSS_GRACE_MS = 1000;

/**
 * Minimum gap (ms) between the white-flag heads-up and the last-lap call
 * (issue #772). Its ONLY job is to keep stage 2 from same-family-preempting
 * the heads-up while that line is still playing (~4.5 s including the radio
 * frame), so it hugs that duration with a little margin. iRacing shows the
 * white while the leader is still ~5–10 s from the line, so under real
 * timing even the leader's crossing usually lands past this guard and gets
 * the clean at-the-line call; only a crossing landing mid-heads-up skips
 * the second line (the line that just played already covers it — skipped,
 * not delayed, since a late "this is the last lap" would be stale).
 */
export const WHITE_LAST_LAP_MIN_GAP_MS = 6000;

type FlagKey =
  | "green"
  | "yellow"
  | "blue"
  | "black"
  | "red"
  | "white"
  | "checkered"
  | "debris"
  | "meatball"
  | "disqualify"
  | "furled"
  | "dq-scoring-invalid"
  | "crossed"
  | "green-held"
  | "yellow-waving"
  | "caution-waving";

function resolveActiveFlags(
  sessionFlags: number,
  episodeAlreadyFullCourse: boolean,
): {
  flags: Set<FlagKey>;
  yellowScope: FlagScope | null;
  fullCourseYellow: boolean;
} {
  const flags = new Set<FlagKey>();
  let yellowScope: FlagScope | null = null;

  if (hasFlag(sessionFlags, Flags.Green)) flags.add("green");

  // Yellow rework (issue #480). The *static* yellow drives the legacy
  // `flag.yellow.raised {scope}` event; the waving variants are separate
  // callouts. A static→waving escalation must not surface the static line.
  const yellowWaving = hasFlag(sessionFlags, Flags.YellowWaving);
  const cautionWaving = hasFlag(sessionFlags, Flags.CautionWaving);
  const localStatic = hasFlag(sessionFlags, Flags.Yellow) && !yellowWaving;
  const fullStatic = hasFlag(sessionFlags, Flags.Caution) && !cautionWaving;

  // The static caution bit RISING is not always a new full-course yellow
  // (issue #1127). When the episode has already been full-course — the marker
  // `slice.yellowEpisodeFullCourse`, passed in — the waving bit giving way to
  // the static one is the pace car picking the field up, measured about 90 s
  // into each captured caution (333.57 s and 630.95 s). That is a flag
  // DE-escalation, and `caution.fieldCaught` owns it; reporting it here put
  // "Full course yellow, pace car will be deployed" on the radio a minute and
  // a half late, with the pace car already leading the field. A caution that
  // BEGINS static still raises: the marker is false on its first tick, and the
  // driver has had no other word of it. The gate is on the full-course path
  // only — a local yellow has no pace car and no pickup, so its static bit is
  // simply the flag being shown.
  const fullStaticRaises = fullStatic && !episodeAlreadyFullCourse;

  if (localStatic || fullStaticRaises) {
    flags.add("yellow");
    yellowScope = fullStaticRaises ? "full" : "local";
  }

  if (yellowWaving) flags.add("yellow-waving");

  if (cautionWaving) flags.add("caution-waving");

  // Is the field under a FULL-COURSE caution this tick — `Caution ||
  // CautionWaving` (`fullStatic` is `Caution && !cautionWaving`, so the pair
  // is exactly those two bits). Feeds the per-episode marker that decides
  // whether `flag.yellow.cleared` is announced at all (issue #1127).
  const fullCourseYellow = fullStatic || cautionWaving;

  if (hasFlag(sessionFlags, Flags.Blue)) flags.add("blue");

  // Disqualify carries its own dedicated line; don't ALSO fire the generic
  // `black` callout when both bits are set (the pre-#480 code merged them into
  // one). Disqualify-only and Black-only each still fire their own callout.
  if (hasFlag(sessionFlags, Flags.Black) && !hasFlag(sessionFlags, Flags.Disqualify)) flags.add("black");

  if (hasFlag(sessionFlags, Flags.Disqualify)) flags.add("disqualify");

  if (hasFlag(sessionFlags, Flags.Furled)) flags.add("furled");

  if (hasFlag(sessionFlags, Flags.DqScoringInvalid)) flags.add("dq-scoring-invalid");

  if (hasFlag(sessionFlags, Flags.Red)) flags.add("red");

  if (hasFlag(sessionFlags, Flags.White)) flags.add("white");

  if (hasFlag(sessionFlags, Flags.Checkered)) flags.add("checkered");

  if (hasFlag(sessionFlags, Flags.Debris)) flags.add("debris");

  // Meatball ("come in to pits, you have damage") — `Flags.Repair` in the SDK enum.
  if (hasFlag(sessionFlags, Flags.Repair)) flags.add("meatball");

  // Race-progression flags (issue #480). NOTE: the rolling-start "one pace lap
  // to go" cue is NOT here — iRacing's `OneLapToGreen` bit is "formation in
  // progress" (set for the whole parade, re-set in cool-down), so it's driven
  // by a start/finish-crossing heuristic in `diff/pace-laps.ts` (issue #657).
  if (hasFlag(sessionFlags, Flags.Crossed)) flags.add("crossed");

  if (hasFlag(sessionFlags, Flags.GreenHeld)) flags.add("green-held");

  // Race-start sets both green and blue bits — suppress blue.
  if (flags.has("green") && flags.has("blue")) flags.delete("blue");

  return { flags, yellowScope, fullCourseYellow };
}

/**
 * The most laps any car has completed on this tick, the player's own count
 * included; `-1` when no count is readable. Its running maximum rising past
 * the value at the white is the leader starting the final lap. Read from the
 * lap counters rather than from the order or `leaderWhiteFired` (issue #1773):
 * it needs no session info, holds across a change of leader, and sees a leader
 * who crosses on the player's own tick. `leaderWhiteFired` says only that its
 * callout was detected, and stays false in each of those cases on purpose.
 */
function mostLapsCompleted(telemetry: TelemetryData): number {
  const counts = (telemetry.CarIdxLapCompleted as readonly number[] | undefined) ?? [];
  let most = -1;

  for (const count of [telemetry.LapCompleted, ...counts]) {
    if (typeof count === "number" && Number.isFinite(count) && count > most) most = count;
  }

  return most;
}

/** The events {@link diffFlags} emits (issue #1499): its emitter's type, and its row in `TICK_ORDER`. */
export const FLAGS_EVENTS = [
  "flag.black.raised",
  "flag.blue.raised",
  "flag.caution-waving.raised",
  "flag.checkered.raised",
  "flag.crossed.raised",
  "flag.debris.raised",
  "flag.disqualify.raised",
  "flag.dq-scoring-invalid.raised",
  "flag.furled.cleared",
  "flag.furled.raised",
  "flag.green-held.raised",
  "flag.green.raised",
  "flag.meatball.raised",
  "flag.red.raised",
  "flag.white-last-lap.raised",
  "flag.white.raised",
  "flag.yellow-waving.raised",
  "flag.yellow.cleared",
  "flag.yellow.raised",
] as const satisfies readonly SimEventName[];

/**
 * Per-tick flag edges, the white two-stage split and the checkered deferral.
 *
 * @param rearmFuelReassurance - re-opens the fuel family's enough-fuel
 *   reassurance (`fuelCallout.raceCoveredAnnounced`, issue #880), called when
 *   a GREEN rising edge clears the sticky final-lap marker. `handleTick` hands
 *   the closure `createFuelReassuranceRearm` builds over the `fuelCallout`
 *   slice (#1405, under #1588's convention), so this module never reaches
 *   another family's slice. The no-op default is for the tests that do not
 *   exercise a re-opened final lap.
 * @param rearmLeaderWhite - re-opens the leader's once-per-race white (issue
 *   #936) on every GREEN rising edge; `createLeaderWhiteRearm`'s closure, for
 *   the same reason.
 * @param cautionOut - whether `diffCaution`'s phase, as the previous tick left
 *   it, is anything but `"none"` (issue #1127).
 * @param crossedUnderCheckered - on a tick `LapCompleted` steps, whether the
 *   crossing it counts was made with the checkered already flying
 *   (`stepPlayerCrossing`, issue #2122). The default is for the tests that
 *   have no late count.
 */
export function diffFlags(
  slice: FlagsState,
  telemetry: TelemetryData,
  now: number,
  emit: EmitFn<(typeof FLAGS_EVENTS)[number]>,
  isRaceSession = false,
  playerIsLeader = false,
  isPracticeSession = false,
  rearmFuelReassurance: () => void = () => {},
  rearmLeaderWhite: () => void = () => {},
  cautionOut = false,
  greenHeldForPlayer = true,
  crossedUnderCheckered = true,
): void {
  // Held for another class, the green is not held for the player yet (`diff/start-pace-car.ts`).
  const sessionFlags = (telemetry.SessionFlags ?? 0) & (greenHeldForPlayer ? ~0 : ~Flags.GreenHeld);
  // The episode marker is read BEFORE this tick can set it, so the tick that
  // first flies a caution bit still raises its line and only the ticks after it
  // are the pickup (issue #1127). It is set further down, in the yellow-cleared
  // block, from `fullCourseYellow` — which this gate deliberately leaves alone.
  const {
    flags: current,
    yellowScope,
    fullCourseYellow,
  } = resolveActiveFlags(sessionFlags, slice.yellowEpisodeFullCourse);
  // The true "is the field under any caution" signal, used for the
  // `flag.yellow.cleared` edge — independent of the static `"yellow"` key
  // (which leaves `activeFlags` on a static→waving escalation). Shared with the
  // audio layer's speak-time gate on that line (issue #1871), so the two
  // definitions of "a yellow is out" can't diverge.
  const anyYellow = isYellowFlagActive(telemetry);

  // Player S/F crossing tracking (issue #771). A scored `LapCompleted`
  // increment is the player taking the line — the signal the checkered
  // deferral resolves on. A decrement (session restart resets the counter)
  // just moves the baseline.
  const lapCompleted =
    typeof telemetry.LapCompleted === "number" && Number.isFinite(telemetry.LapCompleted)
      ? telemetry.LapCompleted
      : null;

  const mostLapsNow = mostLapsCompleted(telemetry);

  // Ahead of the seed: a replay glance keeps the maximum, and the leader can be
  // the one car missing on the first live tick back (issue #1773).
  slice.mostLapsCompleted = Math.max(slice.mostLapsCompleted, mostLapsNow);

  // First tick — seed without firing. The checkered-deferral fields
  // (`checkeredPendingCross`, `lastCrossedAt`) are deliberately NOT reset
  // here: they default via `createInitialState()` on a genuine first seed,
  // and the translator's replay-tick wipe preserves them so a mid-deferral
  // replay glance can't silently swallow a pending checkered (issue #771) —
  // a seed-time reset would clobber that preservation.
  if (!slice.initialized) {
    slice.initialized = true;
    slice.activeFlags = current as Set<string>;
    slice.lastYellowScope = yellowScope;
    slice.lastAnyYellow = anyYellow;
    slice.yellowClearPendingSince = null;
    // Seed the episode marker from the bits that are actually flying (issue
    // #1127) — a plugin started mid-caution must still know the episode is
    // full-course, or the caution's eventual end would speak a cleared line
    // right over the restart.
    slice.yellowEpisodeFullCourse = fullCourseYellow;
    slice.furledPendingAt = 0;
    slice.furledAnnounced = false;
    slice.lastLapCompleted = lapCompleted;

    return;
  }

  const crossedThisTick =
    lapCompleted !== null && slice.lastLapCompleted !== null && lapCompleted > slice.lastLapCompleted;

  if (lapCompleted !== null) slice.lastLapCompleted = lapCompleted;

  if (crossedThisTick) slice.lastCrossedAt = now;

  // The player's own crossing plausibly raised a flag this tick: they lead a
  // RACE (per the canonical live order, passed in by `handleTick`) and their
  // scored crossing landed on the raise tick or within the grace window.
  // Observed iRacing behavior shows the white/checkered AHEAD of a car's
  // crossing (even the leader's), so this is a SAFETY NET for any timing
  // where the bit instead trails the leader's crossing by a tick or two
  // (see FLAG_CROSS_GRACE_MS). Consumed by the checkered deferral (issue
  // #771) and the white two-stage split (issue #772).
  const leaderTookTheLine =
    isRaceSession &&
    playerIsLeader &&
    (crossedThisTick || (slice.lastCrossedAt !== 0 && now - slice.lastCrossedAt <= FLAG_CROSS_GRACE_MS));

  // Set when the checkered raise arms its deferral on THIS tick — the
  // resolution block below must not consume a crossing that landed on the
  // raise tick itself (a non-leader crossing just as the flag rises predates
  // the flag and is scored for one more lap).
  let checkeredPendingSetThisTick = false;

  // Set when a GREEN rising edge lands on this tick (issue #1127). The
  // yellow-cleared block runs BELOW this switch, so the cancel a green owes a
  // pending clear cannot be written into the state from the `case "green"`
  // arm: the block's own `else if (slice.lastAnyYellow)` re-arm would undo it
  // on the very tick that matters most (the caution bits dropping as the
  // green waves). Carry the edge down in a local instead, and honour it there
  // ahead of the re-arm.
  let greenRaisedThisTick = false;

  // New "raised" transitions
  for (const flag of current) {
    if (!slice.activeFlags.has(flag)) {
      switch (flag) {
        case "yellow":
          emit({ event: "flag.yellow.raised", data: { scope: yellowScope ?? "local" } });
          break;
        case "green":
          // The field is going green — any caution is over (issue #1127).
          // Noted here, honoured in the yellow-cleared block below. Like the
          // sticky-marker resets that follow, this sits BEFORE the
          // start-suppression guard: it records what the flags say, not what
          // was announced, and a caution restart's green arrives with
          // `StartGo` set (measured on an oval — see the module doc).
          greenRaisedThisTick = true;

          // A green rising edge while the sticky final-lap marker is set
          // means the race was EXTENDED or RESTARTED past the lap that
          // latched it (oval overtime, a caution-interrupted final lap that
          // resumes, an admin !restart with the same SessionNum — which the
          // per-session reset never sees). Re-open the fuel family, and
          // re-arm the enough-fuel confirmation with it: the pre-extension
          // coverage determination no longer holds (issue #880 review).
          // Deliberately BEFORE the start-suppression guard below — a full
          // restart's green arrives with the start bits set.
          if (slice.playerFinalLapStarted) {
            slice.playerFinalLapStarted = false;
            rearmFuelReassurance();
          }

          // #936: overtime/admin-restart re-arm — the leader's white-flag
          // once-per-race latch AND its post-expiry-crossing observation are
          // the same kind of sticky marker, so a green past the latched lap
          // must reopen both (a new final lap, with its own white and
          // checkered crossings, is coming).
          rearmLeaderWhite();

          // A same-session restart counts laps from zero again, which the
          // kept maximum would never see (issue #1773).
          slice.mostLapsCompleted = mostLapsNow;

          // Suppress green while the start signal is up — the start-light
          // family owns the "go" (issue #480). Guard on StartGo OR StartSet so
          // a green that leads StartGo by a tick (still in the red-lights
          // phase) is also suppressed. Not only a race start lands here: the
          // caution restarts measured on an oval carried StartGo too (module
          // doc), so they are suppressed and the go line announces them.
          //
          // And suppress it when this green ENDS a full-course caution, start
          // bit or not (issue #1127): `diffCaution` runs after this diff and
          // emits `caution.restarted` on this very rising edge whenever the
          // phase it finds is live, so the phase read here is that decision
          // read a moment early. Without this a restart that arrives without
          // a start bit — unmeasured, a road course perhaps — is announced
          // twice, and the CRITICAL restart line cuts the green line mid-word.
          if (!hasFlag(sessionFlags, Flags.StartGo) && !hasFlag(sessionFlags, Flags.StartSet) && !cautionOut) {
            emit({ event: "flag.green.raised", data: {} });
          }

          break;
        case "blue":
          emit({ event: "flag.blue.raised", data: {} });
          break;
        case "black":
          emit({ event: "flag.black.raised", data: {} });
          break;
        case "disqualify":
          emit({ event: "flag.disqualify.raised", data: {} });
          break;
        // NOTE: no "furled" case — the furled rising edge is owned by the
        // debounce block below (issue #669).
        case "dq-scoring-invalid":
          emit({ event: "flag.dq-scoring-invalid.raised", data: {} });
          break;
        case "red":
          emit({ event: "flag.red.raised", data: {} });
          break;
        case "white":
          // Two-stage white (issue #772): the raise is the heads-up
          // ("about to start the final lap" — iRacing shows the white while
          // the leader is still ~5-10 s from the line); the player's S/F
          // crossing under the flag is the definitive last-lap call. Should
          // the raise ever land at/after the race leader's own crossing
          // (`leaderTookTheLine` — race- and leader-gated), skip the
          // heads-up and speak the last-lap line directly — playing both
          // back-to-back would preempt one mid-sentence.
          // Practice/qualifying always take the plain raise: their white is
          // shown when the PLAYER starts their own final lap, so the split
          // would swallow the callout (the last-lap scenario is race-only).
          if (leaderTookTheLine) {
            emit({ event: "flag.white-last-lap.raised", data: {} });
            slice.whiteLastLapFired = true;
            slice.playerFinalLapStarted = true;
          } else {
            emit({ event: "flag.white.raised", data: {} });
            slice.whiteRaisedAt = now;
            slice.whiteRaisedMostLaps = slice.mostLapsCompleted;
          }

          break;
        case "checkered": {
          // Deferral (issue #771) — iRacing raises the bit for the whole
          // field at once; hold the callout until the player takes the flag
          // at the line. Practice/testing speaks IMMEDIATELY: the flag there
          // just means the session is over — there is no flag-taking lap,
          // so waiting for a crossing would only delay the news. Also
          // immediate when the player isn't in the car, crossings can't be
          // tracked (never hold a callout hostage to missing data), the
          // player is already in the pits in qualifying (parked in the box
          // at expiry — the common case; no crossing is ever coming), or
          // the player's own finish raised the flag (`leaderTookTheLine` —
          // race-gated, and a same-tick crossing counts only for the leader
          // too, since a mid-pack car crossing on the raise tick is scored
          // for one more lap). In a race, a car on pit road at the raise
          // still defers — it finishes by crossing the line.
          const parkedInPits = !isRaceSession && (telemetry.OnPitRoad === true || isPlayerInPitStall(telemetry));

          if (
            isPracticeSession ||
            telemetry.IsOnTrack !== true ||
            lapCompleted === null ||
            parkedInPits ||
            leaderTookTheLine
          ) {
            emit({ event: "flag.checkered.raised", data: {} });

            // The winner took the flag at their own crossing (issue #1278):
            // the lap diff's crossing record saw no flag yet, so it reads
            // the finish from here.
            if (leaderTookTheLine && lapCompleted !== null) slice.checkeredTakenLap = lapCompleted;
          } else {
            slice.checkeredPendingCross = true;
            checkeredPendingSetThisTick = true;
          }

          break;
        }
        case "debris":
          emit({ event: "flag.debris.raised", data: {} });
          break;
        case "meatball":
          emit({ event: "flag.meatball.raised", data: {} });
          break;
        case "crossed":
          emit({ event: "flag.crossed.raised", data: {} });
          break;
        case "green-held":
          emit({ event: "flag.green-held.raised", data: {} });
          break;
        case "yellow-waving":
          emit({ event: "flag.yellow-waving.raised", data: {} });
          break;
        case "caution-waving":
          emit({ event: "flag.caution-waving.raised", data: {} });
          break;
      }
    }
  }

  // Deferred checkered resolution (issue #771): the flag is flying and the
  // callout is waiting for the player to take it at the line. Resolves on
  // the player's next scored S/F crossing; immediately when the player
  // leaves the car (tow / garage — they will never take the flag, so speak
  // now rather than never); or, outside a race, when they drive into the
  // pits (an in-lap after the qualifying checkered ends their session —
  // a race car in the pits still finishes by crossing the line, so races
  // keep waiting). If the bit drops while still pending (cool-down rolling
  // into the next session's grid), the stale fire dies silently — the flag
  // is no longer flying. The raise tick is skipped (`checkeredPendingSetThisTick`)
  // so a crossing that landed on the raise tick itself — which predates the
  // flag — can't resolve the deferral it just armed, and a count that steps
  // after the raise for such a crossing can't either (`crossedUnderCheckered`,
  // issue #2122), unless the player leads the race: that crossing won it.
  if (slice.checkeredPendingCross && !checkeredPendingSetThisTick) {
    const enteredPits = !isRaceSession && (telemetry.OnPitRoad === true || isPlayerInPitStall(telemetry));
    const tookTheFlag = crossedThisTick && (crossedUnderCheckered || leaderTookTheLine);

    if (!current.has("checkered")) {
      slice.checkeredPendingCross = false;
    } else if (tookTheFlag || telemetry.IsOnTrack === false || enteredPits) {
      emit({ event: "flag.checkered.raised", data: {} });
      slice.checkeredPendingCross = false;

      // A race finish taken at the line (issue #1278) — recorded for the lap
      // diff beside its own crossing record, which agrees here.
      if (tookTheFlag && isRaceSession && lapCompleted !== null) slice.checkeredTakenLap = lapCompleted;
    }
  }

  // Last-lap start (issue #772) — race sessions only: the player crosses S/F
  // while the white flag flies, starting THEIR last lap. Latched once per
  // white episode; the latch and the raise timestamp re-arm when the flag
  // drops. Two extra guards: the checkered must not be up (the two bits can
  // overlap for a tick on the finish crossing — the checkered call owns that
  // crossing), and the crossing must land at least WHITE_LAST_LAP_MIN_GAP_MS
  // after the heads-up — a close follower crosses seconds after the leader
  // raised the white, and firing stage 2 then would same-family-preempt the
  // still-playing heads-up mid-sentence (a crossing inside the gap is
  // already covered by the heads-up that just played, so it's skipped, not
  // delayed). A zero raise timestamp (connect mid-white — no heads-up was
  // ever spoken) allows the last-lap line immediately. The raise-tick leader
  // case above already latched, so it can't double-fire here.
  if (!current.has("white")) {
    // NOTE: `playerFinalLapStarted` deliberately does NOT re-arm here (issue
    // #880) — a caution replacing the white mid-final-lap must not resurrect
    // the fuel family's final-lap suppression. The sticky marker is cleared
    // only by the per-session reset and by a GREEN rising edge (the `case
    // "green"` above) — a green past the latched lap means the race was
    // extended or restarted.
    slice.whiteLastLapFired = false;
    slice.whiteRaisedAt = 0;
    slice.whiteRaisedMostLaps = -1;
  } else if (isRaceSession && crossedThisTick && slice.activeFlags.has("white") && !current.has("checkered")) {
    // `activeFlags` still holds the previous tick's set, so a crossing on the
    // raise tick itself, which predates the flag (the checkered deferral's
    // rule), is not one under it.
    const headsUpDone = slice.whiteRaisedAt === 0 || now - slice.whiteRaisedAt >= WHITE_LAST_LAP_MIN_GAP_MS;

    // The gap guard spares the heads-up still playing; it is not what makes a
    // lap the final one, so a crossing inside it sets the marker too (issue
    // #1773), once the leader has started theirs. The white is out some
    // seconds before the leader reaches the line, so a lapped car running just
    // ahead of them crosses inside the gap with one more lap to run, and the
    // sticky marker would silence its fuel calls on the lap they matter most.
    const leaderOnFinalLap = slice.mostLapsCompleted > slice.whiteRaisedMostLaps;

    if (headsUpDone || leaderOnFinalLap) slice.playerFinalLapStarted = true;

    if (headsUpDone && !slice.whiteLastLapFired) {
      emit({ event: "flag.white-last-lap.raised", data: {} });
      slice.whiteLastLapFired = true;
    }
  }

  // Yellow cleared transition (issue #671 — validated clear). The drop edge
  // (ALL yellow-ish bits clear after at least one was set — NOT a
  // static→waving escalation) only ARMS the hold window; the event fires
  // once the all-clear has been sustained for YELLOW_CLEARED_HOLD_MS, and
  // any yellow-ish re-raise meanwhile cancels the pending clear.
  //
  // Whether it is ANNOUNCED at the end of that window is issue #1127: the
  // callout exists for a LOCAL yellow, which ends with no flag shown, so it
  // is the only way the driver learns the sector is clear. A full-course
  // caution ends with a restart instead, which is already announced (the
  // measured oval restarts carried StartGo, so the start-light go line spoke
  // — module doc), so a cleared line there talks over the restart. A caution
  // bit at ANY point in the episode marks it, and the marker is what the fire
  // consults.
  if (fullCourseYellow) slice.yellowEpisodeFullCourse = true;

  if (anyYellow) {
    slice.yellowClearPendingSince = null;
  } else if (greenRaisedThisTick || (current.has("green") && slice.yellowEpisodeFullCourse)) {
    // The green is out: any caution is over, and the restart is announced
    // elsewhere (the go line while StartGo is up, the restart's own line
    // otherwise). Cancel any clear pending from a drop inside the hold window,
    // and keep one from being armed on this very tick when the bits drop WITH
    // the green, as they did on every measured restart. Then END the episode
    // here — that is what stops a caution's marker leaking onto a SEPARATE
    // local yellow raised seconds into the restart, which must still clear.
    //
    // The second arm is the same ending for a full-course episode whose bits
    // outlived the green (a yellow-checkered finish: the green rose UNDER the
    // caution, so the `anyYellow` arm above took that edge and the marker
    // stayed set). Its drop has no green edge to ride, and the plain re-arm
    // below would leave the marker standing through the hold window — so a
    // local yellow raised inside it inherited the suppression and lost the
    // one line that tells the driver the sector is clear. The all-clear is
    // cancelled rather than armed for the same reason as on the edge: a
    // caution ending under green has its restart already, and a cleared line
    // three seconds later is the very thing #1127 removed.
    slice.yellowClearPendingSince = null;
    slice.yellowEpisodeFullCourse = false;
  } else if (slice.lastAnyYellow) {
    slice.yellowClearPendingSince = now;
  } else if (slice.yellowClearPendingSince !== null && now - slice.yellowClearPendingSince >= YELLOW_CLEARED_HOLD_MS) {
    if (!slice.yellowEpisodeFullCourse) emit({ event: "flag.yellow.cleared", data: {} });

    slice.yellowClearPendingSince = null;
    slice.yellowEpisodeFullCourse = false;
  }

  // Furled debounce + paired cleared (issue #669). The rising edge only ARMS
  // the debounce window — running briefly off track flashes the bit for
  // ~0.5 s without a genuine warning. The raised callout fires once the bit
  // has stayed set for FURLED_DEBOUNCE_MS; the cleared callout fires on the
  // falling edge only when the raised callout was actually announced, so a
  // transient flicker fires neither. Connect-while-furled seeds silently
  // (no rising edge), matching every other flag. NOTE: `slice.activeFlags`
  // still holds the PREVIOUS tick's set here — the baseline advances below.
  const furledNow = current.has("furled");

  if (!furledNow) {
    slice.furledPendingAt = 0;

    if (slice.furledAnnounced) {
      // Escalation, not withdrawal (issue #846): iRacing raises the actual
      // black flag by clearing `Furled` and setting `Black` in the same
      // transition (captured: SessionFlags 0x100C0000 → 0x10050000), so a
      // falling edge with Black/Disqualify up means the penalty is now in
      // force — the black/DQ raised callout speaks for it, and "Black flag
      // cleared." would announce the opposite of what happened. Consume the
      // announce silently. `isPenaltyFlagActive` is shared with the audio
      // layer's speak-time gate so the two definitions of "escalated" can't
      // diverge; it reads the raw bits (not `current`) because the "black"
      // key is withheld when Disqualify is also set.
      if (!isPenaltyFlagActive(telemetry)) emit({ event: "flag.furled.cleared", data: {} });

      slice.furledAnnounced = false;
    }
  } else if (!slice.activeFlags.has("furled")) {
    slice.furledPendingAt = now;
  } else if (slice.furledPendingAt !== 0 && now - slice.furledPendingAt >= FURLED_DEBOUNCE_MS) {
    emit({ event: "flag.furled.raised", data: {} });
    slice.furledAnnounced = true;
    slice.furledPendingAt = 0;
  }

  slice.activeFlags = current as Set<string>;
  slice.lastYellowScope = yellowScope;
  slice.lastAnyYellow = anyYellow;
}
