/**
 * Test support for other packages' tests (#1814); never imported by production
 * code. Reached as `@iracedeck/usage-data/testing`.
 *
 * `describeContext` is how the counting wrapper reads one context's settings
 * event (its mode and its reportable settings), so `iracing-actions`' catalog
 * test can hold each action's descriptor to what usage data would report for
 * it. No production source outside this package calls it, which is why it is
 * not on the barrel. `WITHHELD_CALLOUTS` and `WITHHELD_EVENTS` are here for the same reason, so
 * `plugin-runtime` can hold them to the registered catalog (#1883). Nothing here
 * imports `vitest`.
 */
export { WITHHELD_CALLOUTS, WITHHELD_EVENTS } from "./withheld-callouts.js";
export { describeContext } from "./with-usage-counting.js";
