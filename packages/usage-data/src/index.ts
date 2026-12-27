/**
 * `@iracedeck/usage-data`: the opt-in usage data client (#1814). This entry is
 * the surface the plugin consumes: `createUsageData` (the service and the
 * recorder over the usage file, the queue, the sender, consent and erase) and
 * `resolveUsageDataPath`, the counting wrapper `withUsageCounting` with the
 * key it counts under (`usageKeyOf`), and the interfaces the composition root
 * fills (`UsageSim`, `UsageSources`) and the actions describe themselves with
 * (`UsageActionDescriptor`). Everything else is internal; this package's tests
 * import its modules directly, and another package's test reaches
 * `describeContext` through `@iracedeck/usage-data/testing`. See `CLAUDE.md`.
 */
export type {
  UsageActionDescriptor,
  UsageIncident,
  UsagePitStop,
  UsageRaceFacts,
  UsageSim,
  UsageSources,
} from "./types.js";
export { usageKeyOf } from "./usage-key.js";
export { createUsageData, type UsageData, type UsageDataService } from "./usage-data-service.js";
export { resolveUsageDataPath } from "./usage-file.js";
export { withUsageCounting } from "./with-usage-counting.js";
