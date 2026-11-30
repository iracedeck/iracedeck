/**
 * Replay Control dial — Car # and Position (#1448): Camera Controls' two
 * camera-car modes besides Track Order, drawn in #801's Track Order box. Two
 * rotation modes of the dial surface (`replay-control-dial-mode.ts`), stored
 * `car-number` and `race-position` as in Camera Controls. Design:
 * `docs/superpowers/specs/2026-10-18-issue-1448-replay-dial-camera-car-modes.md`.
 *
 * - **The same targets as Camera Controls'**, shared rather than copied: Car #
 *   is the car-number step the Car # keys of both actions take
 *   (`carNumberStepTarget`, `shared/car-picks.ts`, #1806) — every car the
 *   session has had by car number, no pace car (#1281), a camera on no car
 *   entering the field at an end, nothing with no telemetry — and
 *   Position walks the race order (`computeRacePositionTarget` over the
 *   canonical live order, the official `CarIdxPosition` as the fallback,
 *   `resolveRaceOrder`, `.claude/rules/race-positions.md`), a car with no
 *   position re-entering at the end. Either way the switch is the shared
 *   car-number send, `switchNum(raw, 0, 0)` to a car NUMBER through the io's
 *   `switchToCarNumber`, never `switchPos`.
 * - **Clockwise lowers the number**, as on Camera Controls' dial (#884, #973):
 *   `#94 → #77`, `P4 → P3`, so a clockwise detent is the walk's `previous`.
 *   There is no `reverseRotation` here.
 * - **One car per detent, one switch per event** (#1840): a turn of `ticks`
 *   detents walks `|ticks|` cars in one computation (the walks' `steps`), so
 *   a fast spin moves as far as it turned, and sends ONE switch — the camera
 *   car changes only after a sim tick, so several single-step sends would all
 *   land on the same neighbour. The box's neighbours stay one detent either
 *   way: they preview a detent, and a turn's count is not known when the box
 *   is drawn. The switch goes through the engine's one
 *   camera-switch waiter (`requestCameraSwitch`), as a Track Order turn goes:
 *   it interrupts a lap walk searching on the camera's car (the walk puts the
 *   replay back first, #1428 / #1435) and nothing else, goes out at once on a
 *   quiet replay or behind a search, and waits behind a position jump as the
 *   one switch waiting for the whole plugin, the newest request replacing it.
 *   The target is worked out when the switch goes out, from the camera car
 *   then, so a switch that waited behind a jump steps from the car the jump
 *   left on camera.
 * - **Position trusts the per-car arrays only where they are the replay's own**
 *   (#801's rule, `replay-car-arrays.ts`): in a saved replay, and at the live
 *   edge of an in-session replay. Scrubbed back in an in-session replay the
 *   race order is the live field's, so the box shows `P--` with no
 *   neighbours and a turn sends nothing (the maintainer's decision 3,
 *   2026-10-18); the check is made at the turn and again when the switch goes
 *   out, since a jump the switch waited for may land where the arrays are not
 *   the replay's. Car # needs no trust rule: the car list is the session's.
 * - **A turn that would send nothing asks nothing of the waiter**: Car #
 *   checks for a car to step to at the turn, and so does Position wherever no
 *   jump is under way (#1840: pre-green, or the camera car the only ranked
 *   car), so neither replaces a switch waiting behind a jump nor interrupts a
 *   walk for nothing. Behind a jump of this plugin's Position cannot judge
 *   the order yet; its send decides once the jump has landed.
 *
 * Neither sends a replay command, so neither passes an origin token nor draws
 * anything of #1437's.
 *
 * **Both work live** (#1806, decision 3 of
 * `docs/superpowers/specs/2026-11-28-issue-1806-replay-control-owns-car-picks.md`):
 * a camera switch is iRacing's live as in a replay, so users moved here from
 * Camera Controls' dial keep stepping cars while spectating. The surface lets
 * a turn through with telemetry alone, the waiter sends at once with no jump
 * to wait for, the per-car arrays are the field on screen
 * (`carArraysTrusted`), and the views read the live camera car, since no live
 * reading is a replay's mid-seek (`readingIsBlind`).
 *
 * **The box** is Track Order's: the value in the stepping modes' place (no
 * caption needed, its line kept), the cars one detent either way dimmed
 * beside it, counter-clockwise on the left and clockwise on the right — so the
 * lower number on the right. Car #'s value is the camera car's number (`#12`)
 * with both side marks lit; Position's is the camera car's position (`P4`)
 * with its number as the caption (`#12`) and a side mark lit where a turn that
 * way has a car to go to. The labels are `CAR #` and `POS`: `POSITION` leaves
 * less room than `INCIDENT` beside the side marks on the Stream Dock knob
 * (`labelClearsSideMarks`, 9.8 px against 10.2), so the spec's fallback
 * applies; the Mode options keep the full names.
 */
import type { TelemetryData } from "@iracedeck/iracing-sdk";
import { requestCameraSwitch } from "@iracedeck/replay-engine";

import { type CarCycleDirection, computeCarNumberTarget } from "../../shared/car-cycling.js";
import { carNumberStepTarget } from "../../shared/car-picks.js";
import type { DialNeighbours } from "../../shared/dial-box.js";
import {
  carNumberRawAtPosition,
  computeRacePositionTarget,
  resolveRaceOrder,
} from "../../shared/race-position-cycling.js";
import { carArraysTrusted, readingIsBlind } from "./replay-car-arrays.js";
import { allCarNumbersOf, cameraCarIdx, carNumberOf } from "./replay-car-numbers.js";
import type { ReplayDialMode, ReplayDialModeView, ReplayDialStepIo } from "./replay-control-dial-mode.js";

/** What Position shows where the race order cannot be trusted, or the camera car has no position. */
const NO_POSITION = "P--";

/**
 * @internal Exported for testing
 *
 * The walk's direction for a turn: clockwise (`ticks > 0`) is `previous`, the
 * lower number on the box (#884, #973), as on Camera Controls' dial.
 */
export function carStepDirection(ticks: number): CarCycleDirection {
  return ticks > 0 ? "previous" : "next";
}

/** The box's neighbours from the walk's two targets: counter-clockwise (`next`) left, clockwise (`previous`) right. */
function sidesOf<T>(next: T, previous: T): { left: T; right: T } {
  return { left: next, right: previous };
}

/** What a mode tells the waiter about one of its switches. */
interface CarStep {
  /** The name it interrupts a walk under. */
  readonly by: string;
  /** The log prefix. */
  readonly label: string;
  /** The switch, in the log. */
  readonly name: string;
  /** The turn that asked, in the log. */
  readonly asked: string;
}

/**
 * Asks the engine's one camera-switch waiter for the switch `send` makes, as
 * a Track Order turn does: the dial's own jump reads and its on-screen check
 * go with it. Resolves when the switch has gone out or been dropped.
 */
function requestCarStep(io: ReplayDialStepIo, step: CarStep, send: () => void): Promise<void> {
  return requestCameraSwitch(send, {
    by: step.by,
    label: step.label,
    name: step.name,
    asked: step.asked,
    surface: "the dial",
    stillValid: () => io.isStillOnScreen(),
    jumps: { isUnderWay: () => io.isJumpUnderWay(), waitToSettle: () => io.waitForJumpsToSettle() },
    logger: io.logger,
  });
}

/** The switch to `carNumberRaw`, logged under `label`. */
function switchTo(io: ReplayDialStepIo, label: string, name: string, carNumberRaw: number): void {
  const sent = io.switchToCarNumber(carNumberRaw);

  io.logger.info(`${label}: ${name}`);
  io.logger.debug(`${label}: switchNum ${carNumberRaw}, result: ${sent}`);
}

/** The Car # log prefix and walk owner. */
const CAR_NUMBER_LABEL = "Dial car number";
const CAR_NUMBER_OWNER = "dial-car-number";

/** The Position log prefix and walk owner. */
const POSITION_LABEL = "Dial position";
const POSITION_OWNER = "dial-race-position";

/** Car # (`car-number`): the camera to the next or previous car by number. */
export const carNumberMode: ReplayDialMode<ReplayDialStepIo> = {
  label: "CAR #",
  rotateDescription: "Cycle Cars by Number",
  live: true,

  rotate(ticks, _dial, io) {
    const direction = carStepDirection(ticks);
    const steps = Math.abs(ticks);
    const name = `${direction} car by number`;
    const asked = carNumberStepTarget(io.telemetry(), io.sessionInfo(), direction, steps);

    // With no telemetry, or no car to step to, the turn would send nothing:
    // nothing is asked of the waiter, so it never replaces a switch waiting
    // behind a jump nor interrupts a walk. The step itself is worked out
    // again when the switch goes out, from the camera car then.
    if ("miss" in asked) {
      io.logger.debug(`${CAR_NUMBER_LABEL}: ${asked.miss}, nothing sent (camera car ${cameraCarIdx(io.telemetry())})`);

      return;
    }

    return requestCarStep(io, { by: CAR_NUMBER_OWNER, label: CAR_NUMBER_LABEL, name, asked: `ticks=${ticks}` }, () => {
      // The keys' step (#1806), from the camera car when the switch goes out, not at the turn.
      const telemetry = io.telemetry();
      const target = carNumberStepTarget(telemetry, io.sessionInfo(), direction, steps);

      if ("miss" in target) {
        io.logger.debug(`${CAR_NUMBER_LABEL}: ${target.miss}, nothing sent (camera car ${cameraCarIdx(telemetry)})`);

        return;
      }

      switchTo(io, CAR_NUMBER_LABEL, name, target.carNumberRaw);
    });
  },

  view(_dial, io) {
    const position = io.position();
    const telemetry = io.telemetry();
    const camCarIdx = cameraCarIdx(telemetry);
    const sessionInfo = io.sessionInfo();
    const number = camCarIdx === undefined ? null : carNumberOf(sessionInfo, camCarIdx);
    // A tick read mid-seek is not the replay's: the box keeps what it showed.
    const blind = readingIsBlind(io, position);

    return {
      value: blind ? null : number === null ? "" : `#${number}`,
      caption: "",
      reserveCaption: true,
      neighbours: blind ? null : carNumberNeighbours(camCarIdx, sessionInfo),
      sides: { left: true, right: true },
    };
  },
};

/**
 * @internal Exported for testing
 *
 * The car numbers one detent either way of the camera car, as the walk lands
 * on them: the higher number on the left (counter-clockwise), the lower on the
 * right (clockwise). Null with no other car to go to.
 */
export function carNumberNeighbours(camCarIdx: number | undefined, sessionInfo: unknown): DialNeighbours | null {
  const cars = allCarNumbersOf(sessionInfo);
  const next = computeCarNumberTarget(camCarIdx, cars, "next");
  const previous = computeCarNumberTarget(camCarIdx, cars, "previous");

  if (next === null || previous === null) return null;

  return sidesOf(`#${next.carNumber}`, `#${previous.carNumber}`);
}

/**
 * The camera car as the race-order walk takes it: the raw `CamCarIdx`, as
 * Camera Controls' dial passes it, so a camera on no car (`NO_CAR_IDX`)
 * re-enters the order at an end like any unranked car rather than stalling
 * the walk. Only an absent reading is undefined.
 */
function walkCarIdx(telemetry: TelemetryData | null): number | undefined {
  const carIdx = telemetry?.CamCarIdx;

  return typeof carIdx === "number" ? carIdx : undefined;
}

/** The race order now: the canonical one, official `CarIdxPosition` as the fallback. */
function raceOrder(io: ReplayDialStepIo, telemetry: TelemetryData | null): readonly number[] | null {
  return resolveRaceOrder(io.racePositions(), telemetry?.CarIdxPosition);
}

/** Where a Position step lands: the car at the target position, or why there is none. */
type PositionStep = { readonly carNumberRaw: number; readonly position: number } | "untrusted" | "no-car";

/**
 * The car a Position turn of `steps` detents lands on, from the camera car in
 * `telemetry`: `untrusted` where the race order is not the replay's
 * (`carArraysTrusted`), `no-car` where the walk has no car to go to — no
 * order, the camera car the only ranked car, a walk back round to it, or a
 * target with no car number.
 */
function positionStep(
  io: ReplayDialStepIo,
  telemetry: TelemetryData | null,
  direction: CarCycleDirection,
  steps: number,
): PositionStep {
  if (!carArraysTrusted(io, telemetry)) return "untrusted";

  const order = raceOrder(io, telemetry);
  const target = computeRacePositionTarget(walkCarIdx(telemetry), order, direction, steps);
  const carNumberRaw =
    target === null || order === null ? null : carNumberRawAtPosition(order, io.sessionInfo(), target.targetPosition);

  return target === null || carNumberRaw === null ? "no-car" : { carNumberRaw, position: target.targetPosition };
}

/**
 * Whether a move of the replay is under way, so the arrays cannot be judged
 * at the turn: a jump of the plugin's, or a reading mid-seek in a replay. Live
 * there is no replay to seek, and a `seeking` left from a replay jump says
 * nothing (as in the view). No reading yet counts as nothing under way: the
 * check then runs on fresh telemetry.
 */
function replayMoving(io: ReplayDialStepIo): boolean {
  return io.isJumpUnderWay() || (io.inReplay() && io.position()?.seeking === true);
}

/** Position (`race-position`): the camera to the next or previous car in the race order. */
export const racePositionMode: ReplayDialMode<ReplayDialStepIo> = {
  label: "POS",
  rotateDescription: "Cycle Cars by Position",
  live: true,

  rotate(ticks, _dial, io) {
    const direction = carStepDirection(ticks);
    const steps = Math.abs(ticks);
    const name = `${direction} car by position`;

    // Asked where nothing is under way, the reading says whether the order is
    // the replay's and whether the walk has a car to go to (#1840): where
    // either fails, nothing is asked of the waiter, so a turn that would send
    // nothing never replaces a switch waiting behind a jump nor interrupts a
    // walk, as Car #'s turn does. Behind a jump the send decides, once it has
    // landed.
    if (!replayMoving(io)) {
      const telemetry = io.telemetry();
      const asked = positionStep(io, telemetry, direction, steps);

      if (asked === "untrusted") {
        io.logger.debug(`${POSITION_LABEL}: the race order is not the replay's here, nothing sent (ticks=${ticks})`);

        return;
      }

      if (asked === "no-car") {
        io.logger.debug(`${POSITION_LABEL}: no car to switch to, nothing sent (camera car ${walkCarIdx(telemetry)})`);

        return;
      }
    }

    return requestCarStep(io, { by: POSITION_OWNER, label: POSITION_LABEL, name, asked: `ticks=${ticks}` }, () => {
      // From the camera car when the switch goes out, not at the turn.
      const telemetry = io.telemetry();
      const target = positionStep(io, telemetry, direction, steps);

      if (target === "untrusted") {
        io.logger.debug(`${POSITION_LABEL}: the race order is not the replay's where the replay landed, nothing sent`);

        return;
      }

      if (target === "no-car") {
        io.logger.debug(`${POSITION_LABEL}: no car to switch to, nothing sent (camera car ${walkCarIdx(telemetry)})`);

        return;
      }

      switchTo(io, POSITION_LABEL, `${name}, P${target.position}`, target.carNumberRaw);
    });
  },

  view(_dial, io): ReplayDialModeView {
    const position = io.position();
    const telemetry = io.telemetry();

    // A tick read mid-seek, or a jump under way in a replay: the arrays are
    // not the replay's, and the box keeps the position, its car and its
    // neighbours. Outside a replay the arrays are the live field whatever
    // replay target still stands (one left from a replay since ended), so
    // the live box is drawn.
    if (readingIsBlind(io, position) || (io.inReplay() && position?.seeking === true)) {
      return { value: null, caption: null, reserveCaption: true, sides: { left: false, right: false } };
    }

    const camCarIdx = cameraCarIdx(telemetry);
    const number = camCarIdx === undefined ? null : carNumberOf(io.sessionInfo(), camCarIdx);
    const caption = number === null ? "" : `#${number}`;

    if (!carArraysTrusted(io, telemetry)) {
      return {
        value: NO_POSITION,
        caption,
        reserveCaption: true,
        neighbours: null,
        sides: { left: false, right: false },
      };
    }

    const order = raceOrder(io, telemetry);
    const next = computeRacePositionTarget(walkCarIdx(telemetry), order, "next");
    const previous = computeRacePositionTarget(walkCarIdx(telemetry), order, "previous");
    // The camera car's own rank, read straight off the order: a car ranked
    // alone has no target either way and still has its position.
    const rank = camCarIdx === undefined ? undefined : order?.[camCarIdx];
    const sides = sidesOf(next !== null, previous !== null);

    return {
      value: typeof rank === "number" && rank > 0 ? `P${rank}` : NO_POSITION,
      caption,
      reserveCaption: true,
      neighbours:
        next === null || previous === null ? null : sidesOf(`P${next.targetPosition}`, `P${previous.targetPosition}`),
      sides,
    };
  },
};
