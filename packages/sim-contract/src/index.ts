/**
 * @iracedeck/sim-contract
 *
 * What the deck and a sim agree on (#714): the neutral state a sim fills, the
 * commands a driver can give, and how a sim says it carries each one out.
 */
export {
  type CameraGroupMatch,
  matchCameraGroup,
  resolveCameraGroups,
  type ResolvedCameraGroups,
  stepCameraGroup,
} from "./camera-groups.js";
export {
  type CommandOrigin,
  type CommandProgress,
  type IntentRoute,
  NO_PROGRESS,
  type ProgressChange,
  type SendOptions,
  type SendOptionsFor,
  type SendOutcome,
  type SimCommander,
  type SimRouteTable,
} from "./commander.js";
export {
  type IntentValues,
  type PlainIntent,
  type PlainSteppedIntent,
  type ReplayIntent,
  SIM_INTENTS,
  type SimIntent,
  type SteppedIntent,
} from "./intents.js";
export {
  all,
  type AllIntents,
  any,
  type AnyIntent,
  bySetting,
  type IntentBySetting,
  type ModeCommands,
  one,
  type OneIntent,
} from "./mode-commands.js";
export type {
  DrsState,
  EngineState,
  CameraState,
  CarState,
  DisplayState,
  FuelState,
  GapToCar,
  MarkerOrigin,
  MarkerPick,
  NearMarker,
  PitState,
  RaceState,
  ReplayMarkersState,
  ReplayState,
  SessionState,
  SimState,
  SimStateGroup,
  StepsEitherWay,
  SessionEntry,
  SessionKind,
  TireChangeGranularity,
  TireTreadTemperatures,
  TrackWetnessLevel,
} from "./state.js";
export { STATE_FIELDS, type StateField, type StateFieldPath } from "./state-fields.js";
export { type FieldUnits, stateValueText, unitsOfField } from "./state-text.js";
export {
  createSimStateSource,
  NO_REPLAY,
  UNKNOWN_CAMERA,
  UNKNOWN_REPLAY,
  type SimStateSource,
  type SimStateSourceOptions,
  type StateGroupProvider,
  type StateGroupProviders,
  type StateSignal,
} from "./state-source.js";
