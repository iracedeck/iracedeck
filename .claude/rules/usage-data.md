---
paths:
  - "packages/usage-report/**"
  - "packages/usage-data/**"
  - "packages/usage-endpoint/**"
  - "packages/app-constants/src/usage-data.ts"
  - "packages/settings/src/global-settings.ts"
  - "packages/settings/src/pi-warnings.ts"
  - "packages/iracing-actions/src/actions/*/*.ts"
  - "packages/iracing-actions/src/actions/usage-catalog.ts"
  - "packages/plugin-runtime/src/phases/usage-data.ts"
  - "packages/iracing-runtime/src/actions.ts"
  - "packages/iracing-runtime/src/sim.ts"
  - "packages/iracing-runtime/src/usage-sim.ts"
  - "packages/iracing-runtime/src/withheld-callouts.test.ts"
  - "packages/sim-events-iracing/src/session-descriptor*"
  - "packages/website/src/content/docs/privacy.md"
  - "scripts/lib/usage-data-additions.mjs"
---

# Usage data (#1814)

Opt-in usage data: a pseudonymous daily install report and an anonymous report per sim session, sent once a day to `iracedeck.com/api/usage`. Decided in `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md` (§1 the privacy model, §3 the schemas, §4 the type rule, §5 the client). The wire contract is `@iracedeck/usage-report`, the client `@iracedeck/usage-data`, the endpoint `@iracedeck/usage-endpoint`; each `CLAUDE.md` has its modules and invariants. The Privacy page (`packages/website/src/content/docs/privacy.md`) is a published promise about all of it, so a change that moves what is collected changes that page in the same PR.

## The privacy invariant

No stored row of one kind can be joined to a row of the other (spec §1). It is held by the shapes, not by review:

- **The session report holds only what was raced**: no ID of any kind, no plugin version, no time finer than the ISO week, and **no press, dial or callout count**. Usage counts go to the install report only, keyed by the session length key; no usage is ever counted into a session. For a race it says roughly how the race went (`raceEvents`, #1883): stops and incidents as closed ranges, facts of the race.
- **The install report names no track, car or event type at any depth**, and no individual session. The one exception is the aggregate `traits`: the usual event type over 28 days.
- **What the session report says of a race, the install report never counts** (#1883): the callouts the player's own incident or pit stop causes, or arms again (the fuel laps left, after refuelling), are left out of it entirely, not even as `other`, since a day with one race would otherwise carry the same numbers twice. So are the laps and time to go, whose marks would give the race's length finer than the summary's bucket. The list is `usage-data`'s `WITHHELD_CALLOUTS`; for the same reason an error kind that names a sim event or step counts once a day.
- **The endpoint keeps nothing that links them**: the address only as a salted in-memory hash, session rows built from the session report alone, shuffled and written apart from the install rows, no request id, no timestamp column.

Tests walk both schemas and the DDL for this. A field that breaks it is a design change that needs a spec, never a schema edit.

## A setting is reportable only by its type

`reportableValues(schema, parsed)` decides for `GlobalSettingsSchema` and every action schema alike: a boolean, a member of a closed enum, or a number bounded on both sides at most 10 000 apart. A string, literal, record, array, union, passthrough key, a transform from anything but a boolean, or a boolean or number piped from anything but its own type (a number from a `z.preprocess` into `z.coerce.number()`, a stored slider, aside) is never reported, so free text never is, and a new setting is safe by default without anyone listing it.

- **Narrowing and widening go through `usageMeta`, never a hand list.** `.meta(usageMeta.never())` keeps out a field the rule would admit (an identifier-like bounded number); `.meta(usageMeta.closedOutput(VALUES))` admits a transform with a closed output (`focusIRacingWindow`), and then only a value in the list. Metadata can never admit a free string. Never add an allow-list or a deny-list of keys anywhere.
- **Apply `.meta(usageMeta…)` last in a chain**, after `.strict()`, `.extend()`, `.partial()`, `.pick()`, `.omit()`, `.passthrough()` and an enum's `.exclude()` / `.extract()`: zod does not carry metadata through those derivations, so a directive written before them is silently dropped (`usage-report`'s `CLAUDE.md`).
- `usage-catalog.test.ts` plants a sentinel in every string and wide number of every schema, with a positive control, and fails when one reaches a report. Never weaken it to pass a new field.

## Slug or closed enum, and versioning

A field whose values come from something open-ended (action key, mode, device model, sim, callout id, setting path, error kind, track or car id) is a slug or grammar-shaped: **a new value needs no new schema version**. A field whose values the spec enumerates (event type, session kind, the length buckets of the install report's tallies and session length key, traits, binding state, channel, units, native addon kinds) is a closed enum: **a new member is a new schema version**, added beside the old one as another member of the discriminated union on `schema`. A released version is never edited (the session report is at version 2 since #1883, the install report and the erase request at 1), the endpoint accepts every version it ever accepted, and it is deployed before the plugin that sends a new one is released.

A number that reaches a report is coarsened where it could narrow a row: the session note's `scheduled` is the scheduled length in minutes rounded to the nearest 5 (or `laps-only` / `unlimited`), its `driven` the minutes on track rounded up to a multiple of 5 (or `none` under a minute), its `scheduledLaps` the session's lap limit in whole laps (or `null`), the daily `minutes` round to the nearest 5, and its `raceEvents` are ranges (`none`, `1`, `2`, `3+` stops; `none`, `1-2`, `3+` incidents of each value). A step or range is part of the schema: changing one changes what is sent, so it is a new schema version and a spec and Privacy page decision, never a constant to tune. (#1933 changed `driven` and added `scheduledLaps` inside schema 1 only because no release had sent it yet.)

## One yes covers additions (#1980)

The user says yes to one purpose, deciding what to build and fix, and to four kinds of data: how iRaceDeck is used, what it runs on, what is driven and in general terms what happens in a session, and how well iRaceDeck works. The Privacy page's "What your yes covers" says so; decided in `docs/superpowers/specs/2026-12-22-issue-1980-usage-data-one-opt-in.md`.

- **A new field within the four kinds is told, never asked.** It gets an entry in `USAGE_DATA_ADDITIONS` (`usage-data`'s `additions.ts`: release, one plain sentence, the fields it names) and the same line in the Privacy page's "What has been added", in the same PR. The Usage data card then shows it to everyone whose yes is older (`_usageDataAskedVersion`). No banner, no pop-up. `scripts/usage-data-additions.test.mjs` fails on a field with no entry and on a page that differs from the list; `BASELINE_FIELDS` is 3.11.0's and never grows after it ships.
- **An existing field that says more than before** (a finer step, a new member of a closed enum) is an addition too, and gets an entry naming that field. No test can see this one. A new slug in an open field (a new action, mode or setting) is not.
- **`USAGE_DATA_SCOPE` goes up, which turns sharing off and asks again, for exactly four things:** anything on the page's "What is never sent" list, a new purpose, a kind of data outside the four, or an ID on session notes. Never raise it for a field within the four kinds, and never collect one of those four without raising it.

## When you add something

- **A new action** needs its usage descriptor: `ActionRegistration.usage` is required, so registration does not compile without one. Add it to `iracing-actions`' `src/actions/usage-catalog.ts`, keyed by `usageKeyOf(uuid)` (the UUID's last segment; a descriptor never declares a key), with `mode` / `dialMode` paths to closed enums in its schema (from the comms catalog where it names them), its `migrate` when the action migrates stored settings, and its settings schema exported. `usage-catalog.test.ts` holds every registration of the three plugins to a descriptor.
- **A new warning producer** exports its id as a constant and adds it to what usage data counts: a banner of iRacing's own to `iracingSim.warningIds` in `iracing-runtime`'s `src/sim.ts`, any other to `usageWarningIds` in `plugin-runtime`'s `src/phases/usage-data.ts`; an unlisted id counts as `warning:other`. `raisedWarnings()` (the banners standing when the service starts, most of them raised before it listens) and `onWarningRaised` see it with no other change, because every `_warnings` write goes through `pi-warnings.ts`' one `writeWarnings`.
- **An id built at run time is never listed** (`voice-pack-remove:<packId>`, anything carrying a name, a path or a number): it counts as `other`. The same holds for an error boundary: its `name` is code-owned and its `classify` answers from the dispatcher's own tables, never from a callback id (`packages/logger/CLAUDE.md`).
- **A new error boundary** passes its `name`; **a new callout** on an event that already has counted ones needs nothing, since its contract id comes from the registered catalog. On any other event `iracing-runtime`'s `withheld-callouts.test.ts` fails until it is in `WITHHELD_CALLOUTS`, when the player's own stop or incident causes or re-arms it or it says how long the race was, or its event is named in the test with the reason it may be counted.

## Never

Anything the user typed, an iRacing identifier of a person or an event (customer, session, subsession, league, series IDs, iRating, licence, team name), a setup, or a time finer than a day. A send failure is one `debug` line, never a banner, `info` or `warn`. While usage data is off a count (press, dial turn, callout, error) costs one boolean read and the recorder records nothing; only the deck's contexts are tracked, undescribed, so an opt-in starts from the deck as it is.
