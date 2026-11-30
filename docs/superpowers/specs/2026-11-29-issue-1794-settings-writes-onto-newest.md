# Every plugin settings write goes onto the newest settings

> **Issue:** [#1794](https://github.com/iracedeck/iracedeck/issues/1794) · **Depends on:** [#1824](https://github.com/iracedeck/iracedeck/issues/1824) · **Related:** [#1761](https://github.com/iracedeck/iracedeck/issues/1761), [#1243](https://github.com/iracedeck/iracedeck/issues/1243), [#1816](https://github.com/iracedeck/iracedeck/pull/1816), [#1817](https://github.com/iracedeck/iracedeck/issues/1817), [#957](https://github.com/iracedeck/iracedeck/issues/957) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

#1761 (`docs/superpowers/specs/2026-11-28-issue-1761-settings-writes-against-newest.md`) built the write path: the per-context `ContextSettings` record, `BaseAction.updateSettings(ev, update)`, and the arrival token `ev.isSuperseded`. It routed the stamp, the three `_deviceProfiles` writes and two migrations. Every other plugin-side write still calls `ev.action.setSettings` with an object built from the event's payload. This spec moves them, settles the three decisions the issue left open, and adds a guard that makes the inventory complete by construction.

On master at `7d18b25e0` (after #1817), the remaining writers are:

- the `persistMigratedSettings` copies in Chat, Force Feedback, Audio Controls, Media Capture, Pit Quick Actions and Telemetry Control;
- Tire Service's action-to-mode rename and its `tires` / `toggleMode` defaults;
- Setup Chassis' spring-id rename (`migrateLegacySpringIds`, missing from the issue's list);
- the eleven `seedDialFromLegacySetting` dial migrations;
- the `keyStyle: "split"` seed in the seven Setup actions, AI Spotter Controls and Audio Controls;
- Fuel Service's `unit`;
- the three `persistDialPatch` callers: Setup Chassis `toggle-spring-side`, Fuel Service `switch-mode` and Black Box Selector `switch-rotation`.

Two facts found while inventorying widen the issue:

- **Every writer that runs after `super.onWillAppear` and writes a payload-built object drops the `addedWithVersion` stamp today.** The base writes the stamp, and the action's write then replaces the stored object with one that never held it. #1243 names this for four migrations, but it holds for every seed and dial migration too. A fresh Setup key, for instance, loses its stamp on its first appearance. Routing through the record fixes it without any ordering rule.
- **Several decisions read provenance that the plugin's own writes change.** Fuel Service picks `"l"` or `"auto"` from whether `mode` was stored. Tire Service treats a key that has data and no stamp as pre-existing. Race Admin's legacy rules read the stamp. The base adds the stamp to the record synchronously at the start of `onWillAppear` (`base-action.ts:768-781`), and a quick PI change may add `mode`. So any decision made on the record would be made on the plugin's own writes. Race Admin as merged by #1817 already judges eligibility on the delivered payload and applies the result to the record. That is the pattern this spec makes the one rule.

## Decision

### 1. One rule for every family: eligibility from the delivered payload, applied onto the newest record

Every plugin-side write is classified before it is moved. This rule replaces any re-inventory at the go:

- **A seed** decides from the payload whether it applies, and only adds keys the record lacks.
- **A migration** rewrites or deletes a stored value. It is gated on the delivered payload, as below.
- **A dial writer** writes because of a gesture (§3).
- **Anything else stops dispatch until this spec is amended.** The guard in §5 makes the list complete: no writer can remain outside the funnel unnoticed.

**The rule.** Whether a write applies is decided once, on `ev.payload.settings`, the settings the host delivered with the event being handled. That decision never reads the record, which by then holds the plugin's own stamp and seeds. The write the decision produces is applied as an updater onto the newest record through `ContextSettings`. It parks when the event is superseded, and re-runs onto newer settings.

- **Migrations.**
  - `migrationUpdate(delivered, migrate)` lives in `packages/deck-core/src/migration-update.ts`, exported from the barrel.
  - It returns `null` when `migrate(delivered).changed` is false. Otherwise it returns the updater that applies `migrate` to the record: `migrated` when changed, `undefined` when the record no longer needs it.
  - Every caller passes its own event's `ev.payload.settings` and writes `if (update) await this.updateSettings(ev, update)` from the handlers it migrates in today. Camera Controls and Race Admin adopt it too.
  - A fresh key's empty payload is never eligible, so the stamp in the record can never make a migration fire. #1817's version rule (`predatesDriverTarget`) lives inside `migrateUseViewedCarToDriverTarget`, so it inherits the gate.
  - Race Admin's unstamped-legacy case is a payload predicate choosing which `migrate` applies: when `isUnstampedLegacyKey(delivered)` is true, its `migrate` fills `driverTarget: "viewed-car"` while both `driverTarget` and `useViewedCar` are undecided. That `migrate` is gated and applied by the same adapter.
  - A `migrate` must never decide from a key the plugin writes itself (`addedWithVersion`, a seed's keys). A test holds this per migrating action (Testing).
- **Seeds.**
  - A seed decides its eligibility from the delivered `willAppear` payload. The updater it builds adds only keys the record lacks, never overwrites a stored value, and returns `undefined` once its keys are present.
  - It goes through a new `protected seedSettings(ev, seed)` on `BaseAction`. That runs like `updateSettings` now, parking included. `ContextSettings` then **holds** the updater for the rest of the appearance and offers it again after every `receive` whose event is not superseded, after the parked re-runs (#1824 §3). The hold is registered in the same synchronous step as #1824's `fromEndedAppearance` check, before any await, and keeps its event's `hasAppearanceEnded` probe (#1824 §4). An `appear` or `disappear` drops it.
  - Holding heals #1761's residual window 2 for seeds: a PI that writes its whole form from a view older than the seed.
- **`BaseAction`'s `addedWithVersion` stamp is a seed.** `stampAddedWithVersion` goes through `seedSettings`: it applies when the delivered payload has no stamp, adds the key only when the record lacks it, and is held. So the stamp also survives a PI whole-form write that lacks it. Until now it healed only at the next appearance.
- **Every write happens after `super.onWillAppear`,** because the record is created there. AI Spotter Controls and Audio Controls move their pre-`super` seed and migration after it, and the "before super, so the stamp carries it" comments go.
- **After its writes, an action reads the record, not the payload.** It parses `this.getContextSettings(ev.action.id) ?? ev.payload.settings` in `onWillAppear` after its writes, and in `onDidReceiveSettings` after `super`. It never assigns `ev.payload.settings`, and the settings it hands its dial surface come from the record too.

**The hold invariant.** Holding a seed is safe only if a held seed can never re-add a key the user removed. The invariant is: **only a migration deletes a key, and no migration deletes a key a seed writes.** The PI cannot delete a seeded key; a whole-form write lacking one comes from an older view, never from a choice. The seeded keys and the controls that write them:

| Seeded key | Action | PI control |
| --- | --- | --- |
| `addedWithVersion` | every action (`BaseAction`) | none; plugin-written only |
| `keyStyle` | seven Setup actions, AI Spotter Controls, Audio Controls | `sdpi-select` (`pi-components/partials/adjust-style.ejs`) |
| `unit` | Fuel Service | `sdpi-select` |
| `tires` | Tire Service | `sdpi-checkbox-list`; unticking every box stores `[]`, which is present, so it is never re-seeded |
| `toggleMode` | Tire Service | `sdpi-radio` |

A new seed must add its row here and its key to that action's no-deletion test (Testing).

### 2. The `keyStyle` seed condition: an empty payload decides, the record's `keyStyle` gates

The issue's lead asked for a choice between "seed when `keyStyle` is absent" and "seed only when settings are empty". Under the §1 rule they are two halves of one seed, each with its own job:

- **Eligibility is "the delivered `willAppear` payload was empty"**, the 2026-07-07 rule.
- **The write is "`keyStyle` is absent in the newest record"**, so a style the user picked in a PI change that arrived first is kept.

`freshKeyStyleSeed(delivered)` in `shared/adjust-styles.ts` returns the updater, or `null` for a key that is not fresh. It replaces `seedFreshKeyStyle` and `persistFreshKeyStyleSeed`, and every caller passes it to `seedSettings`.

**Rejected:**

- *"`keyStyle` absent" alone.* It would switch every pre-existing key that never stored a style to `split` on upgrade, because the PI saves a control only once it is touched. That is a visible change to keys the 2026-07-07 design kept Legacy.
- *"Settings empty" alone.* The record a parked or held seed re-runs on is never empty; it holds the stamp and the PI's form. That is how #1761's parked stamp lost the seed.

**Upgrade:** a key that predates the seed delivers a non-empty payload, so it is never eligible. A stored `keyStyle` is never touched.

### 3. Dial gesture writes: a writer bound to the event, and `persistDialPatch` goes

`persistDialPatch(action, rawSettings, patch)` becomes a pure `dialPatchUpdate(patch)` in `shared/dial-persist.ts`. It merges the patch over the `dial` half of the newest **raw** record, never the parsed settings, so unset keys still follow future schema defaults. It returns `undefined` when the record already holds the patch.

The surfaces' input members (`up`, `touchTap`) stop taking `rawSettings` and take a `SettingsWriter` instead. That is `(update: ContextSettingsUpdater) => Promise<boolean>`, declared in deck-core beside `ContextSettingsUpdater` and exported from the barrel. The owning action builds it from its event as `(update) => this.updateSettings(ev, update)`, so the write carries that event's arrival token. The surface never reads a payload at input, which tightens rule 10's "stored settings only from the lifecycle events".

**The #957 empty-settings refusal is deleted.** It guarded against a host that hands an input event `{}` from its own cache while the store holds a full object. Merging a patch over that `{}` replaced the stored object. Input payloads are no longer read at all, and the record is filled only by `willAppear` and `didReceiveSettings` and by the plugin's own writes. So the hazard has no path left, and a refusal there would only refuse the record.

Rule 10's model is otherwise unchanged. The context stays authoritative, and the gesture updates it before awaiting the write, so a second press made mid-write flips back. The surfaces' "the host never echoes" comments are corrected to #1761's wording: whether a host echoes differs between hosts, and nothing depends on it.

**Timer-started dial writes (residual window 3).** None exist today. All three writers run inside `dialUp` or `touchTap`, a Mirabox knob press completes inside its `dialDown`, and the hold-preview timer writes nothing. A writer called later, from a timer, carries the token of the event that started it, and that token stays truthful. But the record has no notion of an appearance, which leaves two defects:

- **A late write.** A write from an appearance that has ended (the context disappeared, and perhaps re-appeared, before it was made) is dropped, never parked into the next appearance (#1824 §2). A late write whose appearance is still current, made after the settings event that overtook its event has already run its `receive`, applies at once onto the newest record instead of parking until a settings event that may never come (#1824 §2, the record-probe rule).
- **A late hold.** A seed from an ended appearance is never held: `seedSettings` registers the hold in the same synchronous step as #1824's `fromEndedAppearance` check, the hold keeps its event's `hasAppearanceEnded` probe and is deleted when that reads true, and holds are offered only by a `receive` whose event is not superseded (#1824 §4: the predicate, the probe and the stop).

Both are closed by the dependency, [#1824](https://github.com/iracedeck/iracedeck/issues/1824): an appearance identity from `ContextEventOrder`, carried on the event and checked by `ContextSettings`, so a write or hold from an ended appearance is dropped. It touches the adapter contract and is reviewed at `xhigh`, so it is its own issue, ordered before #1794.

- **A dial write may start from a timer** through the writer of the event that started it; that event's token answers for it however late the timer fires.
- A write with no originating event stays forbidden.

**Rejected:**

- *Keeping the payload and adding a guard* (skip when `isSuperseded`). A skipped write is lost, and the next `didReceiveSettings` refreshes the context to the old value, so the gesture undoes itself.
- *`updateSettings` on `DialSurfaceHost`.* The host is keyed by context id, and an id carries no arrival token.
- *Passing `ev` into the surfaces.* It widens every surface signature with the deck event and lets a surface read payloads again.

**Rule 10 wording.** #1816's CodeRabbit review asked rule 10 in `.claude/rules/encoders-and-touchscreen.md` to say that `persistDialPatch` is the path pending #1794, and that new persisting dial writers go through the owning action's `BaseAction.updateSettings`. #1794 replaces that with the end state:

- the write goes through the `SettingsWriter` the owning action binds to its event, as `dialPatchUpdate(patch)`, onto the `dial` half of the newest raw record;
- an input payload is never read;
- a write with no originating event is not allowed.

#1824 lands before this issue, so the sentence that allows a timer's write lands with it here.

### 4. #1243: its migration half folds in here; its dial-press half stays

#1243's migration goal was "one shared helper that encodes the correct order". The record makes order irrelevant, and the helper is `migrationUpdate`. #1243 keeps the Audio Controls dial-press table and is retitled to say so; the PO edits it at the go.

#1243 also asked that persisting from `onDidReceiveSettings` be an explicit per-action choice. It stays one: an action calls `migrationUpdate` only from the handlers it chooses, gated on that handler's own event. Audio Controls' #1015 migration is the case that shows this works:

- It is called from `willAppear` only, so it is gated on the appear's delivered payload. The PI's transient pair, which arrives on a `didReceiveSettings`, is never a gate.
- A parked re-run applies `migrate` to the PI's newer object, which changes nothing once the PI has moved the pair, since a Mode switch changes `category` first.

**Rejected:**

- *A migration hook on `BaseAction` that runs before the stamp.* Order is moot, and a hook would make every action declare a migration slot.
- *Leaving #1243 separate.* Both issues would edit the same five methods, one after the other.

### 5. The guard, and one record per context

`ev.action.setSettings` may be called only by `ContextSettings` (`packages/deck-core/src/context-settings.ts`), the deck adapters (`packages/deck-adapter-*/src/**`) and tests. `packages/pi-components` is scanned like everything else and passes with no exemption. Its PI sources write through sdpi or the host, never through a context's `setSettings`.

A new `scripts/settings-write-funnel.test.mjs` enforces this. The syntax-tree scanner it shares with `scripts/deck-image-funnel.test.mjs` (#1670) moves to a neutral `scripts/lib/member-use-scan.mjs`, which exports `scanSource(fileName, text, names)` and no default; each guard keeps its own method names and allow-list. 3.10.0's #1813 also reuses `scanSource` and merges first, so at the go the lead checks whether #1813's merged code already made this move and makes it only if not.

The guard bans the method, not the spelling the issue named. Most writers never spread `ev.payload.settings` literally (`seeded`, `migrated`, `updates`), so a pattern match on that spread would miss most of them.

**`ContextSettings` leaves deck-core's main barrel** (`index.ts:41`) and stays on `@iracedeck/deck-core/testing`, as #1761 already put it. Nothing outside deck-core imports it from the barrel today. One record per context is the invariant, and a second record built in an action would let that action write around the funnel. The `ContextSettingsUpdater` and `SettingsWriter` types stay on the barrel, since actions and surfaces name them. Among the guard's positive controls is a planted source that constructs its own `ContextSettings` from the testing entry. It is reported through `scripts/testing-entries-test-only.test.mjs`, and a planted "second record" class with its own `setSettings` call is reported by the funnel.

**Rejected: an ESLint `no-restricted-syntax` rule.**

- A selector sees only `.setSettings` member access, not element access or destructuring.
- Options replace rather than merge across blocks: `NO_LEGACY_SETTINGS_BEHAVIOR` already has to be spread into every block.
- A path allow-list needs blocks of its own.
- An `eslint-disable` comment silences it with nothing red.

### 6. No stored shape changes

Action settings are a persisted contract, and this changes none of them. No schema field, key, value or default changes. Each eligibility decision is made on the same input it reads today, the delivered payload, so every migration and seed fires for exactly the keys it fires for now. The one difference is the object the result is merged onto: the newest record instead of the event's snapshot. That record keeps `addedWithVersion` and the user's concurrent change, where today they were lost. No migration of stored data is owed.

## Alternatives rejected

Beyond those under each decision:

- **A "write only my keys" patch helper instead of updaters.** A migration must delete keys (the action-to-mode rename drops `action`).
- **Deciding eligibility on the record.** The record holds the plugin's own stamp and seeds, so a fresh key reads as stamped and a pre-stamp key as new. That is the #1817 class.
- **Re-running seeds in each action's `onDidReceiveSettings`.** That adds one copy per action, the duplication #1243 was filed about.
- **Holding migrations as well as seeds.** Migrations already run in the handlers that need them. Holding the `willAppear`-only ones would gate them on a payload they were never meant to read.

## Out of scope

- The appearance identity itself, which is the dependency, [#1824](https://github.com/iracedeck/iracedeck/issues/1824). Writes and holds from an earlier appearance are its fix, not this one's.
- #1761's residual window 1 (a PI change the host has sent but the adapter has not yet enqueued) and window 3 (a write with no originating event, which stays forbidden).
- The second minor finding deferred from #1816's review (`receive` dequeuing the whole tail before awaiting), which is #1824 (b), a dependency that lands first.
- Collapsing the eleven `seedDialFromLegacySetting` copies; each reads its own legacy key.
- #1243's Audio Controls dial-press table.
- Property Inspector writes, and any schema, default or stored-value change.

## Testing

Every race test uses the real `ContextSettings` through `shared/context-settings-action.test-support.ts` (`action-tests.md`), whose fake base gains `seedSettings`. Each runs twice over a fake host whose `setSettings` resolves either at once or only after the test releases it. The deferred case models the Mirabox and Ulanzi websocket, where a PI change arrives while the plugin's write is still in flight.

- **deck-core:**
  - `migrationUpdate` returns `null` when the delivered payload is not eligible, even if the record is.
  - `seedSettings` writes once and returns `undefined` once its keys are present.
  - A held seed re-runs on every non-superseded `receive`; a hold from an ended appearance is dropped; a hold is dropped by `appear` and `disappear`.
  - A superseded seed parks and is then held.
  - With an echoing host, holds and parked writes converge with no loop.
  - The stamp survives a PI whole-form write that lacks it.
- **Migrations** (one test per migrating action, `stampVersion` on):
  - A fresh key (empty payload) writes nothing.
  - A newer settings event during the handler has the migration re-applied onto the newer object, and the PI's change is kept.
  - The stamp and the migration both survive one appearance. This is #1243's bug, red against the old write.
  - Race Admin: a fresh key (empty payload, stamp on) writes no `driverTarget` on its appearance or any later event. An unstamped legacy key is still backfilled. A newer `driverTarget` wins over the backfill.
  - Audio Controls: a `didReceiveSettings` carrying the transient pair is not migrated. A parked appear migration re-run on a PI object whose pair changed writes nothing.
  - **No migration deletes a held seed's keys:** for each action with a seed, every migration it runs, applied to a record holding that action's seeded keys, leaves them in place.
- **Seeds:**
  - A fresh key with a PI change during the handler ends with the PI's change plus the seed.
  - A PI whole-form write without the seed, arriving after the write, has the seed re-applied.
  - A non-empty payload without `keyStyle` (the upgrade path) is never seeded across appearances and settings events.
  - A stored `keyStyle` is never overwritten.
  - Fuel Service: a fresh key whose PI sets `mode` during the handler gets `"auto"`, not `"l"`.
  - Tire Service: a pre-stamp key with data gets `"toggle"` although the record now holds the stamp, and a stored `tires: []` is never re-seeded.
- **Dial writes:**
  - A superseded gesture applies its patch onto the newer settings, and the surface's context after `didReceiveSettings` matches the record.
  - A PI change after the write keeps both.
  - A dial input event whose payload is `{}`, while the record holds full settings, writes the patch onto the full record.
  - A second quick gesture flips back (the #957 test).
- **End to end:** one action per family through the real `ContextEventOrder`, as `camera-controls` does for #1761. For example a Setup key, Chat and Fuel Service's `switch-mode`.
- **Guard:**
  - `settings-write-funnel.test.mjs` passes on the tree, `pi-components` included.
  - Its planted bypasses (call, element access, destructuring, a second-record class) are each reported once.
  - The same shapes in an allowed path or a test file, or as a declaration, are not reported.
  - Positive control: it is red against the tree before this change, naming each writer.
  - `deck-image-funnel.test.mjs` still passes on the moved scanner.
- **Manual,** one regression card for Niklas. Nothing is expected to look different.
  - On Stream Deck and on Mirabox: place a fresh Setup key and a fresh AI Spotter Controls key, open the PI at once and change the Mode quickly. Each keeps the Split style and the new Mode.
  - A Legacy-style key from before the upgrade stays Legacy.
  - A fresh Fuel Service key shows Auto.
  - A fresh Race Admin key in a driver Mode stays on Type in Chat.
  - Fuel Service's dial Switch Mode and Black Box Selector's Switch Select / Adjust stick, and a PI change made right after keeps both.

## Documentation to update

- `packages/deck-core/CLAUDE.md`:
  - the `BaseAction` entry: `seedSettings`, the stamp as a seed, `SettingsWriter`, `migrationUpdate`, and `ContextSettings` off the barrel;
  - its timer-write line: a timer's write goes through the writer of the event that started it (#1824 makes that safe); a write with no originating event stays forbidden.
- `.claude/rules/action-tests.md`: the mocked-base rule, so that `seedSettings` is backed by the real `ContextSettings` too.
- `.claude/rules/stream-deck-actions.md`: the settings-write bullet gains seeds and the classification rule.
- `.claude/rules/encoders-and-touchscreen.md`: rule 10, as §3 says.
- `packages/website/src/content/docs/docs/development/architecture.md:535` (SEAM 2): the behavioural obligations gain the plugin-side write funnel.
- `packages/iracing-actions/CLAUDE.md`: `dial-persist.ts` and `adjust-styles.ts`.
- A Bug Fixes changelog fragment, or an edit to #1761's fragment if 3.10.0 has not shipped when this merges (one change, one fragment).
