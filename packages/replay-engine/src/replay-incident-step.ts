/**
 * Next / Previous Incident of one car (#1641), for a key and a dial: the car
 * on camera's, or the driver's own. Design:
 * `docs/superpowers/specs/2026-11-22-issue-1641-viewed-car-incident-steps.md`.
 *
 * Unlike a lap or a session step it goes by the record alone: iRacing's search
 * can't be held to one car, and lands on whichever it finds. So what the record
 * can't answer sends nothing, and the button says so before the press, from the
 * same listing (`replay-place.ts`).
 *
 * Steps to the driver's own incidents bring the camera along, once the jump has
 * landed, as Jump to Fastest Lap does: iRacing drops a camera change during a
 * seek. Steps to the viewed car's leave it, since it is on that car.
 */
import { now } from "./engine-clock.js";
import { lapPressLogger } from "./lap-press.js";
import type { ReplayPressResult } from "./replay-command-gate.js";
import { engineEnv, engineReads } from "./replay-engine-env.js";
import { beginReplayJump } from "./replay-jump-playback.js";
import { followRecordJump, fromRecordStart, recordStepSource, type ReplayKeyPress } from "./replay-key-presses.js";
import {
  incidentCar,
  type IncidentTarget,
  listIncidents,
  type RecordStepSource,
  stepRecordListing,
} from "./replay-record-step.js";
import type { ReplayWalkDirection } from "./replay-record-walk.js";
import { keepDialPendingSpeed } from "./replay-speed-state.js";
import type { SettledReplayWalkStart } from "./replay-walk-start.js";

interface CarIncidentStep {
  readonly target: IncidentTarget;
  readonly direction: ReplayWalkDirection;
  /** What opens its log lines. */
  readonly label: string;
}

const CAR_INCIDENT_STEPS = {
  "next-viewed-car-incident": { target: "viewed-car", direction: "next", label: "Next incident of the viewed car" },
  "prev-viewed-car-incident": {
    target: "viewed-car",
    direction: "previous",
    label: "Previous incident of the viewed car",
  },
  "next-my-incident": { target: "my-car", direction: "next", label: "Next incident of my car" },
  "prev-my-incident": { target: "my-car", direction: "previous", label: "Previous incident of my car" },
} as const satisfies Record<string, CarIncidentStep>;

/** The commands that step through one car's incidents. */
export type CarIncidentCommand = keyof typeof CAR_INCIDENT_STEPS;

export const isCarIncidentCommand = (command: string): command is CarIncidentCommand =>
  Object.hasOwn(CAR_INCIDENT_STEPS, command);

/** Puts the camera on the driver's car once the jump has landed. Without it the replay is still at the incident, so the jump goes on. */
function showMyCar(source: RecordStepSource, label: string): (() => boolean) | undefined {
  const car = incidentCar("my-car", source);

  if (!car.hit) return undefined;

  return () => {
    if (!engineEnv().camera().switchNum(car.carNumberRaw, 0, 0)) {
      lapPressLogger().warn(`${label}: camera switch failed`);
      lapPressLogger().debug(`Failed switchNum: carNum=${car.carNumberRaw}, carIdx=${car.carIdx}`);
    }

    return true;
  };
}

/**
 * One press of a key, or a dial's turn of `by.steps` detents, which is one jump
 * to the incident that many on, or to the last one that way. It starts where
 * every step along the record does (`awaitReplayWalkStart`).
 */
export function pressCarIncident(command: CarIncidentCommand, by: ReplayKeyPress): Promise<ReplayPressResult> {
  return fromRecordStart(by, (start) => stepFrom(command, by, start));
}

/** The step from its settled start. All it decides and sends happens before it returns, so that the next one waiting reads its target. */
function stepFrom(command: CarIncidentCommand, by: ReplayKeyPress, start: SettledReplayWalkStart): ReplayPressResult {
  const { target, direction, label } = CAR_INCIDENT_STEPS[command];
  const logger = lapPressLogger();
  const notSent = (reason: string): ReplayPressResult => {
    logger.debug(`${label}: ${reason}; nothing sent`);

    return { kind: "not-sent", reason };
  };

  if (start.frame === null) return notSent(start.reason);

  const telemetry = engineReads().readTelemetry();
  const source = recordStepSource(telemetry);
  const wanted = Math.max(1, Math.trunc(by.steps ?? 1));
  const found = stepRecordListing(listIncidents(target, source), start.frame, direction, wanted);

  if (!found.hit) return notSent(found.reason);

  const { frame, steps, what } = found;

  logger.info(`${label} executed`);
  logger.debug(
    `${label}: record HIT (${what}); ${steps} of ${wanted} from ${start.from} frame ${start.frame} to ${frame}`,
  );

  const afterLanding = target === "my-car" ? showMyCar(source, label) : undefined;
  const begin = () =>
    beginReplayJump(by.isDial ? "dial-incident" : `replay-control-${command}`, telemetry, undefined, now(), {
      frame,
      origin: by.origin,
      afterLanding,
      rememberSpeed: by.isDial === true,
    });

  // A dial goes on from the speed it sent last, though this takes the cursor from it.
  followRecordJump(by.isDial ? keepDialPendingSpeed(begin) : begin(), frame, label, afterLanding);

  return { kind: "sent", ok: true };
}
