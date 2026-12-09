# Every plugin settings write goes onto the newest settings

> **Issue:** [#1794](https://github.com/iracedeck/iracedeck/issues/1794) (Epic) · **Depends on:** [#1824](https://github.com/iracedeck/iracedeck/issues/1824) (merged) · **Related:** [#1761](https://github.com/iracedeck/iracedeck/issues/1761), [#1243](https://github.com/iracedeck/iracedeck/issues/1243), [#1840](https://github.com/iracedeck/iracedeck/issues/1840), [#1813](https://github.com/iracedeck/iracedeck/issues/1813), [#1816](https://github.com/iracedeck/iracedeck/pull/1816), [#1817](https://github.com/iracedeck/iracedeck/issues/1817), [#957](https://github.com/iracedeck/iracedeck/issues/957), [#1920](https://github.com/iracedeck/iracedeck/issues/1920) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

#1761 (`docs/superpowers/specs/2026-11-28-issue-1761-settings-writes-against-newest.md`) built the write path: the per-context `ContextSettings` record, `BaseAction.updateSettings(ev, update)`, and the arrival token `ev.isSuperseded`. It routed the stamp, the three `_deviceProfiles` writes and two migrations. #1824 (`docs/superpowers/specs/2026-11-30-issue-1824-ended-appearance-writes.md`) added the appearance probe `ev.hasAppearanceEnded`, so a write or a parked updater from an ended appearance is dropped. #1840 added `BaseAction.firstAppearanceUpdate`, fields a subclass persists in the stamp's own write; Camera Controls' dial Mode default is its one user. Every other plugin-side write still calls `ev.action.setSettings` with an object built from the event's payload. This spec moves them, settles the three decisions the issue left open, and adds a guard that makes the inventory complete by construction.

On master at `5796f06c7` the remaining writers are 28 calls in 20 non-test files of `packages/iracing-actions/src` (`dial-persist.ts`'s `setSettings` parameter type is a declaration, not a call):

- **Migrations** (rewrite or delete a stored value):
  - `persistMigratedSettings` in Chat, Force Feedback and Audio Controls;
  - `migrateLegacyActionToMode` called inline in Media Capture, Pit Quick Actions and Telemetry Control, with no `persistMigratedSettings`;
  - Tire Service's action-to-mode rename, written in one `updates` write with its seeds;
  - Setup Chassis' spring-id rename (`migrateLegacySpringIds`, missing from the issue's list), which rides Setup Chassis' two seed writes.
- **Seeds** (add a key only while it is absent):
  - the eleven `seedDialFromLegacySetting` writers (Camera Editor Adjustments, Cockpit Misc, Force Feedback, the seven Setup actions, View Adjustment), each adding `dial: { setting }` only when `dial` is absent;
  - the `keyStyle: "split"` seed: the seven Setup actions' own writes, and `persistFreshKeyStyleSeed` in `shared/adjust-styles.ts` for AI Spotter Controls and Audio Controls;
  - Fuel Service's `unit`;
  - Tire Service's `tires` / `toggleMode` defaults.
- **Dial gesture writes:** the one `setSettings` in `shared/dial-persist.ts`, through `persistDialPatch`, called by Setup Chassis `toggle-spring-side`, Fuel Service `switch-mode` and Black Box Selector `switch-rotation`.

Two facts found while inventorying widen the issue:

- **Every writer that runs after `super.onWillAppear` and writes a payload-built object drops the `addedWithVersion` stamp today.** The base writes the stamp, and the action's write then replaces the stored object with one that never held it. #1243 names this for four migrations, but it holds for every seed and dial migration too. A fresh Setup key, for instance, loses its stamp on its first appearance. Routing through the record fixes it without any ordering rule.
- **Several decisions read provenance that the plugin's own writes change.** Fuel Service picks `"l"` or `"auto"` from whether `mode` was stored. Tire Service treats a key that has data and no stamp as pre-existing. Race Admin's legacy rules read the stamp. The base adds the stamp to the record synchronously at the start of `onWillAppear`, and a quick PI change may add `mode`. So any decision made on the record would be made on the plugin's own writes. Race Admin as merged by #1817 already judges eligibility on the delivered payload and applies the result to the record. That is the pattern this spec makes the one rule.

## The epic

**Goal.** No plugin-side settings write can revert a newer settings change, or lose the `addedWithVersion` stamp, on any of the three hosts; and no new writer can bypass that, because a guard refuses every `setSettings` call outside the one funnel.

**What users get.** A PI edit made while a key or dial first appears is kept instead of being silently reverted: most visibly a fresh Setup, AI Spotter Controls or Audio Controls key keeps its Split style and the Mode just picked. A dial switch (Fuel Service's Switch Mode, Black Box Selector's Switch Select / Adjust, Setup Chassis' spring side) sticks, and a PI change made right after it is kept. Nothing is expected to look different otherwise.

**What we get.** One write path for every plugin-side write (`updateSettings`, `seedSettings`, `migrationUpdate`, a `SettingsWriter` for dial surfaces), add-only seeds enforced in deck-core, #1243's migration half folded in, and a guard instead of an inventory.

**Kind of epic.** Three Work Items, no flag. The first lands the interface and its guard, with every remaining writer named on a pending list the guard may only shrink, so `master` stays green and releasable. The other two move the writers in parallel: the lifecycle writers (migrations and seeds) and the dial gesture writers. Each of those is a complete slice with its own hand test and fragment. No merge changes a stored shape (§6).

## Work Items

### WI 1: the write funnel in deck-core, its guard, and the stamp as a seed (groundwork)

The interface every later writer builds on. Nothing a user sees: verified by its `qa` (run and per-step evidence), no card for Niklas, no changelog fragment.

- `packages/deck-core`:
  - `seedSettings(ev, seed)` on `BaseAction` and the hold in `ContextSettings` (§1), with #1824's appearance rules applied to holds (§3), and the add-only check on every seed result (§1);
  - `migrationUpdate(delivered, migrate)` in `src/migration-update.ts`, on the barrel, its doc stating the invariant a `migrate` must keep (§1);
  - the pure stamp-seed builder `stampSeed(delivered, version, extra)` in `src/stamp-seed.ts`, re-exported from `@iracedeck/deck-core/testing`, which `stampAddedWithVersion` uses through `seedSettings` with `firstAppearanceUpdate`'s fields held with it (§1);
  - the `SettingsWriter` type beside `ContextSettingsUpdater`, on the barrel (§3);
  - `ContextSettings` off the main barrel, kept on `@iracedeck/deck-core/testing` (§5).
- `packages/iracing-actions/src/shared/context-settings-action.test-support.ts`: the fake base gains `seedSettings` on the real `ContextSettings`, and its stamp calls `stampSeed` instead of copying the rule. That fake is part of the interface: WI 2's and WI 3's tests are written on it.
- The guard (§5): `scripts/settings-write-funnel.test.mjs` with its `PENDING_1794` list, and the shared scanner moved to `scripts/lib/member-use-scan.mjs`, imported by all three guards.
- Docs: `packages/deck-core/CLAUDE.md`, `.claude/rules/action-tests.md` (the fake base's `seedSettings`), the Architecture page's SEAM 2 obligations, and `scripts/CLAUDE.md` (the moved scanner, the new guard, and the false "reused by #1813" in its *deck-image-funnel* entry).

### WI 2: the lifecycle writers onto the funnel (complete slice)

Every migration and seed in *Context* moves onto WI 1's interface.

- `packages/iracing-actions`:
  - every migration through `migrationUpdate`, Camera Controls and Race Admin included; the three migrations with another result shape (`migrateLegacySpringIds`, `migrateLegacyUnit`, `migrateTireSettings`) are adapted to `{ migrated, changed }` at the call site;
  - every seed through `seedSettings`: the eleven `dial.setting` seeds, Fuel Service's `unit` and Tire Service's `tires`;
  - the two seeds judged by the stamp ride the stamp's own write through `firstAppearanceUpdate`: `freshKeyStyleSeed` (§2) in the seven Setup actions, AI Spotter Controls and Audio Controls, and Tire Service's `toggleMode` default;
  - a write that today carries a migration and seeds at once (Setup Chassis' two, Tire Service's `updates`) is split into one `migrationUpdate` and its seeds;
  - AI Spotter Controls and Audio Controls write after `super`;
  - every action reads the record after its writes, the settings it hands its dial surface included.
- `PENDING_1794`: removes every entry but `shared/dial-persist.ts`; if WI 3 has merged first, deletes the list.
- Docs: `.claude/rules/stream-deck-actions.md`, `packages/iracing-actions/CLAUDE.md` (`adjust-styles.ts`).
- **Fragment:** one `Bug Fixes` fragment for its half of the fix: a PI change made while a key first appears is kept, and the key keeps its default style. 3.10.0 shipped #1761, so this is a new fragment, not an edit of #1761's.
- **Hand test:** Niklas's regression card for keys (Testing).

### WI 3: the dial gesture writers onto the funnel (complete slice)

The three dial gesture writers move onto a `SettingsWriter`.

- `packages/iracing-actions`:
  - the three surfaces' input members (`up`, `touchTap`) take a `SettingsWriter` instead of `rawSettings`;
  - `dialPatchUpdate(patch)` replaces `persistDialPatch` in `shared/dial-persist.ts`;
  - the #957 empty-settings refusal is removed, and the "host never echoes" comments are corrected (§3);
  - the dial branch of `onDidReceiveSettings` in Fuel Service, Setup Chassis and Black Box Selector hands the surface the record (`getContextSettings`, falling back to the payload) rather than the payload, so the surface's context matches the record after a parked gesture re-runs (#1929's second read; the same §1 rule WI 2 applies to the rest of those handlers);
  - because the gesture now writes the record, the dial's deprecation badge (#1813, `BaseAction.showsDeprecation`, which reads the record) follows a gesture's write at the next redraw.
- `PENDING_1794`: removes the `shared/dial-persist.ts` entry; if WI 2 has merged first, deletes the list.
- Docs: `.claude/rules/encoders-and-touchscreen.md` rule 10 (§3), `packages/iracing-actions/CLAUDE.md` (`dial-persist.ts`).
- **Fragment:** one `Bug Fixes` fragment for its half: a dial switch sticks, and a PI change made right after it is kept.
- **Hand test:** Niklas's regression card for dials (Testing).

### Shared files between WI 2 and WI 3

Three actions have both a lifecycle writer or record read (WI 2) and a gesture writer (WI 3): `fuel-service`, `setup-chassis` and `black-box-selector`. WI 2 changes their lifecycle handlers and what they hand the surface; WI 3 changes the surface files, the one line in each action that builds the `SettingsWriter` for an input, and the dial branch of `onDidReceiveSettings`, which hands the surface the record. The epic lead settles any overlap before either commits further, and whichever merges second rebases onto the other; neither waits.

### Interfaces between them

WI 1 publishes, and WI 2 and WI 3 consume, only these. They are designed for any writer, not for the families WI 2 and WI 3 happen to move:

| Name | Where | Contract |
| --- | --- | --- |
| `seedSettings(ev, seed: ContextSettingsUpdater, options?: { fills?: readonly string[] }): Promise<boolean>` | `BaseAction` (protected) | As `updateSettings`, parking included; then the updater is held for the rest of the appearance and offered after every non-superseded `receive`, after the parked re-runs. Never held from an ended appearance. Every result is checked add-only: one that is not a deep superset of the current settings with every existing value unchanged is refused, not written, and warned. The one exemption: at a dotted key path the seed declares in `fills`, a current value of exactly `null` or `""` may be replaced. The seed must be pure. |
| `FirstAppearanceFields` | `@iracedeck/deck-core` | `{ update: ContextSettingsUpdater; fills?: readonly string[] }`, what `BaseAction.firstAppearanceUpdate(ev)` returns (or `undefined`): the fields a subclass adds in the stamp's write, and the paths among them it may fill. |
| `migrationUpdate(delivered, migrate): ContextSettingsUpdater \| null` | `@iracedeck/deck-core` | `migrate: (raw: unknown) => { migrated: Record<string, unknown>; changed: boolean }`, the shape `migrateRespondPmToReply`, `migrateUseViewedCarToDriverTarget` and the other `migrate-*.ts` modules already return. `null` when `migrate(delivered)` changes nothing; otherwise an updater that applies `migrate` to the record, `undefined` when it no longer changes it. The `migrate` must keep §1's invariant: a plugin write never changes its answer. |
| `stampSeed(delivered, version, extra?: FirstAppearanceFields): { update: ContextSettingsUpdater; fills: readonly string[] }` | `@iracedeck/deck-core/testing` (and used by `BaseAction`) | Pure, and always returns a seed. A stamp is any `addedWithVersion` other than absent, `null` or `""`. When the delivered settings hold one, the seed **keeps** it: it restores that delivered value while the record lacks a stamp, with no `extra` fields. Otherwise the seed **adds** `addedWithVersion: version` while the record lacks one, with `extra`'s fields applied in the same write. In both cases `fills` = `["addedWithVersion", ...(extra?.fills ?? [])]` (no `extra` fills when keeping). `BaseAction` and the fake pass both to `seedSettings`. |
| `SettingsWriter` | `@iracedeck/deck-core` | `(update: ContextSettingsUpdater) => Promise<boolean>`, built by an action as `(update) => this.updateSettings(ev, update)`. |
| The fake base's `seedSettings` | `shared/context-settings-action.test-support.ts` | The base's contract, on the real `ContextSettings`, its stamp built by `stampSeed`. |
| `PENDING_1794` | `scripts/settings-write-funnel.test.mjs` | Path to call count, for every `setSettings` call outside the funnel on WI 1's base; a file not listed, a listed file over its count, and an entry that no longer matches each fail. WI 2 and WI 3 each remove their entries; whichever merges last deletes the list. |

### Order

WI 1 first. WI 2 and WI 3 each start once WI 1 has merged, and run in parallel: neither consumes the other. There is no flag, so no clean-up Work Item. WI 2 and WI 3 each make their half of the fix visible and write its fragment.

## Decision

### 1. One rule for every family: eligibility from the delivered payload, applied onto the newest record

Every plugin-side write is classified before it is moved:

- **A seed** decides from the payload whether it applies, and only adds keys the record lacks.
- **A migration** rewrites or deletes a stored value. It is gated on the delivered payload, as below.
- **A dial writer** writes because of a gesture (§3).
- **Anything else stops dispatch until this spec is amended.** The guard in §5 makes the list complete: no writer can remain outside the funnel unnoticed.

**The rule.** Whether a write applies is decided once, on `ev.payload.settings`, the settings the host delivered with the event being handled. The write the decision produces is applied as an updater onto the newest record through `ContextSettings`. It parks when the event is superseded, and re-runs onto newer settings.

- **Migrations.**
  - `migrationUpdate(delivered, migrate)` lives in `packages/deck-core/src/migration-update.ts`, exported from the barrel.
  - It returns `null` when `migrate(delivered).changed` is false. Otherwise it returns the updater that applies `migrate` to the record: `migrated` when changed, `undefined` when the record no longer needs it.
  - Every caller passes its own event's `ev.payload.settings` and writes `if (update) await this.updateSettings(ev, update)` from the handlers it migrates in today. Camera Controls and Race Admin adopt it too.
  - A fresh key's empty payload is never eligible. #1817's version rule (`predatesDriverTarget`) lives inside `migrateUseViewedCarToDriverTarget`, so it inherits the gate.
  - Race Admin's unstamped-legacy backfill is not a migration but a stamp field (below, #1928's second read): when `isUnstampedLegacyKey(delivered)` is true, `firstAppearanceUpdate` returns an update that fills `driverTarget: "viewed-car"` while both `driverTarget` and `useViewedCar` are undecided. It only adds, so it is a seed in effect, and it is judged by the stamp, so it rides the stamp's write. Written apart, it was dropped when the appearance ended during the stamp's send, and the now-stamped key read Type in Chat for good. `master` has the same window (#1817's write with #1824's drop). The explicit `useViewedCar` → `driverTarget` rename stays a `migrationUpdate` migration.
  - **The invariant: a plugin write never changes a migration's answer.** A `migrate` may read a plugin-written key, as Race Admin's reads `addedWithVersion` through `predatesDriverTarget` (a stamp the plugin writes is the current version, never older than `driverTarget`, so it cannot make a key predate it). What it may not do is answer differently because of one: for every migration, `migrate(delivered).changed` equals `migrate(delivered + the plugin's writes).changed`, where the plugin's writes are the stamp at the current version and that action's seeded keys, each added only where `delivered` lacks it. `migrationUpdate`'s doc states this, and a test holds it per migrating action (Testing).
- **Seeds.**
  - A seed decides its eligibility from the delivered `willAppear` payload. The updater it builds adds only keys the record lacks, never overwrites a stored value, and returns `undefined` once its keys are present.
  - It goes through a new `protected seedSettings(ev, seed)` on `BaseAction`. That runs like `updateSettings` now, parking included. `ContextSettings` then **holds** the updater for the rest of the appearance and offers it again after every `receive` whose event is not superseded, after the parked re-runs (#1824 §3). The hold is registered in the same synchronous step as #1824's `fromEndedAppearance` check, before any await, and keeps its event's `hasAppearanceEnded` probe (#1824 §4). An `appear` or `disappear` drops it.
  - **Add-only is enforced, not trusted.** On every run, first or held, `ContextSettings` checks the seed's result against the current record: it must be a deep superset, every existing key present with its value unchanged (objects compared key by key, so a `dial: { setting }` seed onto a stored `dial` adds only what is missing). A result that fails is refused, nothing is written, and a warning names the context and the first key that changed. A buggy seed therefore cannot overwrite a user's value, even re-run on settings its author did not foresee.
  - **Declared fills (#1927's second read).** Some keys store `null` or `""` to mean "unset", and a seed that fills them replaces a value rather than adding one: Camera Controls' `isDialModeUnset` reads a stored `dial.mode` of `""` or `null` as unset, and the stamp rule reads an `addedWithVersion` of `""` or `null` as unstamped. Strictly add-only, the check would refuse both. #1840's dial default would then fall to a second write, the two-write hazard #1840 removed, and such a key would never be stamped again. So `seedSettings` takes `options.fills`, dotted key paths at which a current `null` or `""` may be replaced. A fill path holding any other value, and every path not declared, stay strictly add-only. A path may be declared only where every reader of that key already treats `null` and `""` as unset; `seedSettings`' doc states this. Three paths are declared today: `addedWithVersion` (by `stampSeed`), Camera Controls' `dial.mode` (through `firstAppearanceUpdate`), and Tire Service's `toggleMode` (both its stamp field and its `seedSettings` default; CodeRabbit on #1928). `resolveToggleMode` reads a falsy `toggleMode` as unset, and the schema's enum refuses `""` and `null`, which made the migration fall back to empty settings. A Toggle Tires press then sent the change-all macro, and `master`'s appear handler repaired a blank value. So the Tire Service defaults fill `""` and `null` as `master` did. Treating `null` and `""` as unset everywhere was rejected: a seed written as `!s.x` could then overwrite a text field the user cleared.
  - Holding heals #1761's residual window 2 for seeds: a PI that writes its whole form from a view older than the seed.
- **`BaseAction`'s `addedWithVersion` stamp is a seed,** built by one pure function. `stampSeed(delivered, version, extra)` in `packages/deck-core/src/stamp-seed.ts` always returns a seed, with its fill paths (`addedWithVersion` and those `extra` declares). A stamp is any `addedWithVersion` other than absent, `null` or `""`. A stored `0` or `false` counts as a stamp: no seed would ever be allowed to replace it, so treating it as unstamped would only be refused on every `receive`.
  - **When the delivered payload has no stamp,** the seed adds one at the current version while the record lacks it, with `extra` (from `firstAppearanceUpdate`) applied in the same write.
  - **When the delivered payload has a stamp,** the seed keeps it. While the record lacks a stamp, the seed restores the delivered value, never the current version, and with no `extra`.

  `stampAddedWithVersion` passes the seed to `seedSettings`, and the action-test fake calls the same function from `@iracedeck/deck-core/testing`, so there is one stamp rule and no copy to keep equal. The stamp is held either way, so a PI whole-form write that lacks it cannot drop it for the rest of the appearance.
  - Before, a fresh key's stamp healed only at the next appearance.
  - Before, a key that arrived stamped had no hold at all. A stale PI view could drop its stamp, and the next appearance re-stamped it at the current version. That made an old key read as new to every rule that reads the stamp's version: Camera Controls' dial default (`defaultDialMode`) and Race Admin's `predatesDriverTarget`.

  #1927's `qa` found the second case. It is pre-existing, but it contradicts the epic's goal, so it is fixed here.
- **`firstAppearanceUpdate`'s fields are part of the stamp's seed** (#1840). They are written only in a write that adds the stamp, as today, so they are held with it and re-run whenever a re-offered stamp is written. A subclass's updater must therefore be add-only like any seed, and the check above enforces it. `firstAppearanceUpdate` returns `FirstAppearanceFields`, `{ update, fills? }`, so a subclass whose key stores `""` or `null` for unset declares that path. Camera Controls' stamp field writes `dial.mode` only while it is unset, which includes a stored `""` or `null`. So Camera Controls returns `{ update, fills: ["dial.mode"] }`, and with that it is add-only under the check.
- **A seed judged by whether the key is new rides the stamp's write (#1928's second read).** A seed written apart from the stamp, after `super.onWillAppear`, is dropped when a `willDisappear` arrives while the stamp's send is awaited (#1824: its appearance has ended). The host then keeps the stamp without the seed, and the next appearance no longer reads the key as new, so the seed never comes. A fresh Setup key would stay Legacy for good. `master`'s unconditional `setSettings` never lost it, so this window would be new. deck-core's `firstAppearanceUpdate` doc names the remedy: write the answer in the stamp's own write. So `freshKeyStyleSeed` (the seven Setup actions, AI Spotter Controls, Audio Controls), Tire Service's `toggleMode` default and Race Admin's unstamped-legacy `driverTarget` backfill are returned from `firstAppearanceUpdate`, like Camera Controls' dial Mode, and have no separate `seedSettings` call. A seed not judged by whether the key is new (`tires`, `unit`, `dial.setting`) stays a plain `seedSettings` seed: its condition reads the payload again at the next appearance, so a dropped write comes back.
- **The stamp's fields never expire while the stamp is held (CodeRabbit on #1934).** A held stamp is re-written whenever a stale PI view drops it, so if its fields can decline, the stamp is written alone. Camera Controls' dial default declined once a Mode had been delivered. Then an old, unstamped dial that got the stamp and `car-number` together, and then lost both to a stale PI write, was re-stamped without its Mode. Its next appearance read the current-version stamp as a new dial and moved it to Cycle Camera, breaking #1840's rule that the stamp and the Mode travel together. So Camera Controls' stamp field writes the dial's remembered Mode whenever the record it runs on stores no Mode. That is the newest Mode the dial stored, else the appearance's default, which is the Mode the action already reads for such settings. This relaxes #1806 decision 5, "the Mode is written only at the appearance": the Mode now rides every re-written stamp. The race that rule guarded, an older Mode landing after a newer one, cannot happen here. The field writes only while the newest record stores no Mode, and a write on superseded settings is parked and re-run on the newer settings (#1761). `persistDialDefault`'s separate write, for a dial that arrived stamped, keeps its expiry. A key that arrived stamped gets its delivered stamp back and no fields, and that stamp still gives the right default.
- **Every write happens after `super.onWillAppear`,** because the record is created there. AI Spotter Controls and Audio Controls move their pre-`super` seed and migration after it, and the "before super, so the stamp carries it" comments go.
- **After its writes, an action reads the record, not the payload.** It parses `this.getContextSettings(ev.action.id) ?? ev.payload.settings` in `onWillAppear` after its writes, and in `onDidReceiveSettings` after `super`. It never assigns `ev.payload.settings`, and the settings it hands its dial surface come from the record too.

**The hold invariant.** Holding a seed is safe only if a held seed can never re-add a key the user removed. The invariant is: **only a migration deletes a key, and no migration deletes a key a seed writes.** The PI cannot delete a seeded key; a whole-form write lacking one comes from an older view, never from a choice. The seeded keys and the controls that write them:

| Seeded key | Action | PI control |
| --- | --- | --- |
| `addedWithVersion` | every action (`BaseAction`) | none; plugin-written only |
| `dial.mode` | Camera Controls dial (`firstAppearanceUpdate`, #1840) | the dial PI's Mode `sdpi-select` |
| `dial.setting` | Camera Editor Adjustments, Cockpit Misc, Force Feedback, the seven Setup actions, View Adjustment (`seedDialFromLegacySetting`) | the dial PI's Mode `sdpi-select` |
| `keyStyle` | seven Setup actions, AI Spotter Controls, Audio Controls (`firstAppearanceUpdate`) | `sdpi-select` (`pi-components/partials/adjust-style.ejs`) |
| `unit` | Fuel Service | `sdpi-select` |
| `tires` | Tire Service | `sdpi-checkbox-list`; unticking every box stores `[]`, which is present, so it is never re-seeded |
| `toggleMode` | Tire Service (`firstAppearanceUpdate`) | `sdpi-radio` |
| `driverTarget` | Race Admin, an unstamped legacy key only (`firstAppearanceUpdate`) | the driver-target `sdpi-select`; the `useViewedCar` rename migration writes it but deletes only `useViewedCar` |

A new seed must add its row here and its key to that action's no-deletion test (Testing).

### 2. The `keyStyle` seed condition: an empty payload decides, the record's `keyStyle` gates

The issue's lead asked for a choice between "seed when `keyStyle` is absent" and "seed only when settings are empty". Under the §1 rule they are two halves of one seed, each with its own job:

- **Eligibility is "the delivered `willAppear` payload was empty"**, the 2026-07-07 rule.
- **The write is "`keyStyle` is absent in the newest record"**, so a style the user picked in a PI change that arrived first is kept.

`freshKeyStyleSeed(delivered)` in `shared/adjust-styles.ts` returns the updater, or `null` for a key that is not fresh. It replaces `seedFreshKeyStyle` and `persistFreshKeyStyleSeed`, and every caller returns it from `firstAppearanceUpdate`, so it rides the stamp's write (§1).

**Rejected:**

- *"`keyStyle` absent" alone.* It would switch every pre-existing key that never stored a style to `split` on upgrade, because the PI saves a control only once it is touched. That is a visible change to keys the 2026-07-07 design kept Legacy.
- *"Settings empty" alone.* The record a parked or held seed re-runs on is never empty; it holds the stamp and the PI's form. That is how #1761's parked stamp lost the seed.

**Upgrade:** a key that predates the seed delivers a non-empty payload, so it is never eligible. A stored `keyStyle` is never touched.

### 3. Dial gesture writes: a writer bound to the event, and `persistDialPatch` goes

`persistDialPatch(action, rawSettings, patch)` becomes a pure `dialPatchUpdate(patch)` in `shared/dial-persist.ts`. It merges the patch over the `dial` half of the newest **raw** record, never the parsed settings, so unset keys still follow future schema defaults. It returns `undefined` when the record already holds the patch.

**A gesture never overrides a newer choice of the same key (#1929's second read).** A gesture's patch is fixed when it is made, from the surface's state: each patched key's value the gesture read (its `from`) and the value it sets (its `to`). Its write parks behind a PI change that arrives before the write is made, and re-runs onto the PI's object. If that change set the same key to a third value, the patch would overwrite the user's newer choice with the gesture's: Setup Chassis' dial Mode moved from `lr-spring` to `rear-arb` in the PI would come back as `rr-spring`. `master` loses the PI's change here as well. So `dialPatchUpdate` also takes each key's `from`, and the update yields (returns `undefined`, writing nothing) when any patched key in the record's `dial` holds another value the dial accepts for that key: a choice the user could have made, neither its `from` nor its `to`. A value the dial does not accept (absent, `null`, `""`, or one this build does not know) reads as the key's default, as the dial's own parse reads it, so it takes the patch, as `master` does today. A gesture never sticks behind a value the dial cannot show. The surface then follows the PI's choice, because `onDidReceiveSettings` hands it the record (WI 3). A key with two values (Fuel Service's Mode) can never hold a third value, so this never fires for it. Black Box Selector's `dial.rotation` has three (`boxes`, `select-control`, `adjust-control`), so a PI pick of `boxes` in that window wins over a Switch Select / Adjust. An unset key still takes the patch.

The surfaces' input members (`up`, `touchTap`) stop taking `rawSettings` and take a `SettingsWriter` instead. That is `(update: ContextSettingsUpdater) => Promise<boolean>`, declared in deck-core beside `ContextSettingsUpdater` and exported from the barrel. The owning action builds it from its event as `(update) => this.updateSettings(ev, update)`, so the write carries that event's arrival token. The surface never reads a payload at input, which tightens rule 10's "stored settings only from the lifecycle events". Because the write goes through the record, everything that reads the record after a gesture sees it, the dial's deprecation badge (#1813) included.

**The #957 empty-settings refusal is deleted.** It guarded against a host that hands an input event `{}` from its own cache while the store holds a full object. Merging a patch over that `{}` replaced the stored object. Input payloads are no longer read at all, and the record is filled only by `willAppear` and `didReceiveSettings` and by the plugin's own writes. So the hazard has no path left, and a refusal there would only refuse the record.

Rule 10's model is otherwise unchanged. The context stays authoritative, and the gesture updates it before awaiting the write, so a second press made mid-write flips back. The surfaces' "the host never echoes" comments are corrected to #1761's wording: whether a host echoes differs between hosts, and nothing depends on it.

**Timer-started dial writes (residual window 3).** None exist today. All three writers run inside `dialUp` or `touchTap`, a Mirabox knob press completes inside its `dialDown`, and the hold-preview timer writes nothing. A writer called later, from a timer, carries the token of the event that started it, and that token stays truthful. Without an appearance identity that left two defects, both now closed by #1824, which merged before this epic:

- **A late write.** A write from an appearance that has ended (the context disappeared, and perhaps re-appeared, before it was made) is dropped, never parked into the next appearance (#1824 §2). A late write whose appearance is still current, made after the settings event that overtook its event has already run its `receive`, applies at once onto the newest record instead of parking until a settings event that may never come (#1824 §2, the record-probe rule).
- **A late hold.** A seed from an ended appearance is never held: `seedSettings` registers the hold in the same synchronous step as #1824's `fromEndedAppearance` check, the hold keeps its event's `hasAppearanceEnded` probe and is deleted when that reads true, and holds are offered only by a `receive` whose event is not superseded (#1824 §4: the predicate, the probe and the stop). The hold is WI 1's, so WI 1 applies these rules to it.

So:

- **A dial write may start from a timer** through the writer of the event that started it; that event's token answers for it however late the timer fires.
- A write with no originating event stays forbidden.

**Rejected:**

- *Keeping the payload and adding a guard* (skip when `isSuperseded`). A skipped write is lost, and the next `didReceiveSettings` refreshes the context to the old value, so the gesture undoes itself.
- *`updateSettings` on `DialSurfaceHost`.* The host is keyed by context id, and an id carries no arrival token.
- *Passing `ev` into the surfaces.* It widens every surface signature with the deck event and lets a surface read payloads again.

**Rule 10 wording.** #1816's CodeRabbit review asked rule 10 in `.claude/rules/encoders-and-touchscreen.md` to say that `persistDialPatch` is the path pending #1794, and that new persisting dial writers go through the owning action's `BaseAction.updateSettings`. WI 3 replaces that with the end state:

- the write goes through the `SettingsWriter` the owning action binds to its event, as `dialPatchUpdate(patch)`, onto the `dial` half of the newest raw record;
- an input payload is never read;
- a timer's write goes through the writer of the event that started it; a write with no originating event is not allowed.

### 4. #1243: its migration half folds in here; its dial-press half stays

#1243's migration goal was "one shared helper that encodes the correct order". The record makes order irrelevant, and the helper is `migrationUpdate`. #1243 keeps the Audio Controls dial-press table and is retitled to say so; the PO edits it when WI 2 starts.

#1243 also asked that persisting from `onDidReceiveSettings` be an explicit per-action choice. It stays one: an action calls `migrationUpdate` only from the handlers it chooses, gated on that handler's own event. Audio Controls' #1015 migration is the case that shows this works:

- It is called from `willAppear` only, so it is gated on the appear's delivered payload. The PI's transient pair, which arrives on a `didReceiveSettings`, is never a gate.
- A parked re-run applies `migrate` to the PI's newer object, which changes nothing once the PI has moved the pair, since a Mode switch changes `category` first.

**Rejected:**

- *A migration hook on `BaseAction` that runs before the stamp.* Order is moot, and a hook would make every action declare a migration slot.
- *Leaving #1243 separate.* Both issues would edit the same five methods, one after the other.

### 5. The guard, and one record per context

`ev.action.setSettings` may be called only by `ContextSettings` (`packages/deck-core/src/context-settings.ts`), the deck adapters (`packages/deck-adapter-*/src/**`) and tests. `packages/pi-components` is scanned like everything else and passes with no exemption. Its PI sources write through sdpi or the host, never through a context's `setSettings`.

A new `scripts/settings-write-funnel.test.mjs` enforces this, on a shared scanner moved out of `scripts/lib/deck-image-funnel.mjs` (#1670) into a neutral `scripts/lib/member-use-scan.mjs`. That module owns everything the guards share: `TEST_KINDS`, `SCRIPT_EXTENSIONS`, `isTestFile`, `scannedSources`, `eslintTestShapes` with its drift test against `eslint.config.js`, and the member-use `scanSource(fileName, text, names)`. It exports no default, and all three guards import it: `deck-image-funnel`, `persisted-file-funnel` (#1741, which today imports `isTestFile` and `SCRIPT_EXTENSIONS` from `deck-image-funnel.mjs` and keeps its own import scanner), and the new one. Each keeps its own names and allow-list. #1813 did not reuse this scanner: `packages/iracing-actions/src/actions/dial-surface-base-coverage.test.ts` has a text masker of its own that happens to share the name, and `scripts/CLAUDE.md` saying otherwise is corrected.

**Landing the guard before the writers move.** WI 1 lands the guard with `PENDING_1794`: every `setSettings` call outside the funnel on WI 1's base, as a path and a count. The guard fails on a call in a file not listed, on a listed file over its count, and on an entry whose count no longer matches, so a moved writer leaves the list in the same change. WI 2 and WI 3 each remove their entries, and whichever merges last deletes the list; any call left then fails.

The guard bans the method, not the spelling the issue named. Most writers never spread `ev.payload.settings` literally (`seeded`, `migrated`, `updates`), so a pattern match on that spread would miss most of them.

**`ContextSettings` leaves deck-core's main barrel** (`index.ts`) and stays on `@iracedeck/deck-core/testing`, as #1761 already put it. Nothing outside deck-core imports it from the barrel on `5796f06c7`: the action tests and the shared fake take it from the testing entry. One record per context is the invariant, and a second record built in an action would let that action write around the funnel. The `ContextSettingsUpdater` and `SettingsWriter` types stay on the barrel, since actions and surfaces name them. Among the guard's positive controls is a planted source that constructs its own `ContextSettings` from the testing entry. It is reported through `scripts/testing-entries-test-only.test.mjs`, and a planted "second record" class with its own `setSettings` call is reported by the funnel.

**Rejected: an ESLint `no-restricted-syntax` rule.**

- A selector sees only `.setSettings` member access, not element access or destructuring.
- Options replace rather than merge across blocks: `NO_LEGACY_SETTINGS_BEHAVIOR` already has to be spread into every block.
- A path allow-list needs blocks of its own.
- An `eslint-disable` comment silences it with nothing red.

### 6. No stored shape changes

Action settings are a persisted contract, and this changes none of them. No schema field, key, value or default changes. Each eligibility decision is made on the same input it reads today, the delivered payload, so every migration and seed fires for exactly the keys it fires for now. The one difference is the object the result is merged onto: the newest record instead of the event's snapshot. That record keeps `addedWithVersion` and the user's concurrent change, where today they were lost. No migration of stored data is owed. This holds at each Work Item's merge, not only at the epic's end: WI 1 changes how the stamp is re-applied, never what is stored, and WI 2 and WI 3 each leave the other's writers as they are.

## Alternatives rejected

Beyond those under each decision:

- **A "write only my keys" patch helper instead of updaters.** A migration must delete keys (the action-to-mode rename drops `action`).
- **Deciding eligibility on the record.** The record holds the plugin's own stamp and seeds, so a fresh key reads as stamped and a pre-stamp key as new. That is the #1817 class.
- **Forbidding a `migrate` to read any plugin-written key.** Race Admin's version rule reads the stamp legitimately; the invariant that matters is that the answer does not move, and that is testable.
- **Trusting seeds to be add-only.** One mistaken seed re-run by the hold would overwrite a user's value on every settings event; the check costs a deep comparison per run.
- **Re-running seeds in each action's `onDidReceiveSettings`.** That adds one copy per action, the duplication #1243 was filed about.
- **Holding migrations as well as seeds.** Migrations already run in the handlers that need them. Holding the `willAppear`-only ones would gate them on a payload they were never meant to read.
- **One Work Item, or one for all writers.** The interface is deck-core's and reviewed on its own terms; landing it first lets its review settle the contract before any call site is written against it. The lifecycle writers and the gesture writers are two surfaces with two hand tests, so they are two slices that can run side by side.
- **The guard after the writers move.** The movers would then work with nothing to say when they had found them all; with `PENDING_1794` the guard names every one from WI 1 on.
- **A flag.** No Work Item leaves a half-finished feature on `master`: WI 1 changes nothing a user sees, and WI 2 and WI 3 each fix their half completely.

## Out of scope

- #1761's residual window 1 (a PI change the host has sent but the adapter has not yet enqueued) and window 3 (a write with no originating event, which stays forbidden).
- Collapsing the eleven `seedDialFromLegacySetting` copies; each reads its own legacy key.
- #1243's Audio Controls dial-press table.
- Property Inspector writes, and any schema, default or stored-value change.
- `persisted-file-funnel.mjs`'s import scanner, and `dial-surface-base-coverage.test.ts`'s text masker: neither becomes the member-use scanner.

## Testing

Every race test uses the real `ContextSettings` through `shared/context-settings-action.test-support.ts` (`action-tests.md`), whose fake base gains `seedSettings`. Each runs twice over a fake host whose `setSettings` resolves either at once or only after the test releases it. The deferred case models the Mirabox and Ulanzi websocket, where a PI change arrives while the plugin's write is still in flight.

### WI 1 (verified by its `qa`)

- **deck-core:**
  - `migrationUpdate` returns `null` when the delivered payload is not eligible, even if the record is.
  - `seedSettings` writes once and returns `undefined` once its keys are present.
  - A seed whose result changes or drops an existing value (top-level or nested) is refused and warned, nothing is written, and a nested add (`dial.setting` onto a stored `dial`) passes.
  - Declared fills: a declared path holding `""` and one holding `null` are each filled; an undeclared path holding `""` is refused; a declared path holding a real value is refused.
  - An unstamped Camera Controls dial storing `dial.mode: ""` gets the stamp and the Mode in one write (#1840's one-write guarantee), and a key storing `addedWithVersion: ""` is stamped.
  - A held seed re-runs on every non-superseded `receive`; a hold from an ended appearance is never registered, and one whose appearance ends is dropped; a hold is dropped by `appear` and `disappear`.
  - A superseded seed parks and is then held.
  - With an echoing host, holds and parked writes converge with no loop.
  - `stampSeed` keeps a stamped payload's own stamp: a key that arrived stamped, after a PI whole-form write without the stamp, holds its delivered stamp again, not the current version, and gets no `extra`. A stored `0` or `false` counts as a stamp. For an unstamped payload it adds the stamp only while the record lacks it, and applies `extra` in the same write; the stamp survives a PI whole-form write that lacks it, and Camera Controls' dial default rides with a re-written stamp only while `dial.mode` is unset. Regression: an old, unstamped Camera Controls dial gets the stamp and `car-number`, the echo delivers the Mode, and a stale PI whole-form write drops both. The re-offered stamp is written with the remembered Mode, so the next appearance reads `car-number`. A Mode the user stored meanwhile is the one written back.
  - `ContextSettings` is not on the main barrel; the barrel exports `ContextSettingsUpdater`, `SettingsWriter`, `FirstAppearanceFields` and `migrationUpdate`, and the testing entry `stampSeed`.
- **Guard:**
  - `settings-write-funnel.test.mjs` passes on the tree with `PENDING_1794`, `pi-components` included.
  - Its planted bypasses (call, element access, destructuring, a second-record class) are each reported once.
  - The same shapes in an allowed path or a test file, or as a declaration, are not reported.
  - A planted call in an unlisted file, a listed file one over its count, and a stale entry each fail.
  - Positive control: with `PENDING_1794` emptied it is red against the tree, naming each writer.
  - `deck-image-funnel.test.mjs`, `persisted-file-funnel.test.mjs` and the moved `eslintTestShapes` drift test pass on `member-use-scan.mjs`.
- **`qa`'s run:** the whole suite, and the base's stamp on a real `ContextEventOrder` with a deferred fake host: a fresh key, a PI whole-form write without the stamp, the stamp back.

### WI 2 (Niklas's card for keys)

- **Migrations** (one test per migrating action, `stampVersion` on):
  - A fresh key (empty payload) writes nothing.
  - A newer settings event during the handler has the migration re-applied onto the newer object, and the PI's change is kept.
  - The stamp and the migration both survive one appearance. This is #1243's bug, red against the old write.
  - **A plugin write never changes the answer:** `migrate(delivered).changed` equals `migrate(delivered + the stamp at the current version + the action's seeded keys).changed`, over the action's existing fixtures.
  - Race Admin: a fresh key (empty payload, stamp on) writes no `driverTarget` on its appearance or any later event. An unstamped legacy key is still backfilled, even when its appearance ends during the stamp's send (the next appearance reads Use Viewed Car). A newer `driverTarget` wins over the backfill.
  - Audio Controls: a `didReceiveSettings` carrying the transient pair is not migrated. A parked appear migration re-run on a PI object whose pair changed writes nothing.
  - **No migration deletes a held seed's keys:** for each action with a seed, every migration it runs, applied to a record holding that action's seeded keys (`dial.setting` included), leaves them in place.
- **Seeds:**
  - A fresh key with a PI change during the handler ends with the PI's change plus the seed.
  - A PI whole-form write without the seed, arriving after the write, has the seed re-applied.
  - A non-empty payload without `keyStyle` (the upgrade path) is never seeded across appearances and settings events.
  - A stored `keyStyle` is never overwritten, and a stored `dial` keeps its own `setting`.
  - Fuel Service: a fresh key whose PI sets `mode` during the handler gets `"auto"`, not `"l"`.
  - Tire Service: a pre-stamp key with data gets `"toggle"` although the record now holds the stamp, and a stored `tires: []` is never re-seeded.
  - A fresh Setup key whose appearance ends (a `willDisappear` arrives) while the stamp's send is awaited still stores Split with its stamp; the same for a pre-stamp Tire Service key's `toggleMode`.
  - Setup Chassis and Tire Service: the migration and the seeds of the old single write all land, and a PI change during the handler is kept.
- **End to end:** one action per family through the real `ContextEventOrder`, as `camera-controls` does for #1761: a Setup key (seed), Chat (migration).
- **Guard:** WI 2's entries are gone from `PENDING_1794` (or the list, if WI 3 merged first), and the guard passes.
- **Manual,** one regression card for Niklas. Nothing is expected to look different.
  - On Stream Deck and on Mirabox: place a fresh Setup key and a fresh AI Spotter Controls key, open the PI at once and change the Mode quickly. Each keeps the Split style and the new Mode.
  - A Legacy-style key from before the upgrade stays Legacy.
  - A fresh Fuel Service key shows Auto.
  - A fresh Race Admin key in a driver Mode stays on Type in Chat.

### WI 3 (Niklas's card for dials)

- **Dial writes:**
  - A superseded gesture applies its patch onto the newer settings, and the surface's context after `didReceiveSettings` matches the record.
  - A PI change after the write keeps both.
  - A PI change that sets the gesture's key to a third value before the gesture's write is made wins: the parked write yields, and the record, the host and the surface all hold the PI's value.
  - A dial input event whose payload is `{}`, while the record holds full settings, writes the patch onto the full record.
  - A second quick gesture flips back (the #957 test).
  - After a gesture, `showsDeprecation` reads the written value.
- **End to end:** Fuel Service's `switch-mode` through the real `ContextEventOrder`.
- **Guard:** `shared/dial-persist.ts` is gone from `PENDING_1794` (or the list, if WI 2 merged first), and the guard passes.
- **Manual,** one regression card for Niklas, on Stream Deck and on Mirabox:
  - Fuel Service's dial Switch Mode, Black Box Selector's Switch Select / Adjust and Setup Chassis' spring-side toggle stick across a page switch.
  - A PI change made right after each keeps both.

## Documentation to update

WI 1:

- `packages/deck-core/CLAUDE.md`:
  - the `BaseAction` entry: `seedSettings`, its add-only check and declared fills, `FirstAppearanceFields`, `stampSeed` and the stamp as a seed with `firstAppearanceUpdate`'s fields held with it, `SettingsWriter`, `migrationUpdate` and its invariant, and `ContextSettings` off the barrel;
  - its timer-write line: a timer's write goes through the writer of the event that started it; a write with no originating event stays forbidden.
- `.claude/rules/action-tests.md`: the mocked-base rule, so that `seedSettings` is backed by the real `ContextSettings` and the stamp by `stampSeed`.
- `packages/website/src/content/docs/docs/development/architecture.md` (SEAM 2): the behavioural obligations gain the plugin-side write funnel.
- `scripts/CLAUDE.md`: `member-use-scan.mjs`, `settings-write-funnel.test.mjs`, and the *deck-image-funnel* entry's false "reused by #1813".

WI 2:

- `.claude/rules/stream-deck-actions.md`: the settings-write bullet gains seeds, the add-only check and the classification rule.
- `packages/iracing-actions/CLAUDE.md`: `adjust-styles.ts`.
- Its `Bug Fixes` fragment.

WI 3:

- `.claude/rules/encoders-and-touchscreen.md`: rule 10, as §3 says.
- `packages/iracing-actions/CLAUDE.md`: `dial-persist.ts`.
- Its `Bug Fixes` fragment.
