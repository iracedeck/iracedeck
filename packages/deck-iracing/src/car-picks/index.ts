/**
 * Which car the camera watches: every pick, once. The sends go through this package's own SDK singleton, so a key
 * whose command the commander carries out and a dial that sends for itself
 * share them (#1806, #714).
 */
export {
  canAskFocusOn,
  canAskMyCar,
  canStepCarNumber,
  canSwitchByPosition,
  carNumberStepTarget,
  type CarPickMiss,
  type CarPickReads,
  type CarPickTarget,
  FOCUS_ON_SWITCH_NAMES,
  FOCUS_ON_TARGETS,
  type FocusOnTarget,
  isFocusOnTarget,
  MAX_SWITCH_POSITION,
  type MyCarTarget,
  resolveMyCar,
  resolveSwitchCarNumberRaw,
  sendCarNumber,
  sendCarNumberStep,
  sendFocusOn,
  sendMarkerView,
  sendMyCar,
  sendSwitchByCarNumber,
  sendSwitchByPosition,
} from "./car-picks.js";
export { type CarPickGroup, type CarPickGroupSource, setCarPickGroupSource } from "./car-pick-group.js";
export { noteCameraKeyTap } from "./car-cycle-focus.js";
export { carNumberRawAtPosition, resolveRaceOrder } from "./race-order.js";
export {
  _resetTrackOrderSteps,
  type CarStepDirection,
  cancelTrackOrderSteps,
  describeCarStep,
  stepTrackOrder,
  type TrackOrderStepIo,
} from "./track-order-steps.js";
