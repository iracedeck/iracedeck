# A settings write never outlives the appearance it came from

> **Issue:** [#1824](https://github.com/iracedeck/iracedeck/issues/1824) · **Related:** [#1794](https://github.com/iracedeck/iracedeck/issues/1794), [#1761](https://github.com/iracedeck/iracedeck/issues/1761), [#1597](https://github.com/iracedeck/iracedeck/issues/1597), [#1816](https://github.com/iracedeck/iracedeck/pull/1816) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

#1761 gave every deck event an arrival token, `isSuperseded`, and made `ContextSettings` park a write whose event a newer settings event has overtaken, then re-run it in that event's `receive`. `appear` and `disappear` clear what is parked. That is enough while handlers settle in order, and `ContextEventOrder` makes them: a `willDisappear` or `willAppear` waits for every earlier event of its context, so nothing from appearance 1 can still be running when appearance 2 starts.

The one exception is a handler the order abandoned: one still running `CONTEXT_EVENT_WAIT_LIMIT_MS` (10 s) after it started, so the events behind it ran without it. Three defects follow, all on `master` at `2d3d65983`; the third also has a second cause once #1794 lets a timer write:

- **(a) A write from an ended appearance lands on the next one.** An abandoned handler of appearance 1 calls `update` after the disappear and the re-appear have run. Its `isSuperseded` reads true, so `update` parks the updater, now into appearance 2's queue, where `appear` can no longer clear it. Appearance 2's next settings event replays it onto appearance 2's settings (`context-settings.ts:28-35`, and `appear` at `110-113` runs too early to catch it). The same happens on a second path the issue does not name: an abandoned `receive` from appearance 1 that resumes after the re-appear re-runs its local tail through `update`, which parks it into appearance 2 the same way.
- **(b) A replay that never settles strands the unstarted tail.** `receive` takes the whole parked list off the queue before it awaits the first replay (`context-settings.ts:127-140`). If that replay's `setSettings` never settles, the updaters after it sit in a local array of a hung call, and the next settings event finds nothing parked.
- **A late write within one appearance is stranded** (found in the architecture review of this spec; `context-settings.ts:186-197`). An event E is overtaken by a settings event S, S's `receive` runs, and only then does a write on E's behalf arrive: from E's abandoned handler today, or, once #1794 lands, from a timer E started, through E's writer. E's `isSuperseded` reads true, so the updater parks, but the `receive` that would replay it has already run. It waits for the context's next settings event, which may never come. The record already holds the newest delivered settings, so there is nothing to wait for.

How much (a) costs today is small: the updaters routed so far (the `addedWithVersion` stamp, the `_deviceProfiles` list and two migrations) mostly compute the same thing on either appearance. It stops being small with #1794, whose updaters close over values decided in their own appearance: a migration gated on that appearance's delivered payload, a dial patch from a gesture, and seeds that `ContextSettings` **holds** for the rest of an appearance and offers again after every `receive`. A hold created by an abandoned `willAppear` would live on in the next appearance. #1794 also wants timer-started dial writes to go through the writer of the event that started them, which is only safe once a write knows whether its appearance is still the current one. #1794 therefore waits on this issue (its spec, §3 "Timer-started dial writes").

How reachable (b) is today: on Mirabox and Ulanzi the context's `setSettings` sends and resolves at once, and on Elgato the SDK's `send` awaits only its connection, which an appeared context already has. So no shipped adapter has a write that never settles. (b) is a defect of the queue, not of a host, and it shares a loop with (a), so it is settled here. The stranded late write is settled here too: it is the same question as (a), whether a late write still has a home, answered for the case where it does.

## Decision

### 1. The appearance identity is a second arrival token, carried on the event

`ContextEventOrder` owns what an appearance is: a context is live from the arrival of its `willAppear` to the arrival of its `willDisappear`. So it is the order that answers whether an event's appearance has ended, and the answer rides on the event the way `isSuperseded` does.

- **`ContextEventArrival` gains `readonly hasAppearanceEnded: () => boolean`.** It turns true once a `willAppear` or `willDisappear` of the same context has arrived **after** this event and was not dropped at arrival. The order keeps, per context, the number of the last such arrival, beside `lastSupersedingArrival` and apart from the record for the same reason: a token read after the record is pruned (an abandoned task still running) must still answer, and a re-appear that starts a fresh record must still end a token from before it. That number grows with distinct context ids, like the other two per-context maps.
- **`didReceiveSettings` never ends an appearance.** That includes the settings change an adapter delivers in place of a host `willAppear` for a context that is already live, since the order sees it as `didReceiveSettings`. Input and an adapter `step:*` never end one either. So Ulanzi's `step:promoteToEncoder`, whose synthetic disappear and re-appear are handler calls inside one step and not arrivals, keeps the host's appearance whole: a write from before the promotion is still the current appearance's. A `willAppear` dropped at arrival (the safety net for a live context) and a `willDisappear` dropped for a context that is not live end nothing.
- **A promotion is a boundary for `ContextSettings`' queues and holds, but not for late writes (Ulanzi only).** `BaseAction` runs `disappear` and `appear` for the synthetic pair, so what was parked or held is cleared, and the re-appear re-derives it (its stamp and seeds run again on the promoted record), while the token keeps a late write from before the step valid, because the host never ended the appearance. A write still parked when the step runs is cleared, as on `master` before #1824. That needs no abandoned handler: a settings change on each side of the step, while an appear awaits, is enough (amended 2026-12-02 by #1824's lead, who ran both versions through that sequence). It is unreachable as shipped, since the Ulanzi manifest declares no dial controller.
- **Like `isSuperseded`, an event's own arrival never counts.** A `willAppear`'s token reads false while its appearance lasts; a `willDisappear`'s reads false until a later `willAppear` arrives. Every token that reads `hasAppearanceEnded() === true` also reads `isSuperseded() === true`, since both boundary kinds supersede; the converse does not hold, and that gap is the whole point.
- **`IDeckEvent` gains `readonly hasAppearanceEnded?: () => boolean`,** optional for the reason `isSuperseded` is: a hand-built event in a test need not carry it, and an event without it is never treated as from an ended appearance. The contract suite holds every adapter to carrying it.
- **Adapters put the arrival's event fields on the event through one deck-core helper,** `arrivalEventFields(arrival)` on the main barrel, returning `{ isSuperseded, hasAppearanceEnded }`. Each adapter's wrappers (`wrapEvent`, `wrapDisappearEvent`, `wrapDialRotateEvent`, `wrapTouchTapEvent` on Elgato; their equivalents on Mirabox and Ulanzi, Mirabox's knob press and Ulanzi's promotion step included) take the `ContextEventArrival` instead of a bare `isSuperseded` and spread the helper's result. Which arrival members ride on an event is then decided in one place.
- **`IDeckPlatformAdapter.registerAction`'s JSDoc** gains the obligation: every handler call the adapter makes, synthetic ones included, carries its task's arrival fields through `arrivalEventFields`. A host-specific synthetic path needs its own adapter test, as Ulanzi's promotion has (Testing), since the contract suite drives only what every host shares. `IDeckEvent`'s doc gains the field's meaning.

**Rejected: a deck-core-only fix that stamps the appearance when a handler starts.** The alternative the issue and #1794 left open is to stamp each event with the context's current appearance at the moment a handler starts, in `withWindowFocus` / `withPressSounds`, which every registered handler passes and which the order already runs in sequence. It was weighed and declined:

- **A handler-level wrapper sees synthetic boundaries as real ones.** Ulanzi's `step:promoteToEncoder` calls `onWillDisappear` and then `onWillAppear` on the handler inside one step (`deck-adapter-ulanzi/src/adapter.ts:543-569`). A wrapper counting appearances from handler calls would start a new appearance there and drop a write from before the promotion, although the host never ended the appearance. Only the order, which sees the step as one arrival, can tell the two apart. This is the decisive reason.
- **The rule would be stated where it is not made.** That a handler's start order agrees with its arrival appearance (no task starts after a later boundary of its context unless it was abandoned, and only a running task can be abandoned) is a derived property of the order's scheduling, stated nowhere and checked by nothing. The token states the rule where the rule is made, and the contract suite checks it on every adapter.
- **The wrapper would widen `IDeckEvent` the same way, without the arrival information.** Handing the stamp to `ContextSettings` needs either a field on the event, which is the same contract change made with less information, or a side channel keyed by the event object, which a layer that copies an event (`{ ...ev }`) silently breaks. And it holds only where `registerActions` wraps the handler: action tests and the scenario harness would carry no stamp and fail open with nothing red.
- **It gives a focus-and-sound wrapper a settings responsibility,** and per-context state, which both wrappers are free of today.

The other deck-core-only shapes found fail outright: `ContextSettings` cannot classify an input event's appearance, because it first sees an input at `update`, possibly after the re-appear; `BaseAction` cannot reach the adapter's order without a new global (#1761 rejected that); and an event's `action` object is built or reused differently by each host, which is no contract. Hanging a second answer off the `isSuperseded` function object was rejected as the same contract change made implicitly.

Accepted cost: a published-contract change (`IDeckEvent`, the `registerAction` obligation, `ContextEventArrival`, `CONTEXT_EVENT_ORDER_SCENARIOS`), every adapter touched, and an `xhigh` review.

### 2. `ContextSettings` drops a write from an ended appearance, and applies any other late write now

`ContextSettings` keeps, per context, the `isSuperseded` probe of the event whose settings the record last took: set by `appear(ev)` and at the top of `receive(ev)`, never by a plugin write (which changes the record but delivers nothing). It is dropped with the record by `disappear`. An event without a probe leaves none, and an absent probe counts as not superseded.

`update(ev, updater)` checks, in order:

1. No record: nothing is written (unchanged).
2. **`ev.hasAppearanceEnded?.() === true`: nothing is written and nothing is parked.** The updater is dropped, logged at debug (`Settings write for <context> dropped: it comes from an appearance that has ended`), and `update` resolves `false`.
3. **`ev.isSuperseded?.() === true` and the record's probe also reads true: parked.** A newer settings event has arrived that the record has not yet taken, so the updater waits for its `receive`, as now.
4. Otherwise run the updater on the record and write, as now. That includes an event that is superseded while the record's probe is not: the newer settings event has already run its `receive`, the record holds the newest delivered settings, and parking would only strand the write until a settings event that may never come.

A dropped write needs no later home: the appearance it was computed for is gone, and its updater may hold values only that appearance decided. In the non-abandoned case nothing changes. A write whose appearance ended while it ran would have been parked and then cleared by the `disappear` or `appear` that follows, and is now dropped at once. A handler writing while a settings event S is queued behind it still parks, since S's arrival makes the record's probe read true as well (every earlier event's probe does).

The class doc of `context-settings.ts` replaces the paragraph that calls the cross-appearance replay harmless (lines 28-35) with the rule: a late write applies onto the newest record, or is dropped when its appearance has ended.

The ended check is one private predicate, `fromEndedAppearance(ev)`, so the hold #1794 adds applies the same rule (§4).

**The lifecycle calls are guarded too, not only `update`** (amended 2026-11-30 by #1824's lead). An action that awaits before calling `super` lets a late base call land after the re-appear: AI Spotter Controls and Audio Controls `await persistFreshKeyStyleSeed(...)` before `super.onWillAppear`, and Audio Controls, Look Direction and Setup Hybrid `await this.releaseBinding(...)` before `super.onWillDisappear`. If such a handler is abandoned and the context disappears and re-appears, a late `appear(ev)` would overwrite appearance 2's record, reset its probe and clear its parked writes; a late `receive(ev)` would overwrite the record; a late `disappear` would delete appearance 2's record, so every later write of appearance 2 is skipped as not live. So:

- `appear(ev)` and `receive(ev)` do nothing when `fromEndedAppearance(ev)`: no record, no probe, no parked change, a debug line.
- **The record keeps a second probe, its appearance's.** Beside the settings probe of §2, `ContextSettings` keeps the `hasAppearanceEnded` of the event that last set the record from the host, taken by `appear(ev)` and by `receive(ev)` (an appear and a receive of one appearance answer identically, so a `receive` refreshing it is exact, and lets a later `receive` recover a stale record). A plugin write leaves it; `disappear` drops it.
- `disappear` takes the event, `disappear(ev)` in place of `disappear(contextId)`. It does nothing only when its own `hasAppearanceEnded` reads true **and** the record's appearance probe does not, so the record belongs to a later, current appearance. Otherwise it clears as before. A `hasAppearanceEnded` turns true as soon as a later `willAppear` has arrived, not when it has taken the record, so an ordinary disappear with a re-appear queued behind it must still clear (amended again 2026-11-30 after the architect's review: ignoring it on its own token alone left appearance 1's record, probe and parked writes in place, and an input of an appearance 2 abandoned before `super` would then write appearance 1's settings to the host, and it broke the rule that a record present means a live context, which `get`'s doc and `setDialImage`'s liveness check rely on). `BaseAction.onWillDisappear` passes `ev`. `ContextSettings` is on deck-core's barrel and `./testing`, so its test callers change with it.
- `update` treats a record whose appearance probe reads true as no record: skipped as not live. So a `disappear` that threw before `super` cannot leave appearance 1's settings for appearance 2's events either.
- `get()` is unchanged: a non-abandoned handler of appearance 1 still running when the disappear arrives keeps its own settings for its drawing decisions; `update` covers the write path.

`BaseAction`'s other per-context state (contexts, dial frames, the flag overlay, title-template tracking, `ConnectionStateAwareAction`'s live contexts) is still cleared by such a late `onWillDisappear`; that is the #1597 class rather than settings, and stays out of scope here.

### 3. `receive` replays one updater at a time, and stops once its own event is superseded

`receive(ev)` sets the record, then:

- reads `count`, the number of updaters parked for the context;
- loops at most `count` times, and stops when its event is superseded (`ev.isSuperseded?.() === true`) or nothing is parked, leaving the rest parked;
- otherwise takes the first parked updater off the queue and awaits `update(ev, updater)`, warning on a throw as now.

So a replay whose send never settles holds only itself: the record already took its result, since `update` sets the record before it awaits the send, and the untaken tail stays parked for the context's next settings event, which runs once the order abandons the hung one. The bound keeps a loop finite against updaters something else parks while it runs.

**The stop is required by (a), not a refinement.** Taking one at a time from the shared queue means a `receive` of appearance 1 that resumes after the re-appear would otherwise take appearance 2's parked updaters and run them with its own event, whose ended token would drop them. With the stop it takes nothing, since an ended token is always superseded. It also stops a `receive` whose event a later settings change overtook from re-parking everything one by one, which is what today's loop does; the newer event's `receive` replays them in their original order instead.

The debug line names how many were replayed and how many were left for the newer settings event. A tail with no later settings event is dropped at the context's disappear.

### 4. The hook #1794 lands its holds on

#1794 adds `seedSettings` and the hold. This issue leaves it three things, so the hold needs no second design:

- **The predicate, in the same synchronous step as the hold.** `seedSettings(ev, seed)` runs `fromEndedAppearance(ev)` and, when it passes, registers the hold at once, before any await, so no boundary can run between the check and the registration. A seed from an ended appearance is dropped like a write and never held. The seed's own first run then goes through §2's `update` rule.
- **The probe, as a second defence.** A hold keeps its originating event's `hasAppearanceEnded`, which stays truthful after the order prunes its record, and a hold whose probe reads true is deleted when it is next offered. `appear` and `disappear` clear holds first; the probe covers a hold from an abandoned handler whose appearance has since ended, should any path ever register one that the boundary's clearing missed.
- **The stop.** Holds are offered after every `receive` whose event is not superseded, after its parked re-runs (§3), so an abandoned `receive` of an earlier appearance never runs, or drops, the current appearance's holds.

#1794's timer-started dial writes then follow without more design: a timer's write goes through the writer of the event that started it. That event's `hasAppearanceEnded` answers truthfully however late the timer fires, and §2's probe rule applies the write at once when the settings event that overtook it has already run. A timer that fires after a disappear finds no record; one that fires after a re-appear is dropped; one that fires while a newer settings event is still queued parks for it.

### 5. No stored shape changes

No action setting, schema, key or default changes, and no write that lands today in a live, non-abandoned appearance behaves differently. One test-facing change: an event built by hand with `isSuperseded: () => true` no longer parks on its own, since the record's probe (absent on a hand-built appear) counts as not superseded; a test of the parked path gives the record's event a probe that reads true too, or runs a real `ContextEventOrder`. Nothing is user-facing, so there is no changelog fragment.

## Alternatives rejected

Beyond those in §1:

- **Parking every superseded write until the next settings event** (today's rule). Once the settings event that overtook it has run, that next event may never come, and the write is stranded (§2).
- **Parking a write from an ended appearance and letting the next `appear` clear it.** The next `appear` has already run when an abandoned handler writes; that is the defect.
- **Comparing record generations inside `ContextSettings`** (a counter bumped by `appear`, stamped onto a write at `update`). `update` is the first time `ContextSettings` sees an input event, so the stamp would be the generation at write time, not at the event's arrival, and an abandoned write would be stamped with the new appearance.
- **Leaving the taken updater in the queue until its replay settles**, so a hung send loses nothing at all. A second `receive` would then replay it concurrently with the hung one and write it twice; the record already holds its result.
- **Spreading the whole `ContextEventArrival` onto the event.** Any member the order adds for its own caller would then reach every handler unannounced; `arrivalEventFields` names the ones that belong on an event.
- **Making `hasAppearanceEnded` required on `IDeckEvent`.** Every hand-built test event would change, for nothing the contract suite does not already enforce (the #1761 reasoning).

## Out of scope

- `seedSettings`, the hold itself, timer-started dial writes and every writer #1794 moves. This issue leaves them the predicate, the probe and the stop (§4).
- #1761's residual window 1 (a PI change the host has sent that has not reached the adapter's `enqueue`) and window 3 (a write with no originating event, which stays forbidden).
- Cancelling an abandoned handler, or changing `CONTEXT_EVENT_WAIT_LIMIT_MS`.
- A host whose `setSettings` awaits an acknowledgement: none does; §3 only stops one that hangs from stranding others.
- Any schema, default or stored-value change.
- A late `onWillDisappear` from an ended appearance clearing the next appearance's other `BaseAction` per-context state (contexts, dial frames, the flag overlay, title-template tracking, `ConnectionStateAwareAction`'s live contexts): the #1597 class, proposed as its own follow-up.

## Testing

All ordering tests run on a fake clock (fake timers and `performance`, advanced explicitly, per `testing.md`), never by racing a real 10 s timer.

- **`context-event-order.test.ts`:**
  - `hasAppearanceEnded` is false for a lone task and stays false when a `didReceiveSettings` arrives behind it, while `isSuperseded` turns true.
  - It turns true when a `willDisappear` arrives, and for a token from before a disappear and a re-appear.
  - An input or a `step:*` arriving behind it leaves it false.
  - A `willAppear` dropped for a live context, and a `willDisappear` dropped for one that is not live, leave it false.
  - It still answers after the record is pruned: an appear task held past the limit, abandoned, then a disappear and a re-appear run; the abandoned task's token reads true.
- **`context-settings.test.ts`, with a real `ContextEventOrder` and a fake host that applies writes in order:**
  - (a) The issue's repro: an appear of appearance 1 held past the limit, then a disappear and a re-appear run; the held appear then writes. Nothing is written, `parkedCount` stays 0, and appearance 2's next settings event writes nothing from it; the host ends with appearance 2's settings. The same for an input of appearance 1.
  - (a) The second path: a `receive` of appearance 1 hung on a replay past the limit, then a disappear and a re-appear; releasing its send writes none of its tail into appearance 2.
  - (a) The steal: with appearance 2 holding a parked updater, appearance 1's resumed `receive` takes nothing, and appearance 2's next settings event replays it.
  - `didReceiveSettings` does not end an appearance: a write from an appear superseded by a settings change still parks and re-runs on it (the #1761 tests, green, with their hand-built events given a record probe where they test the parked path).
  - The late write: an event E overtaken by a settings event S whose `receive` has run; a write on E's behalf (its writer called after S, standing in for #1794's timer) lands at once onto S's record, and nothing is left parked.
  - The in-order case stays parked: a handler that writes while S is queued behind it parks, and S's `receive` replays the write onto S's settings.
  - An absent record probe counts as not superseded: a hand-built appear without `isSuperseded`, then a write from a superseded event, writes at once.
  - (b) A replayed send that never settles: the next settings event, once the order abandons the hung one, replays the untaken updaters in order onto its settings; releasing the hung send afterwards writes nothing twice.
  - (b) A `receive` whose event a newer settings change overtakes mid-loop stops, the rest stay parked in their order, and the newer `receive` replays them.
  - (b) The bound: updaters parked while a loop runs are left for the next settings event, and the loop terminates.
  - The guarded lifecycle calls, one test each, each from an abandoned appearance 1 landing after a disappear and a re-appear: a late `appear(ev)` leaves appearance 2's record, probe and parked writes untouched; a late `receive(ev)` leaves its record untouched; a late `disappear(ev)` after appearance 2's appear leaves its record in place, so appearance 2's next write lands. And the appearance probe: an in-order disappear with appearance 2's appear queued behind it clears the record; a disappear whose appearance 2 is abandoned before `super` leaves nothing for appearance 2's input to write; a disappear that threw before `super` leaves nothing written for appearance 2's input, and appearance 2's next `receive` recovers the record.
- **`base-action.test.ts`:** an abandoned first appearance's `addedWithVersion` stamp, written after a re-appear, is dropped, and the re-appear's own stamp stands.
- **The contract suite:**
  - A fourteenth scenario in `CONTEXT_EVENT_ORDER_SCENARIOS`: every event the adapter builds carries `hasAppearanceEnded`; it is false while the event runs alone and after a `didReceiveSettings` arrives, true once a `willDisappear` arrives, and true for a token from before a disappear and a re-appear; the settings change a late `willAppear` is delivered as does not end the appearance of an event before it; and for every input kind the host sends, false after a settings change and true after a disappear. It precedes each token check with a delivery check, like the #1761 scenario.
  - Two reference adapters, each pinned in `context-event-order-scenarios.test.ts` to fail the new scenario and only it: `NoAppearanceTokenReferenceAdapter`, the ordered one that leaves `hasAppearanceEnded` off, and `SettingsEndsAppearanceReferenceAdapter`, the ordered one that passes `isSuperseded` as `hasAppearanceEnded`, which stands for the rule that a settings change ends nothing. Every existing row gains both columns; `NoArrivalTokenReferenceAdapter` passes the new scenario, and the two new references pass the #1761 one.
  - Positive control: before the adapters change, the new scenario fails on all three adapter suites, naming the missing field.
- **Adapters:** the three suites run the new scenario through their real dispatch. Ulanzi, the one host with a synthetic path: the promotion's synthetic `onWillDisappear` and `onWillAppear` carry the step's arrival fields, both of them; an event from before `step:promoteToEncoder` reads `hasAppearanceEnded() === false` after the promotion, and its write lands on the promoted context's record.
- **Manual,** one regression card for Niklas; nothing is expected to look different, since (a) needs a handler hung for 10 s and (b) a send that never settles. On Stream Deck and on Mirabox (and Ulanzi where a device is available): switch pages back and forth quickly over a page of keys, change Modes quickly in a PI, and place a fresh key; each key keeps its Mode and settings, and a fresh key keeps its stamp. The review is `xhigh` (a published contract), and a second read applies: the diff changes a gate (the drop) and a state machine (the parked queue across appearances).

## Documentation to update

- `packages/deck-core/CLAUDE.md`: *The arrival token* gains `hasAppearanceEnded` and `arrivalEventFields`; the contract suite paragraph its fourteenth scenario and the two references; the `BaseAction` / `updateSettings` paragraph the drop rule, the record-probe rule (a late write applies onto the newest record, or is dropped when its appearance has ended) and the replay rule, replacing the sentence that calls the cross-appearance re-run harmless; the timer-write line notes what #1794 may build on.
- `packages/deck-adapter-elgato/CLAUDE.md`, `-mirabox`, `-ulanzi`: each one's arrival-token sentence names both fields and the helper.
- `.claude/rules/action-tests.md`: a mocked base's real `ContextSettings` also drops a write (give an event `hasAppearanceEnded: () => true` to test that path), and the parked path needs the record's own event superseded too (§5).
- `packages/website/src/content/docs/docs/development/architecture.md` (SEAM 2): the adapter puts both arrival answers on every event, and a write from an ended appearance is dropped.
- #1794's spec, on `master` before it ships: its header and §3 name #1824 in place of "(proposed) drop writes and holds from an earlier appearance (not yet filed)", and its *Out of scope* names #1824 (b) as the follow-up for `receive` dequeuing the whole tail.
