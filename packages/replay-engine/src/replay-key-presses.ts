/**
 * What each replay command a driver can ask for does, one press at a time
 * (#714): the speed ladder, the frame step, the walk through the replay record
 * with iRacing's own search behind a miss, the incident search and the jumps
 * to either end. Moved here from the Replay Control action, so a key only
 * names the command.
 *
 * Every one goes through the replay command gate (`replay-command-gate.ts`,
 * #1430), which takes the cursor and decides whether it goes out now, waits,
 * or is not sent. The presses that jump to a lap or to the race start are
 * `fastest-lap-press.ts` and `race-start-press.ts`.
 */
import { getCarNumberRawFromSessionInfo, readSubSessionId, type TelemetryData } from "@iracedeck/iracing-sdk";
import { getReplaySessionStore, isReplaySessionStoreInitialized } from "@iracedeck/replay-store";

import { now } from "./engine-clock.js";
import { lastListedSessionNum } from "./green-flag-target.js";
import { lapPressLogger, readSessionInfo, runJumpToFrame } from "./lap-press.js";
import { LAP_START_APPROACH_FRAMES } from "./lap-walk.js";
import { pressReplayCommand, type ReplayGateCommand, type ReplayPressResult } from "./replay-command-gate.js";
import { engineEnv, engineReads } from "./replay-engine-env.js";
import { observeIncidentSearch } from "./replay-incident-observer.js";
import { beginReplayJump, describeReplayJump, type ReplayJump } from "./replay-jump-playback.js";
import { PAUSED, type ReplaySpeed, speedFromMultiplier } from "./replay-jump-speed.js";
import { findRecordStep, RECORD_STEPS, type RecordStepMode, type RecordStepSource } from "./replay-record-step.js";
import { formatSpeedDisplay } from "./replay-speed-format.js";
import { keepDialPendingSpeed, reverseRememberedSpeed } from "./replay-speed-state.js";
import { currentReplaySpeed } from "./replay-speed-view.js";
import { awaitReplayWalkStart, type SettledReplayWalkStart } from "./replay-walk-start.js";

/** Who pressed, and how. */
export interface ReplayKeyPress {
  /** The opaque token of what pressed: a key's context id, a dial's own. */
  readonly origin: string;
  /** Whether it goes on from the press before: a held key repeating or a dial turning, which waits behind a search rather than take it over. */
  readonly repeat?: boolean;
  /** Whether it is a dial, whose speeds are the ones its Play / Pause resumes. */
  readonly isDial?: boolean;
  /** How far the step commands (fast forward, rewind, the slow motions) move a replay already going their way. 1 by default. */
  readonly steps?: number;
}

/** Whether a press is a dial's turn, which carries no token of its own unless what it does shows as working. */
export const isDialTurn = ({ isDial, repeat }: ReplayKeyPress): boolean => isDial === true && repeat === true;

/** The top of iRacing's speed ladder, in either direction, and the slowest its slow motion is sent. */
const MAX_SPEED = 16;

/** Playing forward at 1x from a stop, which iRacing has a command of its own for. */
const PLAY: ReplayGateCommand = { kind: "speed", speed: 1, slowMotion: false, send: (r) => r.play() };
const PAUSE: ReplayGateCommand = { kind: "pause" };

const speedCommand = (speed: ReplaySpeed): ReplayGateCommand => ({ kind: "speed", ...speed });

/** A further step in fast forward or rewind, or 2x into it from anything else. */
function nextFast(from: ReplaySpeed, direction: 1 | -1, steps: number): ReplaySpeed {
  const size = from.speed * direction;

  return {
    speed: direction * (!from.slowMotion && size >= 2 ? Math.min(size + steps, MAX_SPEED) : 2),
    slowMotion: false,
  };
}

/** A further step into slow motion, or 1/2x from anything else. Never faster than now: iRacing itself can sit at 1/17x. */
function nextSlow(from: ReplaySpeed, direction: 1 | -1, steps: number): ReplaySpeed {
  const divisor = from.speed * direction;

  return {
    speed: direction * (from.slowMotion && divisor >= 2 ? Math.max(divisor, Math.min(divisor + steps, MAX_SPEED)) : 2),
    slowMotion: true,
  };
}

/** One rung faster the way it plays, from a stop to 1x; null at the top. */
function fasterCommand(from: ReplaySpeed): ReplayGateCommand | null {
  const size = Math.abs(from.speed);
  const sign = from.speed < 0 ? -1 : 1;

  if (size === 0) return PLAY;

  if (from.slowMotion) {
    return speedCommand(size > 2 ? { speed: (size - 1) * sign, slowMotion: true } : { speed: sign, slowMotion: false });
  }

  return size < MAX_SPEED ? speedCommand({ speed: (size + 1) * sign, slowMotion: false }) : null;
}

/** One rung slower the way it plays, from a stop to 1/2x; null at the bottom. */
function slowerCommand(from: ReplaySpeed): ReplayGateCommand | null {
  const size = Math.abs(from.speed);
  const sign = from.speed < 0 ? -1 : 1;

  if (from.slowMotion) {
    return size < MAX_SPEED ? speedCommand({ speed: (size + 1) * sign, slowMotion: true }) : null;
  }

  return speedCommand(
    size > 1 ? { speed: (size - 1) * sign, slowMotion: false } : { speed: 2 * sign, slowMotion: true },
  );
}

/** The commands whose send is worked out from the speed the replay plays at, null for nothing left to do. */
const SPEED_COMMANDS = {
  "play-pause": (from) => (from.speed === 0 ? PLAY : PAUSE),
  "play-backward": (from) => (from.speed === 0 ? speedCommand({ speed: -1, slowMotion: false }) : PAUSE),
  stop: () => PAUSE,
  "fast-forward": (from, steps) => speedCommand(nextFast(from, 1, steps)),
  rewind: (from, steps) => speedCommand(nextFast(from, -1, steps)),
  "slow-motion": (from, steps) => speedCommand(nextSlow(from, 1, steps)),
  "slow-motion-rewind": (from, steps) => speedCommand(nextSlow(from, -1, steps)),
  "speed-increase": fasterCommand,
  "speed-decrease": slowerCommand,
} as const satisfies Record<string, (from: ReplaySpeed, steps: number) => ReplayGateCommand | null>;

/** The commands that are one gate command, whatever the replay does. */
const PLAIN_COMMANDS = {
  "frame-forward": { kind: "step", direction: 1 },
  "frame-backward": { kind: "step", direction: -1 },
  "jump-to-beginning": { kind: "go-to", end: "start" },
  "jump-to-live": { kind: "go-to", end: "end" },
} as const satisfies Record<string, ReplayGateCommand>;

/** The same speed the other way. Paused, it stays paused and only what it resumes at turns round. */
function pressReverse(by: ReplayKeyPress): ReplayPressResult {
  const from = currentReplaySpeed();

  if (from.speed !== 0) return press("reverse", speedCommand({ ...from, speed: -from.speed }), by);

  const resume = reverseRememberedSpeed();

  lapPressLogger().info("Replay reverse executed");
  lapPressLogger().debug(`Paused; nothing sent, resumes at ${formatSpeedDisplay(resume.speed, resume.slowMotion)}`);

  return { kind: "sent", ok: true };
}

const INCIDENT_COMMANDS = {
  "next-incident": { search: "nextIncident", label: "Next incident" },
  "prev-incident": { search: "prevIncident", label: "Previous incident" },
} as const;

/** The replay commands {@link pressReplayKey} carries out, each also the name it takes the cursor under. */
export type ReplayKeyCommand =
  | keyof typeof SPEED_COMMANDS
  | keyof typeof PLAIN_COMMANDS
  | keyof typeof INCIDENT_COMMANDS
  | RecordStepMode
  | "reverse";

const has = <Table extends object>(table: Table, key: PropertyKey): key is keyof Table => Object.hasOwn(table, key);

/** What came of a press, in one word for the log. */
function describeResult(result: ReplayPressResult): string {
  return result.kind === "sent" ? String(result.ok) : result.kind;
}

/** One press through the gate, logged as `command`. A turn of a dial carries no token, so a spin never shows as working or not done. */
export function press(command: string, gateCommand: ReplayGateCommand, by: ReplayKeyPress): ReplayPressResult {
  const send = (): ReplayPressResult =>
    pressReplayCommand(gateCommand, {
      by: command,
      origin: isDialTurn(by) ? undefined : by.origin,
      repeat: by.repeat === true,
      rememberSpeed: by.isDial === true,
    });
  // A dial goes on from the speed it sent last, though this takes the cursor from it.
  const result = by.isDial === true && gateCommand.kind !== "go-to" ? keepDialPendingSpeed(send) : send();
  const to =
    gateCommand.kind === "speed" ? `, to ${formatSpeedDisplay(gateCommand.speed, gateCommand.slowMotion)}` : "";

  lapPressLogger().info(`Replay ${command} executed`);
  lapPressLogger().debug(`Result: ${describeResult(result)}${to}`);

  return result;
}

/**
 * Carries out one press. It resolves once what it decides has been sent or
 * handed to the gate; a lap or session step pressed while a search is on its
 * way waits for that search's landing first. Rejects only for a step whose
 * decision threw.
 */
export async function pressReplayKey(command: ReplayKeyCommand, by: ReplayKeyPress): Promise<ReplayPressResult> {
  if (command === "reverse") return pressReverse(by);

  if (has(SPEED_COMMANDS, command)) {
    const from = currentReplaySpeed();
    const next = SPEED_COMMANDS[command](from, by.steps ?? 1);

    if (next === null) {
      const at = formatSpeedDisplay(from.speed, from.slowMotion);

      lapPressLogger().debug(`Replay ${command}: already at ${at}, nothing sent`);

      return { kind: "not-sent", reason: `already at ${at}` };
    }

    return press(command, next, by);
  }

  if (has(PLAIN_COMMANDS, command)) {
    const result = press(command, PLAIN_COMMANDS[command], by);

    // In a live session this leaves the replay for the car: every replay
    // consumer must read live at once, not hold the old replay frame through
    // the post-seek grace (#1230, #1324). In a saved replay it is only a seek,
    // and the controller leaves its state alone. Only for a command that went
    // out now: one waiting behind a search has not.
    if (command === "jump-to-live" && result.kind === "sent" && result.ok) engineReads().leftForLive();

    return result;
  }

  if (has(INCIDENT_COMMANDS, command)) return pressIncidentSearch(command, by);

  return pressRecordStep(command, by);
}

/** Plays the replay at `multiplier`: 1 as it was driven, a fraction in slow motion, negative backwards, 0 a pause. */
export function pressReplaySpeed(multiplier: number, by: ReplayKeyPress): ReplayPressResult {
  const speed = speedFromMultiplier(multiplier);

  // A speed of 0 is a pause, which the gate treats as one: never sent into a jump under way.
  return press("set-speed", speed.speed === PAUSED.speed ? PAUSE : speedCommand(speed), by);
}

/** iRacing's own search, with where it lands compared to the recorded incidents, at debug (#1426). */
function pressIncidentSearch(command: keyof typeof INCIDENT_COMMANDS, by: ReplayKeyPress): ReplayPressResult {
  const { search, label } = INCIDENT_COMMANDS[command];
  const camCarIdx = engineReads().readTelemetry()?.CamCarIdx;
  const at = {
    label,
    frame: engineEnv().controller?.getReplayState().frame ?? null,
    camCarIdx: typeof camCarIdx === "number" ? camCarIdx : null,
  };
  const result = press(command, { kind: "search", search }, by);

  // It sends nothing.
  void observeIncidentSearch(result, at, {
    logger: lapPressLogger(),
    readTelemetry: () => engineReads().readTelemetry(),
    listIncidents: () => {
      if (!isReplaySessionStoreInitialized()) return { hit: false, reason: "no store" };

      const subSessionId = readSubSessionId(readSessionInfo());

      return getReplaySessionStore().incidents.list(subSessionId === null ? undefined : { subSessionId });
    },
  });

  return result;
}

function myCarIdxOf(sessionInfo: unknown): number | null {
  const carIdx = (sessionInfo as { DriverInfo?: { DriverCarIdx?: unknown } } | null)?.DriverInfo?.DriverCarIdx;

  return typeof carIdx === "number" ? carIdx : null;
}

/**
 * What a record step reads (#1426) besides its anchor, with the camera car
 * from `telemetry`: the store, the SubSessionID scope, the car numbers, the
 * lap approach and the event's last session, from the session info the SDK
 * holds now. The one source behind the lap, session and one car's incident
 * steps, a key's and a dial's (#801), and what the neutral state says of them.
 */
export function recordStepSource(telemetry: TelemetryData | null): RecordStepSource {
  const sessionInfo = readSessionInfo();
  const subSessionId = readSubSessionId(sessionInfo);

  return {
    store: isReplaySessionStoreInitialized() ? getReplaySessionStore() : null,
    scope: subSessionId === null ? undefined : { subSessionId },
    camCarIdx: telemetry?.CamCarIdx,
    myCarIdx: myCarIdxOf(sessionInfo),
    carNumberRaw: (carIdx) => getCarNumberRawFromSessionInfo(sessionInfo, carIdx),
    lapApproachFrames: LAP_START_APPROACH_FRAMES,
    lastSessionNum: lastListedSessionNum(sessionInfo),
  };
}

/**
 * One lap or session press (#1426): a step through the record
 * (`replay-record-step.ts`), measured from where the replay is headed, else
 * the cursor (`replay-walk-start.ts`).
 *
 * The start is `awaitReplayWalkStart`'s (#1660): the pending target while one
 * stands; while a search of the plugin's is still on its way, its landing,
 * which the press waits for with its origin's still mark showing; else the
 * cursor. Everything the step decides and sends happens in
 * {@link stepFromRecordStart}, run synchronously once the start is settled, so
 * a second press waiting on the same search reads this one's target and steps
 * on from it.
 */
function pressRecordStep(mode: RecordStepMode, by: ReplayKeyPress): Promise<ReplayPressResult> {
  return fromRecordStart(by, (start) => stepFromRecordStart(mode, by, start));
}

/** Runs `act` from where a lap or session step starts, once that is settled (`awaitReplayWalkStart`). */
export function fromRecordStart(
  { origin }: ReplayKeyPress,
  act: (start: SettledReplayWalkStart) => ReplayPressResult,
): Promise<ReplayPressResult> {
  return awaitReplayWalkStart(
    () => engineEnv().controller?.getReplayState(Date.now()) ?? { inReplay: false, cursorFrame: null },
    () => engineReads().readTelemetry(),
    act,
    { origin },
  );
}

/**
 * The step of a lap or session press from its settled start (#1426, #1660),
 * with the telemetry read now, since a press that waited for a search to land
 * reads a later replay than the one it was pressed on. Everything it decides
 * and sends happens before it returns; the jump's own wait runs on in the
 * background.
 *
 * - **Outside a replay** nothing is sent: iRacing honours replay commands only
 *   out of the car. A standing target is a start either way.
 * - **No cursor** to step from — no standing target, no search of the plugin's
 *   on its way, and a tick still reading mid-seek past the exit grace and the
 *   seek hold (a seek not of the plugin's in a saved replay) — is a miss like
 *   the record's own: a step from there would send the list's first entry, so
 *   iRacing's search goes instead, through the gate, which holds it while a
 *   seek shows.
 * - **A hit** is one waited record jump to the landing frame
 *   (`beginReplayJump`, its frame recorded as the target before its pause,
 *   then `runJumpToFrame`, `jump.end()` in a `finally`), carrying the press's
 *   origin token. Claiming the cursor cancels a Jump to Fastest Lap walk in
 *   flight. No camera switch: a lap list is the viewed car's, a session
 *   belongs to everyone.
 * - **A miss** sends iRacing's own search through the gate, which holds it
 *   behind a jump or a search of the plugin's that is still under way.
 */
function stepFromRecordStart(
  mode: RecordStepMode,
  by: ReplayKeyPress,
  start: SettledReplayWalkStart,
): ReplayPressResult {
  const { search, label } = RECORD_STEPS[mode];
  const logger = lapPressLogger();

  if (start.frame === null && start.reason === "not in a replay") {
    logger.debug(`${label}: ${start.reason}; nothing sent`);

    return { kind: "not-sent", reason: start.reason };
  }

  const searchOnMiss = (reason: string): ReplayPressResult => {
    logger.debug(`${label}: record MISS (${reason})`);

    return press(mode, { kind: "search", search }, by);
  };

  if (start.frame === null) return searchOnMiss(start.reason);

  const telemetry = engineReads().readTelemetry();
  const found = findRecordStep(RECORD_STEPS[mode], start.frame, recordStepSource(telemetry));

  if (!found.hit) return searchOnMiss(found.reason);

  const { frame, what } = found;

  logger.info(`${label} executed`);
  logger.debug(`${label}: record HIT (${what}); from ${start.from} frame ${start.frame} to ${frame}`);

  followRecordJump(
    beginReplayJump(`replay-control-${mode}`, telemetry, undefined, now(), { frame, origin: by.origin }),
    frame,
    label,
  );

  return { kind: "sent", ok: true };
}

/**
 * Lets a jump to a recorded frame run on in the background to its end, logged
 * under `label`. `afterLanding` is what the jump was begun with.
 */
export function followRecordJump(jump: ReplayJump, frame: number, label: string, afterLanding?: () => boolean): void {
  void (async () => {
    try {
      const outcome = await runJumpToFrame(jump, { frame, label, afterLanding });

      // A jump that stopped short was logged by `runJumpToFrame`.
      if (outcome.kind !== "stopped") {
        lapPressLogger().debug(`${label}: ${describeReplayJump(outcome, frame).detail}`);
      }
    } catch (error) {
      lapPressLogger().error(`${label}: jump failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      jump.end();
    }
  })();
}
