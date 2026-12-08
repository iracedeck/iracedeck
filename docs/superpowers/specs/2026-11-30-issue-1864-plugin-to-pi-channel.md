# A plugin-to-Property-Inspector channel: a dial's PI shows the Mode the dial uses

> **Issue:** [#1864](https://github.com/iracedeck/iracedeck/issues/1864) · **Related:** [#1840](https://github.com/iracedeck/iracedeck/issues/1840) (items 13 and 14), [#1824](https://github.com/iracedeck/iracedeck/issues/1824), [#1806](https://github.com/iracedeck/iracedeck/issues/1806), [#1597](https://github.com/iracedeck/iracedeck/issues/1597), [#1761](https://github.com/iracedeck/iracedeck/issues/1761) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

A Camera Controls dial that stores no `dial.mode` resolves one when it appears (`resolvedDialMode` in `packages/iracing-actions/src/actions/camera-controls/camera-dial-default.ts`, #1806 decision 5). It persists that Mode once and records it per context (`dialModes` in `camera-controls.ts`). Every later read is `readDialMode(settings, remembered)`: the Mode the settings store, or else the remembered one. Nothing writes the Mode back after the appearance. That is deliberate: overlapping settings events can then never land an older Mode after a newer one.

The Property Inspector (`packages/iracing-actions/src/actions/camera-focus/camera-focus.ejs`) holds copies of `defaultDialMode` and `storedDialMode`. It draws the same Mode by setting the dial Mode select's `default` attribute (`drawnDialDefault`), and for its own lifetime it remembers the last Mode it saw the dial store (`lastDialMode`). What it cannot know is the plugin's record. So two cases still draw a Mode the dial does not use:

- **The host lost the stored Mode (#1840 item 14).** A settings event without `dial.mode` reaches the plugin. One way this happens: a PI opened on the dial before the appearance's write landed, and it saves its whole snapshot when the user changes another dial field. The plugin keeps turning in the remembered Mode until the dial next disappears. A PI opened afterwards is a new page with no `lastDialMode`, so it draws the version-stamp default, which can name another Mode.
- **A Mode saved by a newer build (#1840 item 13).** `storedDialMode` reads a value this build does not know as no Mode. The action falls back to the remembered Mode, and the PI draws the stamp default. It gets worse: `irdHideMovedOptions` compares the stored value, which matches no option, so it removes the moved Cycle by Car # option even when that is the Mode the dial turns in.

The PI cannot ask. On master the only per-context traffic between the plugin and a PI is the action's settings. A PI's `sendToPlugin` reaches the adapters only for their own commands (`switchToProfile`, `openSettings`, and Ulanzi's markers), never an action. Plugin-to-PI messages exist nowhere in `deck-core` or the adapters.

The PI side is mostly in place already:

- The vendored sdpi-components dispatches an inbound `sendToPropertyInspector` frame to `streamDeckClient.sendToPropertyInspector`. Its own data-source pattern is the same exchange: a `sendToPlugin` request answered by a `sendToPropertyInspector` push.
- The settings-channel router passes every non-global frame through in both directions (`onPiSend`, `onHostMessage`).
- The Ulanzi bridge's `ulanziToElgato` already translates an inbound `{ cmd: "sendToPropertyInspector", payload }`.

What each host offers on the plugin side:

| Host | Plugin to PI | PI to action |
| --- | --- | --- |
| Elgato (`@elgato/streamdeck` 3.0.6) | `streamDeck.ui.sendToPropertyInspector(payload)`, which sends only to the PI the SDK has seen appear (`ui.action`, set by `propertyInspectorDidAppear`; `dist/ui.js:23-31, 98-105`), and drops otherwise | `SingletonAction.onSendToPlugin(ev)`, routed per action by manifest id |
| Mirabox (VSD Craft) | The Elgato v1 frame `{ event: "sendToPropertyInspector", action, context, payload }` over the plugin socket. Not yet observed on the real host | A `sendToPlugin` frame carrying `action` and `context`, which `VSDClient.routeEvent` already routes to per-action handlers |
| Ulanzi (UlanziStudio) | `{ cmd: "sendToPropertyInspector", uuid, key, actionid, payload }`, the frame the bridge already translates. Whether the host relays it from the plugin socket is unmeasured | A `sendToPlugin` frame. `normalizeFrame` drops every payload that is not one of its markers |

Only Camera Controls has the problem. Replay Control's `dial.mode` is a plain schema default (`speed`) that its PI also draws; it remembers nothing.

This lands after #1824, whose spec (`2026-11-30-issue-1824-ended-appearance-writes.md`) adds `hasAppearanceEnded` to the arrival token, the `arrivalEventFields(arrival)` helper, a fourteenth contract scenario and two reference adapters. This spec builds on those and names where the two changes touch the same lines.

## Decision

### 1. The PI asks; the plugin answers and pushes changes

The PI sends one request once it is listening, and the plugin answers it. After that, the plugin pushes whenever the value it reports changes. Nothing is pushed on the host's "PI appeared" notice.

The reason is a race that no host rules out. The host's appear notice and the PI page's own socket are independent:

- Elgato's `propertyInspectorDidAppear` says the PI became visible, not that its page has subscribed.
- On Ulanzi, the bridge sends the appear marker when its socket connects, before the page's `initialize()` has subscribed to anything.

A message pushed at that moment can reach a page with no listener, and sdpi's event dispatcher does not replay. A request the page sends after it has subscribed cannot arrive too early. That is also sdpi's own pattern, so the PI needs no new transport. The issue's "send on PI appear" is this request.

### 2. Where the channel sits on the deck seam

There are two members, one per direction, both on the per-context types every adapter already builds:

```typescript
interface IDeckActionContext {
  /**
   * Send a JSON object to this context's Property Inspector. Best effort: a host
   * with no route drops it; a host that can tell no PI is open may hold the latest
   * payload until one appears, or drop it. Resolving means handed to the host,
   * held or dropped; no host confirms delivery. Never rejects for a missing route,
   * a closed PI or a closed socket.
   */
  sendToPropertyInspector(payload: Readonly<Record<string, unknown>>): Promise<void>;
}

/** The arrival fields an adapter puts on every event, through `arrivalEventFields` (#1761, #1824). */
interface IDeckArrivalFields {
  readonly isSuperseded?: () => boolean;
  readonly hasAppearanceEnded?: () => boolean;
}

/** A message from this context's Property Inspector. */
interface IDeckSendToPluginEvent extends IDeckArrivalFields {
  action: IDeckActionContext;
  /** The PI's `sendToPlugin` payload, a plain JSON object. */
  message: Readonly<Record<string, unknown>>;
}

interface IDeckActionHandler<T = unknown> {
  onSendToPlugin?(ev: IDeckSendToPluginEvent): Promise<void>;
}
```

**The arrival fields.** `IDeckArrivalFields` is named once and extended by both `IDeckEvent` and `IDeckSendToPluginEvent`. If #1824 has not already named it, this change pulls it out of `IDeckEvent` without changing its shape. A type test holds `ReturnType<typeof arrivalEventFields>` assignable to it, so a member #1824's helper adds reaches both event types or fails to compile. Adapters build the event as `{ action, message, ...arrivalEventFields(arrival) }`, never by naming the fields themselves.

**The `onSendToPlugin` contract.** The handler receives every PI message for its context whose payload is a plain object. The adapter drops any other payload (an array, a string, `null`). It may also deliver the adapter's own commands: Elgato and Mirabox do (`switchToProfile`, `openSettings`), Ulanzi does not. So the handler acts on the messages it knows and ignores everything else, and it relies on neither the presence nor the absence of an adapter command. It is written into the member's JSDoc and into `registerAction`'s.

**Why the send is on `IDeckActionContext`, not `IDeckPlatformAdapter`.** The issue names the adapter. But an action never holds the adapter: every call it makes to the host goes through the context handle the adapter wraps (`setSettings`, `setImage`, `setDialCanvas`). Every place the plugin sends from (the request's handler, a settings event) has that handle. An adapter-level `sendToPropertyInspector(contextId, payload)` would need a new deck-core singleton for `BaseAction` to reach the adapter through, plus a context id the adapter has to look up again. `IDeckPlatformAdapter`'s own list of members does not change. Its `registerAction` contract does (decision 4).

**Why the event carries no settings, unlike `IDeckEvent`.** No host sends settings with a PI message, and building them from a cache would hand the action a stale copy. An action that needs them reads `getContextSettings(contextId)`, the record #1761 keeps newest.

**Naming.** The members use the vocabulary all three hosts share (`sendToPropertyInspector`, `sendToPlugin`), so an adapter author finds the host call each one maps to.

### 3. What each host does

- **Elgato.**
  - The send goes out through `sd.ui.sendToPropertyInspector(payload)` only while `sd.ui.action?.id` is the context.
  - Otherwise the adapter keeps the payload as the **latest undelivered payload for that context**, in a per-adapter `Map` (the context objects are rebuilt per event, so they cannot hold it). Each new payload replaces the held one.
  - An SDK `ui.onDidAppear` for that context sends the held payload and deletes it. The adapter subscribes to it once, beside its existing `ui.onSendToPlugin`.
  - The held payload is deleted at the arrival of the context's `willDisappear`.
  - This is needed because a request can arrive before the SDK's `propertyInspectorDidAppear`. `ui.action` is still unset then, so the answer would otherwise be dropped for good. It also covers a push made while no PI is open: that PI shows the newest value as soon as it appears.
  - `BridgeAction` overrides `onSendToPlugin` and enqueues it (decision 4).
  - The adapter's existing SDK-wide `ui.onSendToPlugin` for `switchToProfile` and `openSettings` stays as it is. Both listeners see every frame.
  - The context built for `willDisappear` gets a no-op send.
- **Mirabox.**
  - `VSDClient.sendToPropertyInspector(action, context, payload)` sends the v1 frame. A closed socket drops it, as `send()` drops every frame.
  - The adapter registers `onActionEvent(uuid, "sendToPlugin", …)` in each `registerAction` and enqueues it. The registration enqueues synchronously and returns without handing the enqueue promise to `routeEvent`, logging a rejection itself. `routeEvent` awaits every per-action handler before it runs the global ones, so a returned promise would hold the `openSettings` handler behind that key's running appearance, up to the 10 s limit. An adapter test holds it: an `openSettings` frame arriving while that key's appear task is pending reaches its listener at once.
  - The global `sendToPlugin` handler behind `onOpenSettingsRequest` is untouched.
  - The disappear stub context gets a no-op send.
- **Ulanzi.**
  - `normalizeFrame` routes any `sendToPlugin` that carries a context and whose payload is a plain object other than the adapter's own markers (the PI-appear, `openUrl` and `openSettings` markers). It becomes an action-routed `sendToPlugin` event with the payload as `message`. This needs no new marker and no app vocabulary in the client.
  - The outbound frame is `{ cmd: "sendToPropertyInspector", uuid, key, actionid, payload }`.
  - Before implementation, the team settles whether UlanziStudio relays that frame from the plugin socket to the PI socket. The SDK simulator's `server/clients.js` comes first; a read-only two-socket probe is used only if that does not settle it, and never with a global-settings write.
  - If the host does not relay it, `UlanziActionContext.sendToPropertyInspector` is a no-op that logs at debug, `normalizeFrame` routes no per-action `sendToPlugin` either (the markers keep their routes), the harness declares `"none"`, and the PI keeps drawing as it does today.
  - The disappear stub context gets a no-op send.
  - No user sees a difference yet either way: the Ulanzi manifest declares no Encoder controllers, so no Camera Controls dial exists there.
- **A host with no route** implements the send as a no-op, never a throw, and declares `piMessages: "none"` to the contract suite (decision 4). `"none"` means no route in either direction: such an adapter also delivers no PI message to an action, since a request it can never answer has no use, and `piSendResolves` holds it to that. The PI then never gets an answer and falls back to its own drawing (decision 7). A required member with a stated no-op keeps the capability in one form, the one `switchToProfile` uses, instead of adding a sixth way to express it to the five the 2026-10-09 architecture review counted.

### 4. PI messages go through the per-context order, and the contract suite holds every adapter to it

`ContextEventOrder` gains the handler kind `"sendToPlugin"`. It is neither exclusive nor input:

- It waits for every earlier exclusive event of its context, so a request that arrives while the dial's appearance is still running is answered from the Mode that appearance recorded.
- It never waits for input, input never waits for it, and it takes no part in the input spacing rule (`startAt >= prev.startAt + …`). That rule protects a press's hold time and has nothing to measure here.
- It is dropped at arrival for a context that is not live, with the same log lines input gets.
- It supersedes nothing and ends no appearance. Its own token turns true on a later lifecycle arrival, like any other.

The kind's rules are written into the header of `context-event-order.ts`, beside the rules for the other kinds.

Every adapter routes a PI message through `order.enqueue(context, "sendToPlugin", task)` inside the host callback, before any await. It builds the event with `arrivalEventFields(arrival)`, as #1597, #1761 and #1824 require for every event. `IDeckPlatformAdapter.registerAction`'s JSDoc names the new kind and the `onSendToPlugin` contract.

**The suite must fail an adapter that skips PI messages.** The changes to the suite:

- **A required harness field, `piMessages: "routed" | "none"`.** An adapter cannot leave it out, so whether it routes PI messages is a statement, never an omission.
- **Two required harness members for the outbound side.** `piSent(context): readonly unknown[]` returns the payloads the fake host delivered to that context's PI, and `showPropertyInspector(context)` is the host's PI-appear: the fake SDK's ui appear on Elgato, a no-op on the socket hosts. Without them a routed adapter whose send does nothing passes every scenario, and the PI just never gets an answer (architect review, 2026-12-08).
- **`ContextEventOrderPayload` gains `message?: Record<string, unknown>`.** `emit("sendToPlugin", context, { message })` delivers one PI message through the adapter's real dispatch: the fake SDK's per-action route on Elgato, and the routed frame on Mirabox and Ulanzi. `ContextEventOrderHostEvent` gains `"sendToPlugin"`.
- **Four new scenarios.**
  - `piMessagesOrdered` (routed only): a PI message arriving while an appearance runs waits for it, and so does one arriving while a `didReceiveSettings` runs; it does not wait behind input, and input does not wait behind it; a delivery check comes first, so a harness whose `emit` reaches nothing fails.
  - `piMessagesDroppedWhenNotLive` (routed only): a message for a never-appeared or a disappeared context, or with a non-object payload, never reaches `onSendToPlugin`; each check follows a delivery check.
  - `piSendResolves` (both modes): on a live context, `ev.action.sendToPropertyInspector({...})` resolves and does not throw, with no PI open. Under `"none"` the scenario also asserts that `onSendToPlugin` is never called while the suite emits every host event the harness lists.
  - `piSendDelivers` (routed only): after `showPropertyInspector`, a probe sent on a live context reaches `piSent(context)` exactly once and unchanged, and never another context's.
- **No separate token scenario.** `sendToPlugin` is added as one more kind to the existing arrival-token scenario (#1761) and to #1824's fourteenth scenario: a PI message's event carries `isSuperseded` and `hasAppearanceEnded`, with the same truth table as input.
- **The reference adapters** in `context-event-order-reference-adapters.test-support.ts` each gain a `sendToPlugin` dispatch that follows their own discipline. The unordered one delivers at arrival, so it fails `piMessagesOrdered`. This includes #1824's `NoAppearanceTokenReferenceAdapter` and `SettingsEndsAppearanceReferenceAdapter`, whose dispatch leaves the token off or passes it as #1824 says.
- **Three new reference adapters.** `NoPiMessageReferenceAdapter` is the ordered reference, declares `piMessages: "routed"` and never calls `onSendToPlugin`. It is pinned to fail `piMessagesOrdered` and `piMessagesDroppedWhenNotLive` (their delivery checks) and nothing else. `NoPiSendReferenceAdapter` routes inbound messages as the ordered reference does but sends nothing, and is pinned to fail exactly `piSendDelivers`. `PiBehindAppearOnlyReferenceAdapter` orders a PI message behind an appearance only, never behind a settings change, and is pinned to fail `piMessagesOrdered`.
- **The pinned matrix and the scenario count.** `context-event-order-scenarios.test.ts` and the "thirteen since #1761" line in deck-core's `CLAUDE.md` are edited by both #1824 (fourteen) and this change (eighteen, with three more reference adapters). Whichever lands second rebases onto the other's rows. #1824 lands first, so this change adds its four columns and three rows onto #1824's table.

`withPressSounds`, `withWindowFocus` and `@iracedeck/usage-data`'s `withUsageCounting` are typed against every `IDeckActionHandler` member, so none compiles until it forwards `onSendToPlugin`. All three forward it unchanged, outside any focus scope, with no press sound, no count and no `ensureKnown`: a PI message is not a press. `with-usage-counting.test.ts`'s forwarding test covers the new member. `iracing-actions/src/shared/dial-funnel.test-support.test.ts` builds whole `IDeckActionContext` literals (`fakeDial` and one more), which gain a no-op `sendToPropertyInspector`. The shared fake base `ContextSettingsActionBase` (`iracing-actions/src/shared/context-settings-action.test-support.ts`), which `action-tests.md` names as the base that does it all, gains `onSendToPlugin`, `publishEffectiveSettings` and the `effectiveSettings` hook backed by the real `EffectiveSettingsChannel`, and calls `appear` / `disappear` from its lifecycle members.

### 5. The message: effective settings, versioned like the camera catalog view

The shapes live in `@iracedeck/app-constants` (`src/effective-settings.ts`), the leaf both the plugin and the PI bundle import, as `CameraCatalogView` does for #1653:

```typescript
export const EFFECTIVE_SETTINGS_REQUEST_EVENT = "effectiveSettingsRequest";
export const EFFECTIVE_SETTINGS_EVENT = "effectiveSettings";
export const EFFECTIVE_SETTINGS_VERSION = 1;

/** PI to plugin, through `sendToPlugin`. */
export interface EffectiveSettingsRequest {
  event: typeof EFFECTIVE_SETTINGS_REQUEST_EVENT;
  version: 1;
}

/** Plugin to PI, through `sendToPropertyInspector`. */
export interface EffectiveSettingsMessage {
  event: typeof EFFECTIVE_SETTINGS_EVENT;
  version: 1;
  /** Setting path, as an sdpi `setting` attribute spells it, to the value the action uses for it. */
  values: Record<string, string | number | boolean>;
}

/** Whether a PI message is a request this build answers. Pure; never throws. */
export function isEffectiveSettingsRequest(message: unknown): boolean;

/** The `values` of a message this build reads, or `null`. Pure; never throws. */
export function parseEffectiveSettingsMessage(payload: unknown): Record<string, string | number | boolean> | null;
```

PI and plugin messages here are told apart by `event`, as every `sendToPlugin` command is. The version follows the camera catalog view's precedent: `version: 1`, and a reader refuses any other version. A refused message renders as if no message came, and the plugin ignores a request whose version it does not know.

**Forward compatibility.** Adding a setting path or a top-level field is not a version change. `version` changes only for a breaking change: a field's meaning changes, or a field is removed or renamed. So both readers are lenient:

- `parseEffectiveSettingsMessage` ignores unknown top-level fields. It skips any `values` entry whose value is not a string, a finite number or a boolean, rather than refusing the message. It returns `null` only for a non-object payload, another `event`, another `version`, or a `values` that is not a plain object.
- `isEffectiveSettingsRequest` ignores unknown fields the same way.

The message is generic rather than "the dial's Mode": a map from setting paths to the values the action actually uses, for paths where those can differ from what the stored settings say. Camera Controls reports one path. Another action whose reads can diverge from its store reports its own paths with no new message or transport. Values are JSON primitives only, because a control's `default` attribute is a string.

### 6. Where the plugin decides: a deck-core module, composed into `BaseAction`

The protocol lives in its own deck-core module, `effective-settings-channel.ts`. Its class `EffectiveSettingsChannel` is composed into `BaseAction` the way `ContextSettings` is. It and its `EffectiveSettingsReader` type are exported on `./testing` only, so a test that mocks the base can back it with the real one (`action-tests.md`); the main barrel carries `EffectiveSettingsValues` and `EffectiveSettingsPublishEvent`. A public class would invite an action to build a second channel, whose "last sent" `BaseAction`'s appear and disappear never reset; `ContextSettings` is kept to `./testing` for the same reason (architect review, 2026-12-08). It is constructed with the action's logger and a reader, `(contextId) => values`, and it owns all of the following:

- **The version check and the answer.** `handle(ev: IDeckSendToPluginEvent)` answers a message `isEffectiveSettingsRequest` accepts with `{ event: EFFECTIVE_SETTINGS_EVENT, version: 1, values }` through `ev.action.sendToPropertyInspector`, and ignores every other message. It sends no answer when `ev.hasAppearanceEnded?.()` is true: the PI that asked belongs to an appearance that has ended. A request queued behind an exclusive task can run after its context's `willDisappear` has arrived, which is where Elgato drops the held payload, so an answer then would be held for the next appearance with the ended one's values (second read, 2026-12-08). The current appearance's PI asks for itself, and the push at the end of `onWillAppear` reaches a PI that stayed open. So nothing is sent from an ended appearance, by `handle` or by `publish`. A live appearance's request is always answered, and the answer becomes the context's "last sent", so a reopened PI always gets one.
- **The change check and the push.** `publish(ev)` takes the event of the handler that may have changed the value. It skips when `ev.hasAppearanceEnded?.()` is true: the PI belongs to the context's current appearance, which pushes for itself. Otherwise it sends when the values' JSON differs from the context's last sent.
- **"Last sent" per context.** `appear(contextId)` resets it and `disappear(contextId)` drops it.
- **Failures.** A rejected send is logged at debug and never thrown. A host that confirms nothing cannot make a missed push an error.
- **The debug lines:** `Answered effective settings for <context>` and `Pushed effective settings to <context>`, values included. The plugin log is the one place a support thread can see the channel work.

`BaseAction` keeps only the hook and one-line delegations:

- `protected effectiveSettings(contextId: string): Record<string, string | number | boolean>` returns `{}` by default. An action overrides it to report what it uses, read from its own per-context state and `getContextSettings(contextId)`. It must be pure, like an `updateSettings` updater.
- `onSendToPlugin(ev)` returns `this.effectiveSettingsChannel.handle(ev)`. A subclass that ever needs a PI message of its own overrides it, calling `super` first.
- `protected publishEffectiveSettings(ev)` returns `this.effectiveSettingsChannel.publish(ev)`.
- `onWillAppear` and `onWillDisappear` each gain one call, to `appear` and `disappear` respectively.

Camera Controls overrides `effectiveSettings` to return `{ "dial.mode": readDialMode(getContextSettings(id), dialModes.get(id)) }` for a context it holds a dial Mode for, and `{}` for a key. It calls `publishEffectiveSettings(ev)` at the end of the dial branches of `onWillAppear` and `onDidReceiveSettings`, the only two places `dialModes` or the stored Mode change. Rule 13's "super first" is unaffected, since the push draws nothing.

### 7. How the dial PI renders it

`pi-components` gains `window.irdEffectiveSettings(onValues)` (`src/components/effective-settings.ts`). `pi-components.js` installs it on load, as it does `irdPoll` and `irdHideMovedOptions`.

- It subscribes to `streamDeckClient.sendToPropertyInspector` first. Once `getConnectionInfo()` resolves, it sends one `EffectiveSettingsRequest` through `sdpi-client.ts`'s `sendToPlugin`.
- It calls `onValues(values)` for every message `parseEffectiveSettingsMessage` accepts (the answer and each later push) and ignores everything else.
- It is a no-op without an sdpi client, and in the settings window (`inSettingsWindow()`), whose page belongs to no action.
- It never retries a request. A host with no route never answers, and the PI keeps drawing as it does today.
- It saves nothing; it only reports.

`camera-focus.ejs` feeds the reported `dial.mode`, once known, into `drawnDialDefault`. The order of precedence is:

1. A stored Mode the select has an option for (as today, the select shows it).
2. The Mode the plugin reports.
3. The legacy `"car"` reading.
4. The PI's own `lastDialMode`.
5. The version-stamp default.

It sets only the select's `default` attribute, as today, and never its value or the settings. A user's pick in the PI is stored, reaches the plugin as a settings event, and comes back as a push naming the same Mode. The PI's own copies of `defaultDialMode` and `storedDialMode` stay as the fallback for a host that does not answer, and `camera-focus-pi.test.ts` keeps holding them to the action's.

`irdHideMovedOptions` (`hide-moved-options.ts`) changes in one way: a stored value that matches no option of the select, after aliases, reads as the select's `default` attribute, which is how the vendored `sdpi-select` draws it. So a dial storing a newer build's Mode, whose plugin reports Cycle by Car #, keeps the Cycle by Car # option. That closes #1840 item 13 together with item 14, since both need only that the PI draws what the plugin reports.

### 8. Architecture page

Three changes to `packages/website/src/content/docs/docs/development/architecture.md`:

- **SEAM 2 bullet.** Describe the per-context PI channel the seam now carries:
  - `IDeckActionContext.sendToPropertyInspector` out and `IDeckActionHandler.onSendToPlugin` in, ordered as the `sendToPlugin` kind;
  - the contract suite holds every adapter to it through `piMessages`;
  - what each host does, including a host without a route, which declares `"none"`, implements a no-op, and leaves the PI drawing from the settings alone.
- **The settings path diagram.** Add an edge `host --> pi` labelled `sendToPropertyInspector — effective settings`, beside the existing `pi --> host` edge whose label already names `sendToPlugin`. Add a sentence: per-action PI messages travel over the host socket and bypass the loopback channel, because they address one action, not the plugin's global settings.
- **Leaks.** Elgato can address only the PI the SDK has seen appear. So the Elgato adapter holds the latest payload until that PI appears, and the PI asks instead of waiting to be told.

## Alternatives rejected

- **Re-persist the remembered Mode when a settings event drops it.** This would cure the display by curing the store, but it reopens what #1806 closed on purpose: a write from a settings event can land an older Mode after a newer one when events overlap. A write the plugin was not asked for is also the class of write #1761, #1794 and #1824 are retiring. The display is the defect; the remembered Mode is correct.
- **Push on the host's PI-appear notice.** This is the race described in decision 1, and it exists on every host.
- **Pass the context through `IDeckPlatformAdapter.onPropertyInspectorDidAppear`.** Same race, and it changes a member whose current consumers need no context.
- **Publish through a run-scoped global setting** (the `_warnings` / `_cameraCatalog` route). The state is per action context, not plugin-wide. Every PI would receive every dial's state on every change, and the global path rides the loopback channel, which a PI that fell back to the host copy does not have.
- **A dedicated "dial Mode" message.** It would fit one action. The effective-settings map costs no more and serves the next action whose reads can diverge from its store.
- **A Ulanzi marker per PI message.** It would put app vocabulary into the client and need a client change for every new per-action message. Routing every non-marker object payload costs nothing and matches what Elgato and Mirabox already do.
- **The protocol inside `BaseAction`.** It would grow a class that already carries the key and dial funnels and the settings record. A module of its own is testable alone and keeps `BaseAction` to the hook and delegations.
- **The send on `IDeckPlatformAdapter`.** See decision 2.

## Contracts that change

All of these are reviewed at `xhigh` (`code-review.md`: `IDeckPlatformAdapter` and the seam's types are published contracts):

- `IDeckActionContext` gains `sendToPropertyInspector` (required). `IDeckActionHandler` gains `onSendToPlugin?`, with the contract in decision 2. `IDeckSendToPluginEvent` is new, and so is `IDeckArrivalFields`, if #1824 has not named it.
- `ContextEventOrder` gains the `sendToPlugin` kind. With it grow `IDeckPlatformAdapter.registerAction`'s ordering contract, `CONTEXT_EVENT_ORDER_SCENARIOS` (four new scenarios, plus the kind in two existing ones), the harness (`piMessages`, `piSent` and `showPropertyInspector`, all required), `ContextEventOrderPayload` (`message`) and `ContextEventOrderHostEvent`.
- A new PI-plugin message contract in `@iracedeck/app-constants`: `EffectiveSettingsRequest` and `EffectiveSettingsMessage`, version 1, under the forward-compatibility rule in decision 5.
- Ulanzi's `normalizeFrame` routes every non-marker object `sendToPlugin` to its action.

No persisted setting, schema, action UUID or manifest entry changes.

## Affected artifacts

- **`deck-core`:**
  - `types.ts`, `context-event-order.ts` (the kind, with its rules in the file header), and the new `effective-settings-channel.ts` with its test;
  - `base-action.ts` (the hook and the delegations), `press-sounds.ts`, `window-focus-wrapper.ts`;
  - `testing.ts` (the channel, the suite, the harness types), `context-event-order-scenarios.ts`, the reference adapters and their pinned matrix.
  - `CLAUDE.md` gets **pointers to this spec only**. It stands at 60,941 characters of the 64,000 cap (`scripts/claude-on-demand-load.test.mjs:36`), and #1824 adds to it as well. So: one line under *Platform Abstraction* naming the two members and the event; one under *Base Classes* naming the hook, the channel module and this spec; and the suite paragraph's count and reference list edited in place. The kind's rules live in the `context-event-order.ts` header.
- **The adapters:**
  - `deck-adapter-elgato`: the context member, the held-payload map, the `ui.onDidAppear` flush and the drop at disappear, the `BridgeAction` route, the disappear context's no-op;
  - `deck-adapter-mirabox` (`vsd-client.ts`, `adapter.ts`): the frame, the per-action route, the disappear stub context's no-op;
  - `deck-adapter-ulanzi` (`ulanzi-client.ts`, `adapter.ts`): the generic route in `normalizeFrame`, the frame or the no-op, the disappear stub context's no-op;
  - each adapter's contract-suite harness gains `piMessages`;
  - each adapter's `CLAUDE.md` gets a short entry, and Ulanzi's frame table gains a row for a per-action `sendToPlugin` plus the probe's answer.
- **`app-constants`:** `effective-settings.ts`, exported from the barrel, and its `CLAUDE.md`.
- **`usage-data`:** `with-usage-counting.ts` forwards `onSendToPlugin`, and its forwarding test covers it.
- **`pi-components`:** `effective-settings.ts` and its install, and `hide-moved-options.ts`.
- **`iracing-actions`:** `camera-controls.ts` and `camera-focus/camera-focus.ejs`; the test supports `context-settings-action.test-support.ts` and `dial-funnel.test-support.test.ts` (decision 4). Replay Control's PI needs no change.
- **Rules:**
  - `stream-deck-actions.md`: an action whose reads can diverge from its stored settings reports them through `effectiveSettings`; the `irdEffectiveSettings` helper goes beside `irdHideMovedOptions`.
  - `settings-window.md` rule 7 is rewritten: only a command the **adapter** answers (such as `openSettings`) needs a marker in Ulanzi's `normalizeFrame`. A per-action PI message needs none, since every non-marker object payload with a context reaches its action as `sendToPlugin`. The same sentence in `deck-adapter-ulanzi/CLAUDE.md` changes with it.
  - `action-tests.md`: a mocked base that exposes `publishEffectiveSettings` or `onSendToPlugin` backs them with the real `EffectiveSettingsChannel` from `@iracedeck/deck-core/testing`.
  - `encoders-and-touchscreen.md`: the Camera Controls dial line.
- **The Architecture page** (decision 8).
- **A changelog fragment,** `changelog.d/1864-dial-pi-shows-used-mode.md`, Improvements, weight 40: "**Camera Controls** dials: the settings panel now always shows the Mode the dial is turning in, even after the stored Mode was lost or was saved by a newer version."

## The epic and its Work Items

Niklas split #1864 into an epic on 2026-12-07 (#1920's rules), because it crosses the deck seam and the PI and gives one thing to test by hand only once a consumer exists. Users get a Camera Controls dial PI that shows the Mode the dial turns in; we get a per-context PI channel any later action can opt into.

| Work Item | Kind | What it carries |
| --- | --- | --- |
| 1. The per-context PI channel | Groundwork, `qa`-verified, no fragment, reviewed at `xhigh` | Decisions 1 to 5; decision 6 except its Camera Controls paragraph; decision 7's `irdEffectiveSettings` helper and its install; decision 8; the Ulanzi relay answer; `withUsageCounting` and the two test supports (decision 4); the `CLAUDE.md` pointers, `settings-window.md` rule 7, `action-tests.md`, and `stream-deck-actions.md`'s `effectiveSettings` convention and `irdEffectiveSettings` entry |
| 2. Camera Controls opts in | Complete slice, Niklas's hand test, the feature's fragment | Decision 6's Camera Controls paragraph; decision 7's `camera-focus.ejs` precedence and the `irdHideMovedOptions` change; `encoders-and-touchscreen.md`'s Camera Controls line; the fragment. No website page changes: the Camera Focus page describes the Modes and the moved ones, not how the PI draws a Mode the store lost, and the fragment carries the change |

**The interface between them** is what Work Item 1 merges and Work Item 2 only consumes: `BaseAction`'s `effectiveSettings(contextId)` hook (returning `{}` by default) and `publishEffectiveSettings(ev)`; the `EffectiveSettingsChannel` on `@iracedeck/deck-core/testing`; the extended `ContextSettingsActionBase` that Camera Controls' tests run on; and `window.irdEffectiveSettings(onValues)` in `pi-components`. Work Item 1 changes no action and no PI page, so nothing a user sees changes when it merges, and no flag is needed.

**Order.** Work Item 1 first; Work Item 2 starts once it has merged. Work Item 2 makes the feature visible and writes its one changelog line. Its hand test is the one in *Testing* below. Mirabox's relay can only be learned there, since agents have no VSD Craft. If VSD Craft does not relay, Work Item 2's branch makes the Mirabox route `"none"` in both directions (decision 3): `deck-adapter-mirabox/src/adapter.ts` and its harness, the Mirabox `CLAUDE.md` entry and the Architecture page's per-host text, which Work Item 1 wrote as routed, and its Goal and fragment narrowed to Stream Deck. That branch is then reviewed at `xhigh`, since it changes an adapter's side of a published contract.

## Out of scope

- Writing the remembered Mode back to the host (see the alternatives).
- Replay Control, which remembers no Mode, and every other action. The channel lets one opt in later, each in its own change.
- Ulanzi dials. The Ulanzi side is built and unit-tested, but the manifest stays Keypad-only (#786), so nothing there reaches a user.
- Tracking which PIs are open on Mirabox and Ulanzi. Only Elgato's SDK needs it, and it already does it.
- Delivery confirmation, retries, or any request other than effective settings.
- The settings window. Its page belongs to no action, and its commands keep their own route.
- `onPropertyInspectorDidAppear`'s signature and its audio-device consumer.
- #1840's other deferred items (6 to 12 and 15 to 19). Items 13 and 14 are this change.

## Testing

**Suites.**

- **`deck-core`:**
  - `context-event-order.test.ts`: the `sendToPlugin` kind waits for a running exclusive event and never for input; input never waits for it; it is outside the spacing rule; it is dropped for a context that is not live; it supersedes nothing and ends no appearance; and its token behaves as above.
  - `context-event-order-scenarios.test.ts`:
    - the four new scenarios and the kind added to the #1761 and #1824 token scenarios run against every reference adapter, with the pinned matrix updated;
    - `NoPiMessageReferenceAdapter` fails exactly `piMessagesOrdered` and `piMessagesDroppedWhenNotLive`;
    - `NoPiSendReferenceAdapter` fails exactly `piSendDelivers`;
    - the unordered reference fails `piMessagesOrdered`;
    - the ordered reference passes all;
    - a `"none"` harness over an ordered reference passes `piSendResolves` and is never offered the routed scenarios.
  - `effective-settings-channel.test.ts`:
    - a request is answered with the reader's values, and anything else (another event, another version, a non-object) is ignored;
    - a live appearance's request is always answered, even when unchanged;
    - a request whose `hasAppearanceEnded` reads true gets no answer;
    - `publish` sends once per changed value, never twice for the same JSON, and nothing when `hasAppearanceEnded` reads true;
    - `appear` resets "last sent" and `disappear` drops it;
    - a rejected send is logged and not thrown;
    - an empty reader answers `values: {}`.
  - `base-action.test.ts`: the delegations reach the channel, and `onWillAppear` / `onWillDisappear` call `appear` / `disappear`.
  - A type test: `ReturnType<typeof arrivalEventFields>` is assignable to `IDeckArrivalFields`.
  - The two wrapper tests: `onSendToPlugin` is forwarded with no focus and no sound.
- **Each adapter:**
  - The updated contract suite runs through its real dispatch with `piMessages: "routed"`.
  - The send's frame shape:
    - Elgato, through the fake SDK: it sends while `ui.action` is the context; holds the latest payload otherwise; flushes on that context's `ui.onDidAppear` and not on another context's; drops the held payload at the context's `willDisappear`; and a request arriving before `propertyInspectorDidAppear` is answered once the PI appears.
    - Mirabox: it sends the v1 frame.
    - Ulanzi: it sends the `cmd` frame, or is a no-op, as the probe decides.
  - The disappear contexts' send is a no-op.
  - Ulanzi's `normalizeFrame` routes a context-carrying object payload to its action, keeps routing the three markers to their global events, and drops a non-object payload.
- **`app-constants`:**
  - `parseEffectiveSettingsMessage` accepts a version-1 message;
  - it ignores unknown top-level fields and skips non-primitive entries, keeping the rest;
  - it refuses another event, another version, a non-object `values` and a non-object payload, without throwing;
  - `isEffectiveSettingsRequest` ignores unknown fields.
- **`pi-components`:**
  - The PI listener test, `effective-settings.test.ts`: the helper subscribes before it requests; sends exactly one request after the connection info resolves; delivers the answer and each push; ignores other events, other versions and malformed payloads; and does nothing without a client or in the settings window.
  - `hide-moved-options.test.ts`: a stored value with no option reads as the `default` attribute.
  - `ulanzi-bridge/translate.test.ts` already covers the inbound frame.
- **`iracing-actions`:**
  - The Camera Controls test, over the real `EffectiveSettingsChannel`:
    - a request on a dial whose settings dropped `dial.mode` is answered with the remembered Mode, not the stamp default;
    - a key gets `{}`;
    - a settings event that changes the stored Mode pushes once;
    - a Mode saved by a newer build reports the remembered Mode.
  - `camera-focus-pi.test.ts` checks `drawnDialDefault`'s new precedence.
- **The Ulanzi relay question.** The `qa` agent answers it before the Ulanzi send is written:
  - read the simulator's relay code first, and probe only if that does not settle it;
  - the probe is read-only, and runs with the installed iRaceDeck Ulanzi plugin stopped, so its main-service socket cannot collide with the plugin's;
  - the answer is recorded in the Ulanzi adapter's `CLAUDE.md`.

**Niklas's hand test**, with debug logging on.

**Elgato, Stream Deck +.**

1. Set a Camera Controls dial to Cycle Driving Camera and close its PI.
2. Reopen the PI. It shows Cycle Driving Camera, and the log has `Answered effective settings`.
3. Drop the stored Mode. In the PI's DevTools (developer mode), call `SDPIComponents.streamDeckClient.setSettings` with the dial's settings minus `dial.mode`. The `qa` agent supplies the exact line.
4. Close and reopen the PI. Before this change it showed Cycle Camera; now it shows Cycle Driving Camera, and the dial still cycles the driving cameras.
5. Pick Cycle Camera in the PI. The dial follows, and a `Pushed effective settings` line names it.
6. Open a Camera Controls key's PI. It behaves exactly as before.

**Mirabox, Stream Dock knob.**

1. Repeat Elgato steps 1, 2, 5 and 6.
2. Repeat steps 3 and 4 if VSD Craft offers PI DevTools. If it does not, the `Answered` line and the PI showing the dial's Mode are the check.
3. If the log has `Answered` but the PI shows no answer, VSD Craft does not relay `sendToPropertyInspector`. Report that to the PO; the Mirabox send then becomes a stated no-op and its harness declares `"none"`.

**Ulanzi.** Nothing to test by hand: there is no device and no dial is declared. The relay answer and the suites cover it.
