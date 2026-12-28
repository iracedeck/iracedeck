/**
 * @iracedeck/sim-contract
 *
 * What the deck and a sim agree on (#714): the neutral state a sim fills, the
 * commands a driver can give, and how a sim says it carries each one out.
 */
export type { CommandOrigin, IntentRoute, SendOptions, SendOutcome, SimCommander, SimRouteTable } from "./commander.js";
export { SIM_INTENTS, type SimIntent } from "./intents.js";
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
export type { CarState, SimState, SimStateGroup } from "./state.js";
export { STATE_FIELDS, type StateField, type StateFieldPath } from "./state-fields.js";
export {
  createSimStateSource,
  type SimStateSource,
  type SimStateSourceOptions,
  type StateGroupProvider,
  type StateGroupProviders,
  type StateSignal,
} from "./state-source.js";
