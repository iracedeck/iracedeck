/**
 * Test support for other packages' tests; never imported by production code.
 * Reached as `@iracedeck/deck-core/testing`.
 *
 * It carries:
 *
 * - The per-context ordering contract suite every deck adapter runs
 *   (`CONTEXT_EVENT_ORDER_SCENARIOS`, #1597) and the harness types an adapter's
 *   test implements to run it.
 * - The REAL dial-gesture helpers and icon throttle, for a test that replaces
 *   the `@iracedeck/deck-core` barrel with `vi.mock` while the hold preview's
 *   timer, the release classifier or the 10/s throttle is what it tests
 *   (#1375). They are re-exported here by relative path, so a mock of the
 *   barrel never reaches them, and the test takes them by package name rather
 *   than by a relative path into this package's `src/`.
 * - The REAL `ContextSettings` (#1761), the per-context write-through settings
 *   record `BaseAction` keeps, for an action-test double of `BaseAction` that
 *   writes settings through the real implementation of `updateSettings` and
 *   `seedSettings`. It is here only, not on the main barrel (#1794): one
 *   record per context is the invariant, and production code never builds a
 *   second.
 * - The REAL `stampSeed` (#1794), the `addedWithVersion` stamp rule
 *   `BaseAction` writes through `seedSettings`, so such a double stamps by the
 *   same rule rather than a copy of it. Not on the main barrel either: only
 *   `BaseAction` stamps.
 * - The REAL `ContextEventOrder` (#1761), for an action test that mocks the
 *   barrel and runs its events through the order an adapter runs them through,
 *   with each event's `isSuperseded` taken from its task's arrival token,
 *   and the REAL `arrivalEventFields` (#1824), with which such a test puts each
 *   event's `isSuperseded` and `hasAppearanceEnded` on it, as an adapter does.
 * - The REAL `CommonSettings` (#1850), for an action test that mocks the
 *   barrel but must parse its settings through real zod, as a test of what
 *   one invalid field does to the rest of a key's settings has to.
 * - The REAL `EffectiveSettingsChannel` (#1864) and its `EffectiveSettingsReader`
 *   type, for an action-test double of `BaseAction` that exposes
 *   `onSendToPlugin` or `publishEffectiveSettings` and backs them with the real
 *   channel rather than a copy of it. Here only, not on the main barrel: the
 *   channel is composed into `BaseAction`, and production code never builds a
 *   second one; the barrel carries the hook's types.
 * - The REAL `migrateLegacyActionToMode` and `migrationUpdate` (#1928), for an
 *   action test that mocks the barrel while the settings migration an action
 *   writes is what it tests. Both are on the main barrel for production too.
 * - The REAL `createRoutedCommander` and the binding dispatcher's accessors
 *   (#2141), for an action test that mocks the barrel while what its presses
 *   send through a sim's own commander is what it tests. All are on the main
 *   barrel too.
 * - The REAL template context, refresh signal, namespace registry and
 *   sim-connection accessors (#1736), for an action test that mocks the barrel
 *   while what its templates resolve to is what it tests. All are on the main
 *   barrel too.
 * - `createFakeSimConnection` (#1736), the scriptable `SimConnection` for a test
 *   that runs over the real deck-core. Here only: a member added to the
 *   interface is then one edit, not one per test.
 *
 * Nothing here imports `vitest`, so deck-core's published code takes no test
 * dependency; the main barrel (`index.ts`) carries what production imports and
 * none of the contract suite.
 */
export {
  CONTEXT_EVENT_ORDER_ACTION_UUID,
  CONTEXT_EVENT_ORDER_HOST_EVENTS,
  CONTEXT_EVENT_ORDER_INPUT_EVENTS,
  CONTEXT_EVENT_ORDER_SCENARIOS,
  type ContextEventOrderAdapter,
  type ContextEventOrderHarness,
  type ContextEventOrderHostEvent,
  type ContextEventOrderPayload,
  type ContextEventOrderScenario,
} from "./context-event-order-scenarios.js";
export { _resetBindingDispatcher, getBindingDispatcher, initializeBindingDispatcher } from "./binding-dispatcher.js";
export { CommonSettings } from "./common-settings.js";
export { arrivalEventFields, ContextEventOrder } from "./context-event-order.js";
export {
  ContextSettings,
  type ContextSettingsUpdater,
  type FirstAppearanceFields,
  type SeedOptions,
  type SettingsWriter,
} from "./context-settings.js";
export { classifyDialRelease, createHoldPreview, NOOP_HOLD_PREVIEW } from "./dial-gesture.js";
export { EffectiveSettingsChannel, type EffectiveSettingsReader } from "./effective-settings-channel.js";
export {
  createFakeSimConnection,
  type FakeSimConnection,
  type FakeSimConnectionOptions,
} from "./fake-sim-connection.test-support.js";
export { IconUpdateThrottle } from "./icon-update-throttle.js";
export { migrateLegacyActionToMode } from "./migrate-legacy-action.js";
export { migrationUpdate } from "./migration-update.js";
export { createRoutedCommander } from "./sim-commander.js";
export {
  _resetSimConnection,
  initializeSimConnection,
  subscribeTemplateRefresh,
  unsubscribeTemplateRefresh,
} from "./sim-connection.js";
export { type StampExtraFault, stampSeed } from "./stamp-seed.js";
export { getTemplateContext } from "./template-context.js";
export { _resetTemplateNamespaces, registerTemplateNamespace } from "./template-namespace-registry.js";
