/**
 * @iracedeck/replay-engine (#1467): the iRacing replay engine, injected once
 * by plugin-runtime's `initReplay` phase.
 *
 * The production surface (#1502): only what a production source outside the
 * engine imports, and the types those functions take or return. The test
 * hooks (`_reset*`, `_configure*`) and the names only other packages' tests
 * reach are on `@iracedeck/replay-engine/testing`; a name only the engine's
 * own tests reach is on neither, imported by relative path. The env itself
 * (`engineEnv`, `engineReads`, `engineLogger`, `setReplayEngineEnv`) is on
 * neither, so only the engine's own modules can reach the injected replay
 * surface.
 *
 * `index.test.ts` holds this file to that, both ways (#1502, #1661): no name
 * here is a `_` hook; every engine type an exported signature names is
 * exported; every value is imported by name by a production source outside
 * the engine (tests, test support, `./testing` entries and `__fixtures__` do
 * not count); and every type is too, unless it is a contract type, one a
 * signature names or a contract type's own declaration does. A production
 * source imports this barrel by name only: a namespace import, `export *`, a
 * default or side-effect import, an empty `import {}` or `export {}`, a
 * dynamic `import(…)` or `require(…)` and a whole-module `import("…")` type
 * are refused, since they name nothing to count.
 */
export { configureReplayEngine } from "./replay-engine-configure.js";
export type { ReplayEngineController, ReplayEngineEnv } from "./replay-engine-env.js";
export type { ReplayCursorClaim } from "./replay-cursor.js";
export type { ReplaySpeed } from "./replay-jump-speed.js";
export type { ReplayPosition } from "./replay-position-state.js";
export {
  type CameraSwitchOptions,
  type CameraSwitchWaitNotice,
  cameraSwitchCount,
  isCameraSwitchWaitingFor,
  requestCameraSwitch,
  subscribeCameraSwitchWaits,
} from "./camera-switch-waiter.js";
export { type LapPressResult, pressJumpToFastestLap } from "./fastest-lap-press.js";
export { pressJumpToRaceStart } from "./race-start-press.js";
export { pressReplay } from "./replay-dial-turns.js";
export { areCarArraysOnScreen } from "./replay-car-arrays.js";
export { findSession } from "./replay-lap-count.js";
export { createReplayMomentReader, isMidSeek, isMoving, type ReplayMoment, type SimReading } from "./replay-moment.js";
export { pressReplaySpeed, type ReplayKeyCommand, type ReplayKeyPress } from "./replay-key-presses.js";
export {
  createReplayStateGroup,
  type ReplaySignal,
  type ReplayStateGroup,
  type ReplayStateReads,
} from "./replay-state-group.js";
export {
  getReplayGateView,
  type ReplayGateView,
  pressReplayCommand,
  type ReplayPressOptions,
  type ReplayGateCommand,
  type ReplayGateEndReason,
  type ReplayGateFactEnd,
  type ReplayGateNotice,
  type ReplayPressResult,
  subscribeReplayGate,
} from "./replay-command-gate.js";
export {
  beginReplayJump,
  describeReplayJump,
  type ReplayJump,
  type ReplayJumpBeginOptions,
  type ReplayJumpOptions,
  type ReplayJumpOutcome,
  type ReplayJumpReport,
  runReplayJump,
} from "./replay-jump-playback.js";
export {
  awaitReplayWalkStart,
  recordedIndexAt,
  type RecordedEntry,
  type RecordedSpanRule,
  type RecordedWalkResult,
  type ReplayWalkDirection,
  resolveReplayWalkStart,
  type ReplayWalkStart,
  type SettledReplayWalkStart,
  walkRecordedEntries,
  walkRecordedIndex,
} from "./replay-record-walk.js";
export { NO_CAR_IDX } from "./replay-record-step.js";
