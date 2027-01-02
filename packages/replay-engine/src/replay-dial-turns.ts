/**
 * What a turn of a dial does to where the replay is (#714): frames, laps,
 * sessions and incidents, as many as it turned. Moved here from Replay
 * Control's dial, so an action only names the command and the count.
 *
 * It is not a key pressed that many times. A turn goes out as one move: frames
 * as one jump, laps and sessions as one jump along the replay record, and what
 * the record can't answer as a count for iRacing's own search, sent one at a
 * time (`replay-search-queue.ts`), which a further turn adds to.
 */
import { now } from "./engine-clock.js";
import { lapPressLogger } from "./lap-press.js";
import { readReplayPosition, type ReplayPressResult } from "./replay-command-gate.js";
import { engineReads } from "./replay-engine-env.js";
import { planFrameMove } from "./replay-frame-move.js";
import { type CarIncidentCommand, isCarIncidentCommand, pressCarIncident } from "./replay-incident-step.js";
import { beginReplayJump } from "./replay-jump-playback.js";
import {
  followRecordJump,
  fromRecordStart,
  isDialTurn,
  press,
  pressReplayKey,
  recordStepSource,
  type ReplayKeyCommand,
  type ReplayKeyPress,
} from "./replay-key-presses.js";
import { findRecordStep, RECORD_STEPS, type RecordStepMode } from "./replay-record-step.js";
import { isReplaySearchRunning, queueReplaySearch, type ReplaySearchTarget } from "./replay-search-queue.js";
import { keepDialPendingSpeed } from "./replay-speed-state.js";
import { currentReplaySpeed } from "./replay-speed-view.js";
import type { SettledReplayWalkStart } from "./replay-walk-start.js";

/** The turns that step through the record, and what searches for them where it can't say. */
const RECORD_TURNS = {
  "next-lap": "lap",
  "prev-lap": "lap",
  "next-session": "session",
  "prev-session": "session",
} as const satisfies Record<RecordStepMode, ReplaySearchTarget>;

/** Every command whose turn is one move of its own, and which way it goes. */
const TURN_DIRECTIONS = {
  "frame-forward": 1,
  "frame-backward": -1,
  "next-lap": 1,
  "prev-lap": -1,
  "next-session": 1,
  "prev-session": -1,
  "next-incident": 1,
  "prev-incident": -1,
} as const satisfies Partial<Record<ReplayKeyCommand, 1 | -1>>;

type TurnCommand = keyof typeof TURN_DIRECTIONS;

const hasTurn = (command: ReplayKeyCommand): command is TurnCommand => Object.hasOwn(TURN_DIRECTIONS, command);
const isRecordTurn = (command: TurnCommand): command is RecordStepMode => Object.hasOwn(RECORD_TURNS, command);

const WAITING: ReplayPressResult = { kind: "held" };

/** Carries out one press of a key or a dial, or one turn of a dial. See {@link pressReplayKey}. */
export async function pressReplay(
  command: ReplayKeyCommand | CarIncidentCommand,
  by: ReplayKeyPress,
): Promise<ReplayPressResult> {
  // One jump along the record for a key and a turn alike, with no search behind it.
  if (isCarIncidentCommand(command)) return pressCarIncident(command, by);

  if (!isDialTurn(by) || !hasTurn(command)) return pressReplayKey(command, by);

  const ticks = TURN_DIRECTIONS[command] * Math.max(1, Math.trunc(by.steps ?? 1));

  if (isRecordTurn(command)) return turnThroughRecord(command, ticks, by);

  if (command === "next-incident" || command === "prev-incident") return addToSearch("incident", ticks, by);

  return turnFrames(ticks, by);
}

function addToSearch(target: ReplaySearchTarget, ticks: number, { origin }: ReplayKeyPress): ReplayPressResult {
  lapPressLogger().info(`Dial ${target}: stepping by iRacing's search`);
  lapPressLogger().debug(`Dial ${target}: ticks=${ticks}`);
  queueReplaySearch({ target, ticks, origin, owner: `dial-${target}` });

  return WAITING;
}

/**
 * As many frames as the dial turned. One frame with no move on its way is a
 * step; the rest is a jump from where the replay is at the turn, or is headed,
 * since a step sent into a jump on its way ends it thousands of frames off. A
 * playing replay is paused first, so a step goes from wherever the pause catches
 * it. Where the pause has to wait for a search, it is all the turn asks for.
 */
function turnFrames(ticks: number, by: ReplayKeyPress): ReplayPressResult {
  const logger = lapPressLogger();
  const isPlaying = currentReplaySpeed().speed !== 0;
  const telemetry = engineReads().readTelemetry();
  const position = readReplayPosition(telemetry);
  const move = planFrameMove(ticks, position);

  logger.debug(
    `Dial frame: ticks=${ticks}, playing=${isPlaying}, move=${JSON.stringify(move)}, ` +
      `from=${position === null ? "n/a" : `${position.frame}${position.seeking ? " (pending)" : ""}`}, ` +
      `frame=${telemetry?.ReplayFrameNum ?? "n/a"}, time=${telemetry?.ReplaySessionTime?.toFixed(3) ?? "n/a"}, ` +
      `replaying=${telemetry?.IsReplayPlaying ?? "n/a"}`,
  );

  if (isPlaying) {
    const paused = press("dial-frame", { kind: "pause" }, by);

    if (paused.kind === "sent" && !paused.ok) {
      logger.warn("Dial frame skipped: the replay could not be paused");

      return paused;
    }

    // The gate keeps one press waiting, and a frame would take the pause's place: the replay would play on.
    if (paused.kind === "held") return paused;
  }

  if (move.kind === "none") return { kind: "not-sent", reason: move.reason };

  const result =
    move.kind === "step"
      ? press("dial-frame", { kind: "step", direction: move.direction }, by)
      : press("dial-frame", { kind: "jump", frame: move.frame }, by);

  if (result.kind === "not-sent" || (result.kind === "sent" && !result.ok)) {
    logger.warn("Dial frame: the move was not sent");
  }

  return result;
}

/**
 * As many laps or sessions as the dial turned, in one jump. A turn while a
 * search works for the same goes to its count before any start is read, so it
 * never waits for that search's own landings.
 */
function turnThroughRecord(
  command: RecordStepMode,
  ticks: number,
  by: ReplayKeyPress,
): ReplayPressResult | Promise<ReplayPressResult> {
  const target = RECORD_TURNS[command];

  if (isReplaySearchRunning(target)) return addToSearch(target, ticks, by);

  return fromRecordStart(by, (start) =>
    // A turn that waited adds to a search an earlier one has started since.
    isReplaySearchRunning(target) ? addToSearch(target, ticks, by) : turnFromRecordStart(command, ticks, by, start),
  );
}

/** The turn from its settled start. Everything it decides and sends happens before it returns. */
function turnFromRecordStart(
  command: RecordStepMode,
  ticks: number,
  by: ReplayKeyPress,
  start: SettledReplayWalkStart,
): ReplayPressResult {
  const logger = lapPressLogger();
  const target = RECORD_TURNS[command];
  const label = `Dial ${target}`;

  if (start.frame === null && start.reason === "not in a replay") {
    logger.debug(`${label}: ${start.reason}; nothing sent`);

    return { kind: "not-sent", reason: start.reason };
  }

  const telemetry = engineReads().readTelemetry();
  const wanted = Math.abs(ticks);
  const found =
    start.frame === null
      ? { hit: false as const, reason: start.reason }
      : findRecordStep(RECORD_STEPS[command], start.frame, recordStepSource(telemetry), wanted);

  if (!found.hit) {
    logger.debug(`${label}: record MISS (${found.reason}); the whole turn goes to the search`);

    return addToSearch(target, ticks, by);
  }

  const { frame, steps, what } = found;

  logger.info(`${label}: jumping by the record`);
  logger.debug(
    `${label}: ticks=${ticks}, record HIT (${what}); ${steps} of ${wanted} steps to frame ${frame}` +
      (steps < wanted ? "; the record ran out, the rest is dropped" : ""),
  );

  const jump = keepDialPendingSpeed(() =>
    beginReplayJump(`dial-${target}`, telemetry, undefined, now(), { frame, origin: by.origin, rememberSpeed: true }),
  );

  followRecordJump(jump, frame, label);

  return { kind: "sent", ok: true };
}
