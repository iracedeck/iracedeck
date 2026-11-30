/**
 * `@iracedeck/usage-data`: the opt-in usage data client (#1814). This entry
 * exports the collection side (the counting wrapper and its recorder, the
 * session capture, the day aggregate, the trait tallies and the seal) and the
 * service over it (`createUsageData`: the usage file, the queue, the sender,
 * consent and erase). See `CLAUDE.md`.
 */
export { createDayAggregate, type DayAggregate, DayAggregateSchema, normalizeDayAggregate } from "./day-aggregate.js";
export { type DevSendNow, resolveDevSendNow, USAGE_DEV_SEND_NOW_ENV } from "./dev-send-now.js";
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
export {
  applyQueueCaps,
  dropInstallReports,
  emptyQueue,
  isQueueEmpty,
  type PackedEnvelope,
  packEnvelope,
  QUEUE_MAX_AGE_DAYS,
  type QueuedSession,
  queueInstallReport,
  queueSessionReport,
  removeSent,
  type UsageQueue,
} from "./queue.js";
export { systemScheduler, type UsageScheduler, type UsageTimer } from "./scheduler.js";
export {
  createUsageSender,
  DEFAULT_USAGE_ORIGIN,
  type EndpointResolution,
  endpointAt,
  MAX_RESPONSE_BYTES,
  parseEndpointOrigin,
  resolveUsageEndpoint,
  SEND_TIMEOUT_MS,
  type SendOutcome,
  USAGE_ENDPOINT_ENV,
  USAGE_ERASE_PATH,
  USAGE_REPORT_PATH,
  type UsageEndpoint,
  type UsageSender,
} from "./sender.js";
export { globalSettingsPort, type UsageSettingsPort } from "./settings-port.js";
export {
  createUsageData,
  type CreateUsageDataOptions,
  FIRST_SEND_DELAY_MS,
  FIRST_SEND_JITTER_MS,
  MINUTE_MS,
  PERSIST_INTERVAL_MS,
  SEND_CHECK_INTERVAL_MS,
  USAGE_DATA_SCOPE,
  type UsageData,
  type UsageDataService,
} from "./usage-data-service.js";
export {
  MAX_RETIRED_IDS,
  parseUsageFile,
  type ParsedUsageFile,
  resolveUsageDataPath,
  RETIRED_ID_KEEP_MONTHS,
  type RetiredId,
  USAGE_DATA_COLLISION_FILE_NAME,
  USAGE_DATA_FILE_NAME,
  USAGE_FILE_VERSION,
  type UsageFile,
  UsageFileSchema,
  usageFileProblem,
  type UsageState,
} from "./usage-file.js";
export { isDevVersion, isNewerVersion } from "./version.js";
export { describeContext, withUsageCounting } from "./with-usage-counting.js";
