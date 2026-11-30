/**
 * `@iracedeck/usage-data`: the opt-in usage data client (#1814). This entry
 * exports the collection side: the counting wrapper and its recorder, the
 * day aggregate and the trait tallies. See
 * `CLAUDE.md`.
 */
export { createDayAggregate, type DayAggregate, DayAggregateSchema, normalizeDayAggregate } from "./day-aggregate.js";
export { DEVICE_MODEL_SLUGS, deviceModelSlug, UNKNOWN_DEVICE_MODEL } from "./device-model.js";
export {
  type ContextAppearance,
  type UsageCounter,
  UsageRecorder,
  type UsageRecorderOptions,
  WARNING_ERROR_KIND,
} from "./recorder.js";
export { addDays, type Clock, DAY_MS, isoWeekMonday, systemClock, utcDateOf } from "./time.js";
export {
  createTraitTallies,
  deriveTraits,
  MIN_TRAIT_SESSIONS,
  pruneTraitTallies,
  TRAIT_MAJORITY,
  TRAIT_WINDOW_DAYS,
  type TraitDay,
  type TraitTallies,
  TraitTalliesSchema,
  tallySession,
} from "./trait-tallies.js";
export type { KeyedUsageActionDescriptor, UsageActionDescriptor, UsageSim, UsageSources } from "./types.js";
export { usageKeyOf } from "./usage-key.js";
export { describeContext, withUsageCounting } from "./with-usage-counting.js";
