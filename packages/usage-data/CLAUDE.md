# @iracedeck/usage-data

The opt-in usage data client (#1814): counting presses, dial turns, callouts and errors, the anonymous session capture, the daily install aggregate and its seal, and (from B2b on) the install ID, the usage file, the queue, the sender and the consent state. Design record: `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md` (§1 the privacy model, §3 the reports, §5 the client). The wire contract is `@iracedeck/usage-report`'s; this package builds reports with its schemas and never defines a wire shape of its own.

It reads the rest of the plugin through two interfaces it declares, so it imports none of the packages those facts come from: `UsageSim` (the sim, §5.4) and `UsageSources` (everything else, §5.8). `@iracedeck/deck-core` is a type-only dependency (`IDeckActionHandler`, `DeviceType`).

## Modules (`src/`)

- `types.ts` — `UsageActionDescriptor` (`{ settings, mode?, dialMode? }`), `KeyedUsageActionDescriptor` (plus `key`), `UsageSim`, `UsageSources`.
- `usage-key.ts` — `usageKeyOf(uuid)`: the last dot-separated segment of the registration UUID.
- `with-usage-counting.ts` — `withUsageCounting(handler, descriptor, recorder)` and `describeContext`.
- `recorder.ts` — `UsageRecorder`: today's aggregate, the live contexts, the session length key field, the trait tallies, the UTC day roll.
- `session-capture.ts` — `SessionCapture` over `UsageSim`, the pure `finishSession`, `OpenSessionSchema`, the exhaustive `WIRE_KIND` / `WIRE_EVENT_TYPE` maps.
- `day-aggregate.ts` — `DayAggregateSchema` and helpers; `trait-tallies.ts` — `TraitTalliesSchema`, `tallySession`, `deriveTraits`.
- `seal.ts` — `sealDay(aggregate, inputs)`, `reportedMinutes`, `bindingStateOf`, `actionSettingsHistogram`, `truncateToCaps`, `readSealInputs`.
- `device-model.ts` — `<host>:<model>` slugs; `time.ts` — the injected `Clock` and the UTC day and ISO week helpers.
- `usage-fakes.test-support.ts` — the fake clock, fake `UsageSim` and descriptor the tests share; not exported.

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

## State the usage file persists (B2b)

All plain JSON with a zod schema here, written and read as they are:

- `recorder.aggregate` (`DayAggregateSchema`) — load with `recorder.loadAggregate`, then `rollIfDayChanged()`, which hands an older day to `onDayEnded`.
- `recorder.traits` (`TraitTalliesSchema`) — load with `recorder.loadTraits`.
- `capture.openSession` (`OpenSessionSchema`, nullable) — at a start that finds one, `capture.closeRestored(session)`.

`recorder.isDirty()` / `markClean()` tell the service when to persist; the open session's driven time changes every second while open, so it is persisted on the service's own schedule.

## Wiring (what the service does with this)

Construct the recorder with `onDayEnded: (day) => sealDay(day, readSealInputs(sources, sim, { installId, traits: recorder.traits }))`, the capture with the recorder and an `onReport` that queues; `recorder.attach(sources)` and `capture.start()` subscribe; the minute timer calls `recorder.addMinute(sim.isConnected())`, `capture.poll()` and `recorder.rollIfDayChanged()`; exit calls `capture.closeForExit()`. The envelope refuses install reports of two install IDs or a repeated date, so the sender packs one ID's reports per request.
