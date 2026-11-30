/**
 * `@iracedeck/usage-data`: the opt-in usage data client (#1814). This entry
 * exports the collection side: the counting wrapper and its recorder, the
 * session capture, the day aggregate, the trait tallies and the seal. See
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
export {
  actionSettingsHistogram,
  bindingStateOf,
  buildInstallReport,
  envelopeBytes,
  readSealInputs,
  REPORTED_MINUTES_STEP,
  reportedMinutes,
  sealDay,
  type SealInputs,
  truncateToCaps,
} from "./seal.js";
export {
  type DescriptorEventType,
  finishSession,
  MAX_SAMPLE_GAP_MS,
  MIN_DRIVEN_MS,
  MIN_PRESENCE_MS,
  type OpenSession,
  OpenSessionSchema,
  SAMPLE_INTERVAL_MS,
  SessionCapture,
  type SessionCaptureOptions,
  type SessionCloseReason,
  type SessionOutcome,
  uncontrolledForWire,
  WIRE_EVENT_TYPE,
  WIRE_KIND,
  wireEventTypeOf,
  wireKindOf,
} from "./session-capture.js";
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
