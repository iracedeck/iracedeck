# @iracedeck/usage-data

The opt-in usage data client (#1814): counting presses, dial turns, callouts and errors, the anonymous session capture, the daily install aggregate and its seal, and the service over them: the install ID, the usage file, the queue, the sender and the consent and erase state. Design record: `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md` (§1 the privacy model, §3 the reports, §5 the client). The wire contract is `@iracedeck/usage-report`'s; this package builds reports with its schemas and never defines a wire shape of its own.

It reads the rest of the plugin through two interfaces it declares, so it imports none of the packages those facts come from: `UsageSim` (the sim, §5.4) and `UsageSources` (everything else, §5.8). `@iracedeck/deck-core` is a type-only dependency (`IDeckActionHandler`, `DeviceType`).

## Modules (`src/`)

- `types.ts` — `UsageActionDescriptor` (`{ settings, mode?, dialMode?, migrate? }`: `dialMode` absent falls back to `mode`, `null` is a dial with no mode field and reports `-`; `migrate(raw, surface)` is the action's own stored-settings migration, applied before the parse), `KeyedUsageActionDescriptor` (plus `key`), `UsageSim`, `UsageSources`.
- `usage-key.ts` — `usageKeyOf(uuid)`: the last dot-separated segment of the registration UUID.
- `with-usage-counting.ts` — `withUsageCounting(handler, descriptor, recorder)` and `describeContext`.
- `recorder.ts` — `UsageRecorder`: today's aggregate, the live contexts, the session length key field, the trait tallies, the UTC day roll.
- `session-capture.ts` — `SessionCapture` over `UsageSim`, the pure `finishSession`, `OpenSessionSchema`, the exhaustive `WIRE_KIND` / `WIRE_EVENT_TYPE` maps.
- `day-aggregate.ts` — `DayAggregateSchema` and helpers; `trait-tallies.ts` — `TraitTalliesSchema`, `tallySession`, `deriveTraits`.
- `seal.ts` — `sealDay(aggregate, inputs)`, `reportedMinutes`, `bindingStateOf`, `actionSettingsHistogram`, `truncateToCaps`, `readSealInputs`.
- `device-model.ts` — `<host>:<model>` slugs; `time.ts` — the injected `Clock` and the UTC day and ISO week helpers.
- `usage-data-service.ts` — `createUsageData(options)` → `{ recorder, service }`, `USAGE_DATA_SCOPE`, the timer constants.
- `usage-file.ts` — `usage-data.json`: `UsageFileSchema`, `resolveUsageDataPath`, `usageFileProblem` (the store's `validate`), the field-by-field `parseUsageFile`, retired-id pruning (`retireId`, `pruneRetiredIds`).
- `queue.ts` — the sealed queue: `applyQueueCaps` (8 days, 100 sessions), `packEnvelope`, `removeSent`. `sender.ts` — `resolveUsageEndpoint`, `createUsageSender` and its `SendOutcome`s. `dev-send-now.ts` — `resolveDevSendNow`, the development seal-and-send-now switch.
- `settings-port.ts` — `UsageSettingsPort` and `globalSettingsPort`; `scheduler.ts` — the injected `UsageScheduler` (real timers `unref`'d); `version.ts` — `isDevVersion`, `isNewerVersion` (SemVer precedence, no `semver` dependency).
- `usage-fakes.test-support.ts`, `usage-service-fakes.test-support.ts` — the fake clock, `UsageSim`, scheduler, settings port, sources, fetch and sealed reports the tests share; not exported.

## Invariants

- **Nothing is ever counted into a session (spec §1).** Presses, dial ticks, callouts and errors go to the install aggregate only, keyed by `recorder.sessionLength`, which the capture sets on open (the scheduled length value) and clears on close (`no-session`). The open session (`OpenSession`) holds its descriptor and times, never a count; a test compares the open session of a run with fifty presses against one with none.
- **Off costs one boolean read.** The wrapper reads `recorder.enabled` before anything else, every recorder member returns at its first line while it is false, and the capture's tick returns at its first line too.
- **A press always happens.** The wrapper records synchronously, before forwarding, in its own `try`/`catch`; the handler's own result (the same promise, or the same synchronous throw) is what the caller gets.
- **Time is injected.** Nothing calls `Date.now()` but `systemClock`; the day is the UTC date, the week the ISO Monday of the UTC end date.
- **Truncation precedes validation.** `sealDay` cuts every array and map to its `INSTALL_REPORT_CAPS` cap (highest counts kept, ties by key fields), then trims to `ENVELOPE_PACKING_BYTES` (lowest `actionSettings`, then `layout`, then `callouts`, `dialTicks`, `presses` only if still over), then validates; invalid is `null` with a debug line naming paths, never values.
- **`reportedMinutes` is the one place the minute step (30, confirmed by the PO) is applied.**

## Decisions the spec left to the client

- **Error kinds.** A boundary report is `name` or `name:subKey` (falling back to `name`, then `other`, when it leaves the grammar). A raised warning is `warning:<id>` when the id is in `warningIds`, otherwise `warning:other`.
- **Devices.** `<host>:<model>` where `<host>` is `UsageSources.deviceHost` (the deck maker, not `build.platform`), the model the `DeviceType` member's name in kebab case from a table the compiler holds exhaustive, `unknown` without a type and `type-<id>` for an id newer than the build. Decks are distinct `deviceId`s (a missing one counts as one deck).
- **Action settings come from the events, not a source.** `onWillAppear` / `onDidReceiveSettings` parse the payload with the descriptor's schema and keep its reportable values per context in the aggregate (`contextSettings`), so a day sealed at the next start still has them. The histogram is over the day's contexts as last seen; a context that switched on usage data mid-run is registered from its first press.
- **The new day starts with the deck.** At the UTC roll the contexts still on the deck are recorded into the new day's layout, devices and settings.
- **Traits.** Replays are not tallied. Race length reads races by scheduled bucket, or by driven bucket for a race with no time limit (`lt20m`, `20-45m` sprint; `45-90m`, `90m-3h` mid; `3-6h`, `gt6h` endurance). Event mix reads sessions of the four trait event types only. The five-session floor applies to each trait's own population, the stricter reading of spec §1. A value is the trait at 60 % or more, else `mixed`.
- **Disconnect.** The capture closes on a sampled tick that finds the sim gone and on `poll()`, which the service calls from its minute timer, since a gone sim may tick no more; either way the session ends at its last sample.

## The service (`createUsageData`)

`createUsageData({ sources, sim, path, version, env?, logger?, clock?, scheduler?, fetch?, random?, randomUUID?, settings?, store?, … })` constructs only. `service.start()` reads the usage file (retried on the settings back-off) and awaits `whenSettled()`, since consent is read from the loaded settings; then it lifts the off switch for a semver-newer build, reconciles consent, restores (today's aggregate, sealed when older; the traits; a crashed run's open session through `closeRestored`), subscribes and arms. The composition root registers `process.on("exit", () => service.flushSync())`; the service registers nothing on the process. Every member is bound, so `{ get: service.preview }` works.

- **Collecting** is `enabled toggle && installId && !stoppedForVersion && running`; `recorder.enabled` and the minute timer follow it, nothing else.
- **Consent is driven by the toggle's change, not its value at a start.** The settings listener acts on a change of `usageDataEnabled` (stamping the asked marker, then opt-in or opt-out). At start, a scope below `USAGE_DATA_SCOPE` or none while on writes the toggle off and removes the marker, with the last-seen toggle set first so the listener does not re-stamp it; off with collected state applies the opt-out.
- **Inactive runs never write.** An unreadable usage file (after the back-off) or a newer build's (`version` > 1) leaves the service counting, sending and writing nothing for the run; only the asked-marker stamping still works. A corrupt or non-usage file is moved aside by the store (`usageFileProblem`), costing its contents.
- **A bad part costs that part.** `parseUsageFile` reads each field on its own and validates each queued report with `usage-report`'s schema; one bad entry never costs the id or the pending erase.
- **Sending.** One request chain, so requests never overlap. A check (first at 3 min + `random()`·10 min after settling, then every 30 min) waits while a session is open, sends a pending erase whatever the toggle and the off switch say, then, while collecting and past `nextSendAt`, packs and sends one envelope, setting `nextSendAt` to the next UTC midnight before the request. A `-dev` build, or an override that is not a bare `http(s)` origin, sends nothing, with one debug line per run. `IRACEDECK_USAGE_ENDPOINT` is an origin; `/api/usage/report` and `/api/usage/erase` are appended.
- **Seal and send now (development).** `IRACEDECK_USAGE_DEV_SEND_NOW=1` counts only beside an `IRACEDECK_USAGE_ENDPOINT` that is a valid origin off iracedeck.com and its subdomains (else one `ignored` debug line); then the first check is a minute after settling and every minute after, and each (never in a session, only while collecting) seals today so far, queues it and sends, ignoring and never setting `nextSendAt`. The seal is a snapshot and counting continues in the same aggregate, so a report of a date is always the day so far: queueing replaces the queued one of that date without losing a count, the UTC roll's real seal replaces an unsent one, and no date is queued or packed twice. A snapshot equal to the last accepted one is not queued, so idle minutes send nothing. A fresh aggregate per send was rejected: replacing an unsent delta would lose counts, and the BigQuery view keeps one row per `(install, date)`, so deltas would read as partial days.
- **Outcomes.** Accepted: the sent items leave the queue (by identity) and the envelope becomes `lastSent`. Refused (400, 413): the sent items leave. Stop (200 `stop`, 410): `stoppedForVersion`, queue, today and the open session dropped. Anything else: kept for the next day. Erase: only `accepted` clears its ids from `pendingErase` and `retiredIds`; anything else waits for the next check. Every outcome is one debug line, never info, warn or error.
- **Erase ids.** Delete my data puts the current id into `pendingErase` (not `retiredIds`) with the retired ones, and sends in batches of `MAX_ERASE_INSTALL_IDS`.
- **Preview** follows `app-constants`' `UsageDataPreview`: `nextSend` and `today` null unless `collecting`; `lastSent` is shown in every state; an inactive run reads `off`.
- **Persisted** at every seal, session close, transition and outcome, every 5 minutes while collecting, and at exit; never per count.
