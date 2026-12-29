---
title: Architecture
description: How data and control flow through iRaceDeck — from iRacing telemetry to the Stream Deck, Mirabox, and Ulanzi plugins.
---

iRaceDeck is shaped like an **hourglass**. Many possible sims funnel *in* through one narrow seam, pass through a single shared "brain," then fan *out* through a second narrow seam to many devices. Those two seams — the **event bus** (inbound) and the **`IDeckPlatformAdapter`** (outbound) — are the whole architecture in a sentence: add a sim by writing one new translator, add a device by writing one new adapter, and the shared code between the two seams stays as it is. A new device still ships as a plugin of its own, and what that takes besides the adapter is listed under SEAM 2 below. A third, smaller seam sits beside the bus: the **sim connection**, the little the deck layer itself needs from a sim (is it connected, which flags are out, how to resolve a title template), so a second sim also brings its own small deck-layer package. A fourth, the **sim contract**, is new (#714): the neutral state a key shows and the commands it sends. The actions move onto it one group at a time, and one has so far. How far the hourglass holds today is the subject of the last section.

This page is the visual companion to the [Tech Stack](/docs/development/tech-stack/) page (which lists what each package *is*). Here we show how they *fit and flow*.

## The big picture

```mermaid
flowchart TB
  ir["iRacing sim"]:::ext
  future["future sims<br/>(AC, rF2, ...)"]:::ghost
  futureTrans["future translator<br/>(sim-events-...)"]:::ghost
  futureDeck["future deck layer<br/>(deck-...)"]:::ghost
  sdk["iracing-sdk"]:::sim
  trans["sim-events-iracing<br/>(translator)"]:::sim
  bus(["event-bus<br/>SEAM 1 — semantic events"]):::seam
  deckir["deck-iracing<br/>(iRacing side of the deck layer)"]:::sim
  simconn(["SimConnection<br/>SEAM 3 — sim connection"]):::seam
  contract(["sim-contract<br/>SEAM 4 — neutral state + commands"]):::seam
  actions["iracing-actions<br/>(icons + buttons)"]:::core
  re["audio-scenarios<br/>(Race Engineer)"]:::audio
  adapter(["IDeckPlatformAdapter<br/>SEAM 2 — device boundary"]):::seam
  elg["Elgato adapter"]:::adp
  mir["Mirabox adapter"]:::adp
  ula["Ulanzi adapter"]:::adp
  deck["Stream Deck / Mirabox / Ulanzi hardware"]:::ext
  spk["audio output"]:::ext

  ir --> sdk
  sdk --> trans
  trans --> bus
  sdk --> deckir
  deckir --> simconn
  simconn -->|"connected · flags · title templates"| actions
  trans -->|"state"| contract
  contract <-->|"state in · commands out"| actions
  contract -->|"commands"| deckir
  deckir <-.->|"telemetry reads · commands (leak)"| actions
  future -.-> futureTrans
  futureTrans -.-> bus
  future -.-> futureDeck
  futureDeck -.-> simconn
  futureTrans -.-> contract
  contract -.-> futureDeck
  actions -->|"key-press readout"| bus
  bus --> re
  actions --> adapter
  adapter --> elg
  adapter --> mir
  adapter --> ula
  elg --> deck
  mir --> deck
  ula --> deck
  re --> spk

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef ghost fill:#33404d,color:#c5ccd3,stroke:#5a6573,stroke-dasharray:4 3;
  classDef sim fill:#d9822b,color:#fff,stroke:#9c5e1f;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
  classDef audio fill:#2e9e5b,color:#fff,stroke:#1f6e40;
  classDef adp fill:#16a085,color:#fff,stroke:#0e6f5c;
```

Arrows show **runtime flow**. The purple stadium nodes are the abstraction seams; they're styled the same way in every diagram below so you can anchor on them. The dashed nodes are hypothetical — they show where a second sim would plug in: a translator onto the bus and the neutral state, and a deck layer behind the sim connection and the commands. The dashed arrow between `deck-iracing` and the actions is not a seam but a leak, drawn so it can't be missed (see *Seams & where the abstraction leaks*).

Three things to notice. First, only `iracing-actions` flows down to the device seam — the **Race Engineer** (`audio-scenarios`) is a sibling consumer whose output goes to your speakers, never through the deck. Second, the sim reaches the two consumers by different roads: the Race Engineer hears semantic events through the bus (SEAM 1), while the keys' shared behaviour — the disconnected look (a dim layer and a badge over every key that needs the sim, once it has been gone for the sim's delay), the flag overlay, live title templates — comes through the sim connection (SEAM 3), and an action that has moved to the sim contract (SEAM 4, #714) shows and sends everything through that. The two are all `deck-core` knows about a simulator (#1351). Third, no action subscribes to the bus today, and many still read iRacing telemetry and send iRacing commands directly through `deck-iracing`: everything above the two sim seams is sim-specific, and everything below them is sim-agnostic only in part (see the *Seams & where the abstraction leaks* section below).

The arrow from `iracing-actions` back into the bus is the one event the deck layer publishes: a Session Info key press that asks the Race Engineer to read the value it shows out. Its payload is already in the driver's display unit, so it is as sim-agnostic as the translator's events.

## Inbound: telemetry → semantic events

The **translator**, `sim-events-iracing`, is where iRacing telemetry becomes events. It subscribes to the SDK controller's ticks, diffs each snapshot against the previous one, and publishes **semantic events** onto the bus — events named for what they *mean* in racing terms (`flag.yellow.raised`, `lap.completed`) rather than for the raw telemetry they were derived from, each fired once on the meaningful change. The bus envelope carries telemetry as a generic field — it imports no SDK — which is what makes it reusable for a future `sim-events-<sim>`.

```mermaid
flowchart TB
  ir["iRacing sim"]:::ext
  mem["shared memory"]:::ext
  sdk["iracing-sdk<br/>sdkController"]:::sim
  trans["sim-events-iracing<br/>translator"]:::sim
  bus(["event-bus<br/>SEAM 1"]):::seam
  p["plugin-runtime<br/>replay record"]:::core
  re["audio-scenarios"]:::audio

  ir --> mem
  mem -->|"polls telemetry"| sdk
  sdk -->|"tick: snapshot"| trans
  trans -->|"diff vs previous → semantic event<br/>(e.g. flag.yellow.raised)"| bus
  bus -->|"subscribe"| p
  bus -->|"subscribe"| re

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#d9822b,color:#fff,stroke:#9c5e1f;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
  classDef audio fill:#2e9e5b,color:#fff,stroke:#1f6e40;
```

A reaction driven by the bus never reads telemetry for its trigger: it subscribes to an event the translator derived, the way the Race Engineer hears `flag.yellow.raised`. The translator is not the only reader of iRacing telemetry, though. No action subscribes to the bus today: a key's flag overlay asks `deck-core`'s sim connection for the active flags on each tick, and many actions read telemetry and session info directly through `deck-iracing`'s `SimIRacingAction`. An action that has moved to the sim contract (#714) reads neither: it gets the neutral state, which the translator fills after each tick. Part of the Race Engineer catalog also reads the raw snapshot, through the `getLatestTelemetry` read it is handed (see *Startup: one composition root* below). Both direct reads are listed under *Seams & where the abstraction leaks* below.

## What the event bus provides

`event-bus` is the contract every consumer codes against. It gives them three things:

- **A typed, sim-agnostic event catalog** — the vocabulary of things that can happen (`flag.yellow.raised`, an overtake, a laps-of-fuel-left crossing, a pit-lane transition). It's a plain pub/sub package that imports no simulator SDK, so the vocabulary stays the same no matter which sim feeds it.
- **Decoupled fan-out** — publishers and subscribers never reference each other. The translator publishes nearly everything; since #466 one deck action does too — pressing a Session Info key publishes `telemetryReadout.requested` with the value the key shows, for the Race Engineer to speak. The Race Engineer and — for the replay lap record — the plugin itself each subscribe independently; no action subscribes today. You can add a consumer without touching the producer, and — in principle — swap the producer without touching the consumers.
- **A generic telemetry snapshot on the envelope** — alongside the semantic payload, each event carries the latest raw telemetry in a generic field. This is the sim-specific escape hatch: the Race Engineer's radar and spotter engines read it (through their injected `getLatestTelemetry` read) because their job needs the full per-car picture, not a single event. It is also the part of this seam that is **not** sim-agnostic yet — see the leaks below.

The catalog spans around 60 events grouped into families — pit lane and stops, flags, start lights, rolling start, pit service, tires, car control, pit limiter, incidents and off-tracks, overtakes and position changes, laps, fuel, proximity radar, track wetness, damage, session lifecycle, sim state (`sim.pauseChanged`, `sim.liveViewChanged`), and the replay record (lap starts, lap times, greens, session starts and incidents). Payloads range from empty (pure transitions like `pitLane.entered`) to rich records:

```text
flag.yellow.raised          → { scope: "local" | "full" }
fuel.lapsLeft.crossed       → { count: number, lapsLeft: number }
overtake.completed          → { position, previousPosition, gapBehindMeters?, isLeader, … }
```

The sim-state family (#1759) describes the screen rather than the race, so every audio owner can stop on it without knowing iRacing. `sim.pauseChanged` is not a tick diff: the SDK controller decides the pause on its own poll timer (the sim's clock standing still for half a second while the live car view is on screen, which a translator that only runs on ticks could not measure; out of it a stall, such as the garage view's load, is never a pause) and the translator republishes it from a listener. `sim.liveViewChanged` is published on the translator's replay-guard edges, when the live view of the driver's car leaves the screen (a replay, the garage) and when it returns; the leave comes first in its tick, before every other event of it, so a line that tick's session change or start countdown fires is queued after the Race Engineer has dropped what was waiting. The Race Engineer drops what was waiting on either (finished results survive a live-view exit), and on a pause each audio engine also stops its own channel.

The canonical, always-current list — every event name and its exact payload — is the `SimEventMap` type in [`event-bus/src/event-catalog.ts`](https://github.com/iracedeck/iracedeck/blob/master/packages/event-bus/src/event-catalog.ts). This page deliberately doesn't reproduce it: the types are the source of truth, and they change too often to mirror by hand.

## Outbound: reactions to devices, commands to iRacing

There are two outbound paths, and they're easy to conflate. The **render path** turns an event or state change into pixels on a key. The **command path** turns a button press into an action inside iRacing. Both run through `iracing-actions`, but they exit through different doors.

```mermaid
flowchart TB
  evt["event / state change<br/>(from SEAM 1)"]:::seam
  press["button / dial press"]:::ext
  action["iracing-actions<br/>action handler"]:::core
  icon["assembleIcon()<br/>icon-composer"]:::core
  core(["deck-core<br/>IDeckPlatformAdapter — SEAM 2"]):::seam
  dkir["deck-iracing<br/>getCommands()"]:::sim
  elg["Elgato"]:::adp
  mir["Mirabox"]:::adp
  ula["Ulanzi"]:::adp
  dev["device pixels"]:::ext
  ir["iRacing"]:::ext

  evt -->|"render"| action
  action --> icon
  icon --> core
  core --> elg
  core --> mir
  core --> ula
  elg --> dev
  mir --> dev
  ula --> dev

  press -->|"command"| elg
  press -->|"command"| mir
  press -->|"command"| ula
  elg -->|"host event"| core
  mir -->|"host event"| core
  ula -->|"host event"| core
  core -->|"per-context order<br/>(ContextEventOrder)"| action
  action -->|"sendIntent() — neutral command (#714)"| core
  core -->|"SimCommander — SEAM 4"| dkir
  action -->|"getCommands() — SDK broadcast"| dkir
  dkir --> ir
  action -->|"getKeyboard() — native inject"| ir
  action -->|"chat #macro"| ir

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#d9822b,color:#fff,stroke:#9c5e1f;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
  classDef adp fill:#16a085,color:#fff,stroke:#0e6f5c;
```

The render path is fully abstracted: `iracing-actions` hands a finished icon — an SVG data URI — to `deck-core`, and whichever adapter is loaded paints it on the real hardware. The icon crosses SEAM 2 unchanged, still as SVG; inside each adapter's context implementation (`setImage`, Elgato's `setFeedback`, and `setDialCanvas` for a dial's own screen), `deck-core`'s rasterizer service converts it to PNG in-plugin (`@iracedeck/rasterizer`, wrapping `@resvg/resvg-js`, via the render function the plugin injected at startup) and sends the device pixels rather than an SVG string, so every key and dial looks identical regardless of which host's own SVG engine it's running on. Before a key's icon leaves `deck-core`, `BaseAction` sends it through one funnel that adds the looks every key shares, drawn over the finished icon in one pass by `icon-composer`: the disconnected look (#1599) and, since #1813, the deprecation badge in the top-right corner, decided against that key's own settings from `app-constants`' deprecation registry, whose rules `plugin-runtime` hands each action at registration. A dial's own screen gets the same badge from `BaseAction`'s dial funnel (#1670), at a size per dial canvas (`deck-core`'s `CORNER_BADGE_SCALE`), decided against that dial's own settings; the funnel remembers each dial's last frame and re-sends it only when the badge comes or goes. The command path has three mechanisms — the SDK broadcast (`getCommands()`, from `deck-iracing`, since commands are iRacing's vocabulary and not part of `deck-core`) is preferred, native keyboard injection (`getKeyboard()`) covers what the SDK can't, and chat macros cover the rest. An action that has moved to the sim contract (#714) chooses none of them: it sends an intent such as `tractionControl.slot1.increase`, and `deck-iracing`'s route table says how iRacing carries it out. Such an action also doesn't decide when to draw. It declares which few values its key shows and how they are drawn, and `BaseAction` draws again only when one of them, or the key's look, has changed, at most ten times a second. Every press reaches its action through two `deck-core` wrappers first. The outer one, `withWindowFocus` (#1654), brings iRacing to the front as the key's own Focus iRacing window setting says and carries that choice down to the keystrokes the press sends. Inside it, `withPressSounds` (#269) handles the press sounds: the action only declares the shape of its press, one member per surface (`keyPressShape`, `dialPressShape`, `touchPressShape` — a tap, a hold, a press decided at release), and the wrapper decides when it plays the tap or the long-press sound, playing through a player `iracing-actions` injects, so `deck-core` stays audio-free. Innermost, `withSimState` (#714) puts the neutral state on the event, so the action gets the state of the moment its handler runs. Outside them all sits a wrapper that is not `deck-core`'s: `usage-data`'s `withUsageCounting` (#1814), which counts the press for opt-in usage data and forwards it unchanged (see *The usage data path* below). The press reaches those wrappers through its device's adapter, which hands every event of one key or dial to `deck-core`'s `ContextEventOrder` the moment it arrives (#1597): an appear, a disappear and a settings change each wait for everything earlier on that key and hold everything later, while a press or a turn waits only for those, so two presses still run side by side; an event for a key that is not on the device — one that has disappeared, or one the host never appeared — is dropped at arrival, and a second appear for a key already on the device reaches the action as a settings change. A key's setup therefore always finishes before its teardown starts, on every host, and an event that overlaps nothing reaches its action at the same moment as before.

### The settings path (the settings window and the Property Inspectors)

Since #992 there is a third outbound path that has nothing to do with iRacing: the plugin **serves a web page** and the user's browser is a client of the plugin. And since #993 the plugin also **owns the settings themselves**: plugin-global settings live in one JSON file per ecosystem (`SettingsStore` → `%LOCALAPPDATA%\iRaceDeck\Settings\<Stream Deck | Mirabox | Ulanzi>\global-settings.json`), loaded at startup and saved — debounced and atomically — on every change. Both editing surfaces reach it the same way: the settings window and **every Property Inspector** speak the PI protocol to the plugin's own loopback server. The deck host's store is **read once and written once**: read only when there is no file yet, to migrate an existing installation across on the first start after the upgrade; written exactly once per start with a full mirror of the cache plus `_settingsChannel` (the loopback server's port and token), which is the bootstrap a Property Inspector needs to find the plugin. The mirror is a whole object because a deck host's `setGlobalSettings` replaces rather than merges, and it is skipped entirely when the migration read went unanswered — mirroring schema defaults would destroy a copy the plugin never got to see. That copy doubles as the downgrade safety net.

```mermaid
flowchart LR
  pi["Property Inspectors<br/>(sdpi-components<br/>+ pi-settings-bridge / ulanzi-pi-bridge)"]:::ext
  win["Settings window<br/>(browser --app=, same sdpi-components<br/>+ settings-window-bridge)"]:::ext
  srv["settings-window<br/>loopback server<br/>loopback · token · Origin/cookie<br/>(runs for the plugin's lifetime)"]:::core
  upd["app-updates<br/>update-check service"]:::core
  gs["settings<br/>global-settings<br/>(single writer)"]:::core
  boot["plugin-runtime initSettings<br/>store-ready startup block"]:::core
  store["SettingsStore<br/>global-settings.json<br/>(per ecosystem, under LOCALAPPDATA)"]:::core
  core(["IDeckPlatformAdapter — SEAM 2"]):::seam
  host["deck host store"]:::ext
  site["iracedeck.com<br/>changelog.json · voice-catalog.json"]:::ext

  win -->|"PI protocol over ws://127.0.0.1"| srv
  pi -->|"global settings over ws://127.0.0.1, token on the upgrade"| srv
  srv -->|"changed keys only"| gs
  gs -->|"save (debounced, atomic)"| store
  store -->|"load at startup"| gs
  gs -->|"push on any change"| srv
  srv --> win
  srv --> pi
  win -->|"GET /updates/status — is there a newer version?"| srv
  srv -->|"ask for the verdict"| upd
  upd -->|"fetch changelog.json — 1 h cache, opt-out"| site
  host -->|"read ONCE — migration"| core
  core --> gs
  gs -->|"store ready"| boot
  boot -->|"mirror once per start — full object + _settingsChannel"| core
  core --> host
  host -.->|"one bootstrap read — _settingsChannel"| pi
  pi -->|"per-action settings, sendToPlugin, the bootstrap read"| host
  host -->|"sendToPropertyInspector — effective settings"| pi

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
```

The window is the PI framework re-hosted: the same `sdpi-components.js`, `pi-components.js`, and `global-*.ejs` partials, talking to a **fake host** inside the plugin that speaks the global-settings subset of the Elgato PI protocol. Anything the plugin does on the window's behalf — persist its bounds, switch a deck's profile, play an audio preview, reveal the settings file in Explorer — arrives as a `sendToPlugin` command and is validated by `settings-window`'s command handler, which hands each one to a callback the bootstrap injected; SimHub reachability, which a direct fetch from the window's origin could not read (it is cross-origin), is a `GET /simhub/roles` route on the same server. The server, its request guard, the launcher and that handler are the `settings-window` package, moved out of `deck-core` in #1367. The same cross-origin constraint gives the window's What's New tab its one runtime (#1016): the plugin — `app-updates`' update-check service, which the server asks — fetches the changelog artifact the website publishes, keeps only the dated releases newer than the running build, sanitizes their bullets to a four-tag allow-list, and serves the verdict at `GET /updates/status` — cached for an hour, gated on a setting, and silent about every failure, so the compiled-in release notes never depend on it. Besides it, the plugin reaches beyond iRacing and SimHub only for voice packs (the catalog and its downloads, below) and, when the user opts in, for usage data (next section). The page is opened as a chromeless app window in a Chromium browser with a dedicated profile, and closes itself when its socket to the plugin dies. The server is no longer started on demand: it comes up from the plugin's store-ready startup block and stays up, so its address is known before any UI asks for it — and that same block, in `plugin-runtime`'s settings phase rather than the `settings` package's global-settings module, is what mirrors the store, plus the server's `_settingsChannel`, to the deck host for the PIs to bootstrap from — the channel itself is never persisted in the plugin's own file. If the settings file can't be read, the block never runs: no server, no channel.

Property Inspectors reach the same server through a bridge script the build injects ahead of `sdpi-components.js` (`pi-settings-bridge.js` on Elgato and Mirabox, the Ulanzi PI bridge on Ulanzi). Both run one shared state machine: when the PI's host socket opens it makes a single plain `getGlobalSettings` read, takes `_settingsChannel` out of the answer, opens the loopback socket, and from then on global-settings frames go to the plugin and the plugin's pushes go to sdpi — the host's are dropped, because the file is truth. Everything else a PI does (per-action settings, `sendToPlugin`, `openUrl`) still goes to the deck host untouched, and so does what an action sends its own PI (`sendToPropertyInspector`, the effective settings, #1864): per-action PI messages travel over the host socket and bypass the loopback channel, because they address one key's action, not the plugin's global settings. If there is no channel, the socket is refused, or a phase doesn't settle within three seconds, the PI falls back to the host path with a console warning — it keeps displaying and per-action settings keep working, but global-settings edits made there stay in the deck host's copy, which the plugin no longer reads; a later push carrying a channel it hasn't tried switches it over. So the loopback server is the one writer's front door for every surface, and the guard that protects it accepts a valid token whatever the request's `Origin` — Property Inspectors are `file://` or host-served pages — while a token-less request must still match the loopback origin before its `SameSite=Strict` cookie counts. Details, security model, and rules: `.claude/rules/settings-window.md` and `.claude/rules/global-settings.md`.

### The usage data path (opt-in)

Since #1814 there is a fourth outbound path, and it is off unless the user turns it on in the settings window: **usage data**, a pseudonymous daily summary of how the plugin is used and an anonymous note per sim session, sent once a day to iracedeck.com. Three packages carry it. `usage-report` is the wire contract, a `zod`-only leaf both ends validate with, so the plugin and the server cannot disagree about what a valid report is. `usage-data` is the client inside the plugin. `usage-endpoint` is the server: a Cloud Run function that no plugin build contains, deployed by its own workflow.

```mermaid
flowchart LR
  press["key / dial press"]:::ext
  count["usage-data<br/>withUsageCounting<br/>(outermost press wrapper)"]:::core
  acts["iracing-actions<br/>action handler"]:::core
  rec["usage-data<br/>recorder · today's install report"]:::core
  simusage["UsageSim<br/>(built by initSim)"]:::sim
  cap["usage-data<br/>session capture"]:::core
  src["UsageSources<br/>boundary reports · raised banners · callouts heard"]:::core
  svc["usage-data<br/>service: seal · queue · consent · erase"]:::core
  file["usage-data.json<br/>(beside the settings file)"]:::ext
  srv["settings-window<br/>GET /usage/preview"]:::core
  host["iracedeck.com/api/usage/**<br/>Firebase Hosting rewrite"]:::ext
  fn["usage-endpoint<br/>Cloud Run function (EU)<br/>validates with usage-report"]:::core
  bq["BigQuery dataset usage (EU)<br/>install_reports · session_reports · erasures"]:::ext

  press --> count
  count -->|"forwarded unchanged"| acts
  count -->|"count, while opted in"| rec
  simusage --> cap
  cap -->|"session length key"| rec
  cap -->|"anonymous session report"| svc
  src --> rec
  rec -->|"sealed at the UTC day's end"| svc
  svc <-->|"persist · load"| file
  srv -->|"see exactly what's sent"| svc
  svc -->|"one POST a day · erase requests"| host
  host --> fn
  fn -->|"install rows, then session rows apart and shuffled"| bq

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#d9822b,color:#fff,stroke:#9c5e1f;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
```

Every press passes `usage-data`'s `withUsageCounting`, the outermost of the press wrappers, which records synchronously and then forwards the event unchanged, so a counting failure never costs the press; while the user has not opted in, recording is one boolean read. The counts go into today's install report under the length range of the session open at the time, which the session capture holds. The capture reads the sim only through `UsageSim`, a per-reader interface `initSim` builds from the translator (the session descriptor, whether the player's car is on track, and the bus's incidents and pit stops) beside `HostSim` and `SimRuntime`, so `usage-data` imports no sim package; it turns each session into an anonymous report holding what was raced, for a race with its stops and incidents as rough ranges, and never a count of anything the user pressed or heard. Everything else the client counts arrives through `UsageSources`, which `plugin-runtime`'s usage data phase fills without `usage-data` importing the packages it comes from: the error boundaries' reports (`@iracedeck/logger`'s one observer registry), the warning banners raised (`settings`' `onWarningRaised`, and `raisedWarningIds` for those raised before the client listened), and the callouts started on the Voice bus (the scenario engine's observer). At the UTC day's end the day is sealed into an install report, validated with `usage-report`'s schema and queued in `usage-data.json`, written through the same store as the settings file. Once a day, never during a session and never with a retry inside the day, the service posts one envelope to `iracedeck.com/api/usage/report`, a Firebase Hosting rewrite to the function, and every failure is a debug line and nothing else. The settings window shows the user exactly what would be sent and what was sent last, through `GET /usage/preview` on its loopback server.

The two report kinds are kept apart at every step, because a pseudonymous install linked to the tracks and cars of its sessions could be matched against public results: the install report names no track, car or event type, the session report carries no ID and no usage count, the callouts the player's own incidents and pit stops cause are counted in neither, and the function writes the session rows apart from the install rows, shuffled, with no request id, and never stores an address. The endpoint's own on/off switch (`USAGE_INTAKE`) and the erasure of a user's install rows run server side; the design, the BigQuery tables and the maintainer's setup are in the spec, `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md`, and the rules for whoever adds a setting, an action or a warning in `.claude/rules/usage-data.md`.

## The replay record

Since #1162 and #1203 the plugin also keeps a small record of its own for each session it sees: the **replay session store**, the `replay-store` package (in `deck-core` until #1367), one JSON file per `SubSessionID` under `%LOCALAPPDATA%\iRaceDeck\Replay\<Stream Deck | Mirabox | Ulanzi>\`. The file is a set of sections, one per feature and each with its own version: the replay **markers**, the user's own and the ones added at their incidents, the **lap record** — the replay frame at which every car started every lap, and each lap's time — and, since #1354, the **greens** — the frame at which each race went green and the frame of every caution restart — and, since #1426, the **session starts** — the frame at which each session began — and the **incidents** — the frame at which a car's incident count rose. It is what lets a saved replay opened days later find them again, because the `.rpy` reports the same `SubSessionID` as the live session, and a build that does not know a section carries it through every write untouched. It is fed from two directions. A subscriber from `deck-iracing` that the shared bootstrap wires onto the SDK controller opens the store's record whenever the session identity first appears or changes, live or in a replay, and closes it when the SDK disconnects; it knows nothing about what happens inside a session. What happens inside — a car crossing the line, a lap time being posted, the race going green — is `sim-events-iracing`'s to detect like any other sim fact, in its **replay recorder**: since #1468 a second subscriber on the SDK controller beside the translator, with a state and resets of its own, so the record's rules and the Race Engineer's baselines never have to agree. It has one recorder diff per section: replay-laps publishes `replay.lapStarted` and `replay.lapTimed`, replay-greens publishes `replay.greenFlag`, replay-sessions publishes `replay.sessionStarted` and replay-incidents publishes `replay.incident`. The recorder has no replay guard, because a recorder has to see the ticks it may not record from, and its diffs share one module that says which ticks are live enough to record from, so no two sections can disagree about it: a tick in the car for every recorder, and for the session starts, which need only the session's identity, its clock and a frame, also a tick out of the car at the live edge of a live session. The bootstrap's replay phase subscribes to each event and hands it to its section of the store, which drops an event for any session but the open one. For an incident the store answers with the entry it recorded into and its total before and after, and the replay phase adds a marker when the driver's own incident reaches the **Incident markers** level (#1854); the store itself holds no such rule and reads no setting. The actions and the replay engine (below) then read the store synchronously: Replay Markers adds, deletes and walks its markers; Replay Control's Jump to Fastest Lap and Jump to Race Start, which run in the engine, look up the recorded frame, and its Next / Previous Lap and Session step through the recorded lap and session starts, each before it falls back to searching the replay; and after a Next / Previous Incident search the engine compares where the search landed with the recorded incidents, sending nothing. Both read the current replay position through the replay engine's command gate (`readReplayPosition`, over `resolveReplayPosition` in `replay-engine`'s `replay-position-state.ts`), the one place that knows how to turn telemetry into a frame and that also counts a jump still under way as the position. Writes are debounced and atomic like the settings store's, through the same `persisted-file` primitives, with the same synchronous flush on exit; an offline session, which has no `SubSessionID`, is kept in memory only, a corrupt file is moved aside before a fresh one is written, and a file that cannot be read at all is never written over. The folder is per ecosystem because each plugin process holds a whole copy of the session's record and writes it back whole, so two deck hosts running at once on one file would overwrite each other's changes; a merge-on-write was rejected because it would bring back markers the other host had deleted.

```mermaid
flowchart LR
  sdk["iracing-sdk<br/>sdkController"]:::sim
  trans["sim-events-iracing<br/>replay recorder<br/>laps · greens · sessions · incidents"]:::sim
  bus(["event-bus<br/>SEAM 1"]):::seam
  plugin["plugin-runtime<br/>session subscriber + record subscriptions"]:::core
  store["replay-store<br/>replay session store<br/>markers · laps · greens · sessions · incidents"]:::core
  file["session_&lt;SubSessionID&gt;.json<br/>(per ecosystem, under LOCALAPPDATA)"]:::ext
  actions["iracing-actions<br/>Replay Markers · Replay Control"]:::core
  engine["replay-engine<br/>lap presses · record step · incident comparison"]:::sim

  sdk -->|"tick: session identity"| plugin
  sdk -->|"tick: snapshot"| trans
  trans -->|"replay.lapStarted · replay.lapTimed · replay.greenFlag · replay.sessionStarted · replay.incident"| bus
  bus -->|"subscribe"| plugin
  plugin -->|"open / close session · record laps, greens, sessions and incidents · add a marker at an own incident"| store
  store -->|"save (debounced, atomic)"| file
  file -->|"load on session open"| store
  actions -->|"markers"| store
  actions -->|"presses"| engine
  engine -->|"recorded laps, greens, sessions, incidents · a lap start the walk found"| store

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#d9822b,color:#fff,stroke:#9c5e1f;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
```

Driving the replay is the job of a second package, `replay-engine` (#1467), which Replay Control's keys (through `deck-iracing`'s commander) and dial, Replay Markers and the hidden legacy replay actions share. iRacing has one replay, and a replay command sent while a jump is under way ends the jump somewhere else, so the engine keeps each piece of replay state once: the **replay command gate**, the one module that sends a replay command and decides when each may go out; the replay **cursor**, which one long-running driver at a time claims; where the replay is headed; jump playback and the paced search; the one record of the replay **speed**, which every key and the dial show; the one **camera-switch waiter**, which holds a key's or the dial's camera switch until a jump has landed; and the Jump to Fastest Lap and Jump to Race Start presses with their lap walks. Leaving the replay is one event inside the engine that each of these honours, so a lap walk stops rather than running until it gives up. The engine is iRacing's and imports no deck package and no settings: the bootstrap's replay phase hands it the SDK controller, the replay and camera commands, the clock, a logger and the two settings it reads, once, before the actions are registered.

## The track data

Since #1112 the plugin also learns facts about each track that iRacing never states: where the pit lane is. iRacing reports the state each car is in — approaching the pits, on pit road, back on track — but not the lap position at which those states change, and a call that wants to speak *before* a car gets somewhere needs exactly that. The work is split at the sim seam. What is iRacing's stays in `sim-events-iracing`'s live tick: a per-car **edge detector** that watches every car but the pace car for four edges — `approachStart`, `pitRoadStart`, `pitRoadEnd` and `blendEnd`, where the pit exit lane ends — and rejects the ones a tow, a reset or a teleport produces, and the track identity those samples belong to, which names the sim. What is not is `track-data`'s, which imports no sim: the **landmark learner**, which loads a track's landmarks once per identity, folds each accepted sample into a window of recent samples and summarises it, and the model underneath — the window, its wrap-aware circular median, the per-class reference time, the rebuild on a changed track length — kept beside the bundled corner markers but carrying none of their licence, because the translator and the store must fold a sample identically. Each accepted sample is published on the bus as `pitLane.landmarkLearned`. The landmarks are read through the translator, never from the file, so a landmark learned mid-session is usable mid-session; a landmark is published once two samples agree, and a consumer that finds none stays silent rather than estimate one. The first consumer, the Race Engineer's pit-exit traffic call (#1113), lives in the translator itself: its detector reads the learner on the translator instance, times every car on track to `blendEnd` with the landmark's own reference time for that car's class, falling back to the class's reference curve, which the translator also learns live, and then to a time scaled from the class's lap time, and publishes its verdict as `traffic.pitExit`. The second is the pit entry (#2066): `track-data` keeps the player's usual speed around `approachStart` and judges when they slow for the pits, and the translator reads the values and hands the answer to its pit approach step. A consumer outside the translator would read them through a `SimRuntime` member it adds, never a translator getter, so the package exports none. The **track store**, the `track-store` package, persists them: the bootstrap's track store phase subscribes to `pitLane.landmarkLearned` and hands each sample to the store, which writes one JSON file per `TrackID` under `%LOCALAPPDATA%\iRaceDeck\Track Data\<sim>\`, debounced and atomically, with a synchronous flush on exit; and the translator, which does no file IO, is handed the store's reader when it is built and seeds each track's landmarks from it at the first live tick on that track. Learning is live and in the car only: the learner never sees a replay tick, so a replay cannot teach a landmark it would then save as live. Unlike the settings and replay stores, the folder is **not per ecosystem**: a pit lane is a fact about a track, not about which deck is attached, and per-host copies would relearn it on every switch. Two deck hosts running at once may therefore write one file, so every write re-reads the file and merges its sample windows with this process's own samples rather than overwriting them. That is the merge-on-write the replay store rejected, and it is safe here for the reason it was not there: nothing ever removes landmark data except a rebuild after the track changed, and folding is idempotent — a sample already in the window is skipped as a duplicate — so re-folding what another process wrote changes nothing, while a merged replay record would bring back markers the other host had deleted. The file format is frozen, because a later opt-in shared database will upload a projection of it.

The same file holds a second section since #1081: the player's **fuel laps**, up to 20 per car. The translator's fuel tracker publishes each lap fit for an average as `fuel.lapRecorded`, the track store phase hands it to the store, and the tracker's rolling history starts from what is stored for the car and track: at the first live tick, and again after a session change, a restart, a car change or a disconnect. So the fuel average is there before the first lap is complete, and live laps then displace the oldest. The lap model and the merge are `track-data`'s, as the landmarks' are, and the store writes every section through one debounced, merging write. Fuel laps are personal driving data, so they are no part of that later upload.

A third section since #2067 holds the **pit-zone clips**: the cars seen driving through the pit approach zone and back onto the track, which is how a track whose racing line runs through that zone is known at the next visit. The translator names the cars, and `track-data` says what they add up to, both for the running session and, from the stored clips, for the next one; it keeps the clips and never the verdict, so two processes can merge them and the rule can change. Each new one is published as `pitLane.zoneClipped` and handed to the store by the track store phase, and the stored ones are read back once per track and connection. They stay on the computer too.

```mermaid
flowchart LR
  sdk["iracing-sdk<br/>sdkController"]:::sim
  trans["sim-events-iracing<br/>per-car edge detector · track identity<br/>+ track-data's landmark learner<br/>fuel lap tracker<br/>pit-exit traffic detector"]:::sim
  bus(["event-bus<br/>SEAM 1"]):::seam
  plugin["plugin-runtime<br/>track store phase"]:::core
  store["track-store<br/>track store<br/>merge on every write"]:::core
  file["track_&lt;TrackID&gt;.json<br/>(Track Data, a folder per sim, shared by every deck host)"]:::ext
  consumers["consumers<br/>(outside the translator: a SimRuntime member)"]:::audio

  sdk -->|"tick: every car's track surface + pit road (live, in car)"| trans
  trans -->|"pitLane.landmarkLearned · pitLane.zoneClipped · fuel.lapRecorded"| bus
  trans -->|"traffic.pitExit"| bus
  bus -->|"subscribe"| plugin
  plugin -->|"recordSample · recordFuelLap"| store
  store -->|"save (debounced, atomic, merged)"| file
  file -->|"load per track"| store
  store -.->|"seed at the first live tick on a track, per car for fuel"| trans
  trans -->|"published landmarks"| consumers

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#d9822b,color:#fff,stroke:#9c5e1f;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
  classDef audio fill:#2e9e5b,color:#fff,stroke:#1f6e40;
```

## The Race Engineer branch

The Race Engineer is a self-contained subsystem hanging off SEAM 1. It subscribes to the same bus, but instead of drawing icons it picks voice lines and plays them through a native mixer.

Its clips come from two places (#1034). The compiled-in manifest is the **built-in** half, and since #1034 stage 3 that is the walkie-talkie sfx alone: no plugin ships a voice, so **every** voice is an installed pack under `%LOCALAPPDATA%\iRaceDeck\Race Engineer\Voices` — dropped in by hand, or downloaded from the published catalog by `voice-packs`' installer (#1100), which verifies the archive against the hash the catalog states, extracts it under its own entry validation, and swaps it into place so a failure at any step leaves the pack already installed untouched. `default`, the one pack iRaceDeck installs unasked (its other catalog packs, such as `iracedeck-terse`, wait for the user's Install), gets there without anyone pressing anything: `voice-packs`' **voice-pack launch step** runs at every plugin start and, once the settings load has settled (so the catalog's development base-URL override has been read), installs `default` if it is missing and brings it — and every other pack the catalog installed — up to the catalog's digest, retrying on a schedule that tightens while the Race Engineer is switched on. Nothing about it opens a window, and that pack is the one the settings window lists without a Remove button. The pack's install record also decides how its voices are named: every voice of a pack iRaceDeck installed itself (catalog, bundled seed, or the development root) is published to the dropdown as `iRaceDeck: <pack label>` (`iRaceDeck: <pack label>: <voice label>` when that pack ships several voices) and sorted ahead of every sideloaded voice, in `voice-packs`' `voice-labels.ts`, so the Property Inspector renders the list in the order it receives it. Either way `voice-packs` scans that directory, `audio-service` resolves a clip against a list of roots (the plugin's own assets first, then one root per pack), and the scenario engine consumes the union of their manifests. Outside its pack folder a voice is `<pack id>::<voice id>` (#1144), so two packs may each ship a voice with the same bare id: the voice-pack service rewrites each pack's `voice/<voice id>/…` clips to `voice/<pack id>::<voice id>/…` before the engine sees them, and each pack's root is **bound** to its own voices — `audio-service` resolves a `voice/<pack>::<voice>/…` path only inside that pack's root, as the pack's own `voice/<voice>/…` file, and never reaches a bound root through the ordered walk it keeps for everything else (the sfx). Because every voice still arrives in the one `voice/<id>/…` shape, nothing downstream — pool derivation, `{voice}` substitution, validation — knows a second root exists, or that the id carries a pack.

Since #1064 the **words** are the pack's too, not only the recordings. A scenario is split into two artifacts that pair by id. The code keeps the **contract** — the trigger (`when` / `where`), the scheduling knobs (weight, family, interrupt, cooldown, …), the channel, and the default radio frame — and registers the **vocabulary** a script may name: every spoken value (`defineVar`), yes/no condition (`defineCond`) and multi-way `case` (`defineCase`, with its key set declared) is a resolver in code, each with a description the generated pack-author reference publishes (`/docs/voice-packs/reference/`). The pack owns the **script**: `voice/<id>/callouts.json`, one per voice, a JSON document in the `@iracedeck/callout-script` grammar that says which clips, pools and vocabulary to assemble for each contract, in what order, and which callouts to skip. The grammar's only operator is `!`; a pack can reference the vocabulary but never define any of it, so it cannot change when a callout fires or what it may interrupt. The same scanner in `voice-packs` that admits a pack's clips reads its script beside them, and the voice-pack service hands the engine one map of `<pack id>::<voice id>` → parsed script (`setScripts`) after every scan, straight after the merged manifest, so a script is never live before its clips are. The engine compiles every voice's script eagerly against the contracts and vocabulary it holds: an entry naming something unknown is skipped with one warning, a callout the script leaves out is skipped silently, and a voice with no script is a valid clips-only voice whose callouts all skip (the plugins raise the `voice-script-missing` banner when that voice is the active one). At fire time a contract looks up the active voice's compiled sequence and wraps it in the **frame** the pack defines — the radio beeps and the ambience bed, once inline in 35 sequences as `@pit-crew.radio-open` / `-close` — dropping the beep steps or the ambient steps according to the **Radio beeps** / **Pit ambience** settings, read live, and only when there is speech to wrap. The grammar is its own leaf package (`zod` its only dependency) because three consumers that must not depend on each other validate the same contract: the engine (compile), the scanner (admit), and the asset generator that extracts the committed artifact from `configs/<id>.voice.json` (`pnpm generate:callout-scripts`), which the plugin build copies into `assets/audio` and the packer stages into every archive. The flags family took this shape in #1064 and #1065 moved every other family across, one conditional step at a time (a closed-set table becomes a `case`, a predicate a named condition, a value a var; a script may also define `fragments` it includes within itself, inlined at compile time), so the whole catalog is contracts in code plus entries in the pack — the `Scenario` type with an inline sequence survives only as an engine primitive for tests — and every first-party voice's script (`default`, and the `iracedeck-terse` pack's `shawn`) is held complete by a test — making every callout the reference voice `default` makes, and skipping exactly the ones it skips — while each voice's script is held to its own clips by another.

```mermaid
flowchart TB
  bus(["event-bus<br/>SEAM 1"]):::seam
  scen["audio-scenarios<br/>scenario engine<br/>(contracts + vocabulary in code)"]:::audio
  assets["audio-assets<br/>(bundled sfx clips)"]:::audio
  packs["installed voice packs<br/>(%LOCALAPPDATA%)<br/>clips + callouts.json per voice"]:::ext
  scan["voice-packs<br/>voice-pack scanner + service"]:::audio
  gs["settings<br/>global settings<br/>Radio beeps · Pit ambience"]:::core
  svc["audio-service<br/>(audio roots, each pack's bound to its voices)"]:::audio
  nat["audio-native<br/>(miniaudio mixer)"]:::audio
  spk["speakers"]:::ext

  bus -->|"subscribe (when: event)"| scen
  assets -->|"built-in manifest"| scen
  packs -->|"scan: clips + scripts"| scan
  scan -->|"merged manifest (setManifest)"| scen
  scan -->|"pack::voice id → script (setScripts)"| scen
  gs -.->|"frame options, read at fire time"| scen
  cat["iracedeck.com<br/>voice-catalog.json"]:::ext
  inst["voice-packs<br/>voice-pack installer<br/>verify · validate · atomic swap"]:::audio
  cat -->|"catalog"| inst
  launch["voice-packs<br/>voice-pack launch step<br/>ensure default · update packs"]:::audio
  launch -->|"at every start, and on Rescan"| inst
  inst -->|"install / update / remove"| packs
  scen -->|"play a line clip by clip<br/>(frame + script, compiled per voice)"| svc
  assets -.->|"root 1"| svc
  packs -.->|"root 2..n"| svc
  svc --> nat
  nat --> spk

  classDef core fill:#2c3e50,color:#fff,stroke:#1a252f;
  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef audio fill:#2e9e5b,color:#fff,stroke:#1f6e40;
```

## Startup: one composition root

Every plugin starts the same way (#1349). Its `plugin.ts` is a shell: it builds its host's adapter — and on Stream Deck a `PluginExtension` for what only that host has (bundled profiles and the automatic switch between them by session kind, the connected-deck list, the device type) — and calls `plugin-runtime`'s `startPlugin`, which runs thirteen synchronous phases in a fixed order. Each phase takes what it needs from the earlier ones as arguments, so it cannot run before that exists; an order test pins the rest.

```mermaid
flowchart TB
  shell["plugin.ts — the shell<br/>adapter + optional PluginExtension"]:::plugin
  p1["1 · initCore<br/>config · log level · watchdog · SDK · event bus"]:::core
  p2["2 · initTrackStore<br/>track store · exit flush · landmark subscription"]:::core
  p3["3 · initSim<br/>the sim translator · neutral state + commander · camera catalog"]:::sim
  p4["4 · initInput<br/>keyboard · clipboard · rasterizer"]:::core
  p5["5 · initAudio"]:::audio
  p6["6 · initVoicePacks"]:::audio
  p7["7 · initRaceEngineer<br/>scenario engine + race-engineer-wiring"]:::audio
  p8["8 · initUsageData<br/>usage data recorder + service (constructs only)"]:::core
  p9["9 · initSettings<br/>settings store · settings window · store-ready block"]:::core
  p10["10 · initReplay<br/>replay engine · replay store"]:::core
  p11["11 · registerActions<br/>shared list + the extension's extras<br/>each wrapped for usage counting, window focus, press sounds and the sim's state"]:::core
  p12["12 · startServices<br/>global settings · usage data · launch step · extension · SimHub · app monitor"]:::core
  p13(["13 · adapter.connect()<br/>IDeckPlatformAdapter — SEAM 2"]):::seam
  bus(["event-bus<br/>SEAM 1"]):::seam

  shell -->|"startPlugin(host)"| p1
  p1 --> p2 --> p3 --> p4 --> p5 --> p6 --> p7 --> p8 --> p9 --> p10 --> p11 --> p12 --> p13
  p3 -->|"publishes"| bus
  p3 -.->|"the neutral state and the commander, through deck-core"| p11
  bus -->|"pitLane.landmarkLearned · pitLane.zoneClipped · fuel.lapRecorded"| p2
  p2 -.->|"TrackData: the store's readers"| p3
  p2 -.->|"TrackData: the folder, for Diagnostics"| p9
  p3 -.->|"SimRuntime"| p7
  p3 -.->|"UsageSim"| p8
  p3 -.->|"HostSim · the camera catalog"| p12
  p3 -.->|"the camera catalog, for Remove"| p9
  p8 -.->|"UsageData: commands · preview · first-run stamp"| p9
  p8 -.->|"the recorder"| p11
  p8 -.->|"the service, started"| p12

  classDef sim fill:#d9822b,color:#fff,stroke:#9c5e1f;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
  classDef audio fill:#2e9e5b,color:#fff,stroke:#1f6e40;
  classDef plugin fill:#596775,color:#fff,stroke:#3c4651;
```

Solid arrows are call order; the dashed ones are the handoffs worth naming. The track store phase (#1112) runs before the sim because the translator takes the store's readers when it is built, and `initSettings` takes the store's folder to publish on the Diagnostics card (see [The track data](#the-track-data)). `initSim` is where the sim is chosen and bound: it starts `sim-events-iracing` on the bus, installs the neutral state source and iRacing's commander in `deck-core` (#714, right after the translator, so the state hears of a tick before any reader) and returns `Sim`, the running sim read through two interfaces. The first, `Sim.runtime`, is a `SimRuntime` — every read the Race Engineer makes of the running sim, as one object — which the Race Engineer phase hands to `race-engineer-wiring`. `SimRuntime` is an interface that package declares member by member (#1378), 30 reads of the translator in all: live positions and gaps, the sector comparison's measured laps (#1572), the caution phase and lineup, the overtake gate, the raw telemetry tick, the session as the translator classifies it (#1587), whether the player's own last lap has started (#1702), whether the player is in the pit lane (#1926) and the rest, each documented with what it answers before the translator starts, plus the tick, from which the wiring tells the record of what was said about each car that a new connection began (#2110), and the neutral state source the keys draw from (#714), which no callout reads yet. Its surface is that list, not whatever the translator happens to export. The translator's six settings-backed options — the fuel margin, the corner lead, the two gap settings, the opponent-flag opt-ins and range — come from the same package (`createIracingTranslatorOptions()`): the runtime is what the Race Engineer reads of the translator, the options are what the translator reads of the Race Engineer's settings. `race-engineer-wiring` builds the bus caches the engine's conditions read and every dependency `registerPitCrew` takes, filled only from `SimRuntime`, in one place the scenario harness shares: it calls `wireRaceEngineer` directly, replacing only the four snapshots its UI composes, and hands the translator the same six options. The catalog reads the sim only through those dependencies, never the translator module. The second, `Sim.host`, is a `HostSim` (#1500): what a deck host's extension reads of the sim — the session kind, the raw session type for its log lines, a tick and the sim's exit. `startServices` hands it to `PluginExtension.start({ sim })`, which is how the Stream Deck shell's automatic profile switch by session kind runs without importing a sim package. Its tick is the translator's after-tick hook (`onTranslatorTick`), called at the end of the translator's own controller callback, so a read inside it sees the tick the translator has just handled, whatever order the controller's subscribers were added in. The two are separate interfaces on purpose: nothing a deck host needs is added to the Race Engineer's surface. A third, `Sim.usage`, is a `UsageSim` (#1814): what the usage data client reads of the sim — the session described sim-neutrally, whether the player's car is on track, the display units, the tick, session changes and the sim's exit — declared by `usage-data` and built the same way. The usage data phase (`initUsageData`, between the Race Engineer and the settings) takes it, fills `UsageSources` with everything else the client reads (the build facts, the native addons' load kinds, the binding keys, the active voice's pack, the callout ids and the scenario engine's callout observer, the error boundaries' observer, the warning ids and `settings`' raised-banner observer) and only constructs: `initSettings` takes the result for the window's three usage commands, the `GET /usage/preview` route and the first-run stamp, `registerActions` wraps every action in its recorder, and `startServices` starts the service once global settings exist. Beside the two, `Sim` carries `cameraCatalog` (#1653): `deck-iracing`'s camera catalog service over `cameras.json` in the settings folder, which `initSim` builds and starts loading, because the catalog is iRacing-shaped (`TrackID`, `CameraInfo`). `initSettings` hands it to the settings window's command handler for the Camera Groups card's removals, and `startServices` subscribes its publisher to the controller once global settings exist, recording each new session's camera groups and publishing the run-scoped `_cameraCatalog` the Camera Controls Property Inspector and the card read. `initSim` is not the only place `plugin-runtime` knows the sim is iRacing, though: `initCore` starts the SDK through `deck-iracing`, reads `iracing-native`'s load status and takes iRacing's running and exit signals for the resource monitor's session edges and the `Build:` log line's repeat at each session start (#1678), `initInput` builds the keyboard over `iracing-native`, `initReplay` hands the replay engine iRacing's replay and camera commands, `registerActions`, `initSettings` and `startServices` take iRacing's running and exit signals and the elevation check from `deck-iracing` (`startServices` also starts its app monitor, replay-session subscriber and camera-catalog publisher there), and the snapshot's state sections read the translator's state. A second sim would replace what `initSim` starts and what its two surfaces answer, and those `deck-iracing` calls with its own deck package's; today most of the runtime's payload types are still iRacing's (#714). Host differences arrive only through the adapter (`setLogLevel`, `logLocation`, `hostApplication`, `openUrl`, `onOpenSettingsRequest`) or the extension, never by testing for a host name. The phases and the orderings inside them are listed in `.claude/rules/plugin-structure.md`.

## Package dependency map

The diagrams above show **runtime flow**. This one shows something different: **build-time imports** — which package depends on which. Read the arrows as "imports." They point *downward*, toward the foundation.

```mermaid
flowchart TB
  subgraph plugins["Plugins — shells over the shared bootstrap"]
    psd["iracing-plugin-stream-deck"]:::plugin
    pmb["iracing-plugin-mirabox"]:::plugin
    pul["iracing-plugin-ulanzi"]:::plugin
  end
  subgraph boot["Shared bootstrap"]
    prt["plugin-runtime"]:::core
    rew["race-engineer-wiring"]:::audio
    pbld["plugin-build"]:::core
  end
  subgraph adapters["Device adapters"]
    aelg["deck-adapter-elgato"]:::adp
    amb["deck-adapter-mirabox"]:::adp
    aul["deck-adapter-ulanzi"]:::adp
  end
  subgraph shared["Shared action layer"]
    acts["iracing-actions"]:::core
    pic["pi-components"]:::core
  end
  subgraph brain["Core / translate / scenarios"]
    dc["deck-core"]:::core
    dkir["deck-iracing"]:::sim
    sei["sim-events-iracing"]:::sim
    asc["audio-scenarios"]:::audio
  end
  subgraph platform["Platform + services"]
    sdk["iracing-sdk"]:::sim
    eb(["event-bus"]):::seam
    asv["audio-service"]:::audio
    ic["icon-composer"]:::core
    sett["settings"]:::core
    vpk["voice-packs"]:::audio
    aasset["audio-assets"]:::audio
    rstore["replay-store"]:::core
    tstore["track-store"]:::core
    sfile["shared-file-store"]:::core
    reng["replay-engine"]:::sim
    diag["diagnostics"]:::core
    aupd["app-updates"]:::core
    swin["settings-window"]:::core
    udata["usage-data"]:::core
  end
  subgraph server["Server — in no plugin"]
    uend["usage-endpoint"]:::core
  end
  subgraph foundation["Foundation — no internal deps"]
    icons["icons"]:::core
    rast["rasterizer"]:::core
    pinat["iracing-native"]:::sim
    anat["audio-native"]:::audio
    tdata["track-data<br/>corner markers · landmark + fuel lap models<br/>pit entry by pace · pit-zone clips"]:::core
    rmodel["race-model<br/>gaps around the player"]:::core
    simc(["sim-contract<br/>neutral state + commands"]):::seam
    cscript["callout-script"]:::audio
    csettings["callout-settings"]:::audio
    appc["app-constants"]:::core
    futils["fetch-utils"]:::core
    pfile["persisted-file"]:::core
    ureport["usage-report"]:::core
  end

  psd --> aelg
  pmb --> amb
  pul --> aul
  psd --> prt
  pmb --> prt
  pul --> prt
  psd --> pbld
  pmb --> pbld
  pul --> pbld
  psd --> dc
  psd --> sett
  psd --> acts

  pbld --> pic
  pbld --> aasset
  pbld --> appc

  prt --> acts
  prt --> rew
  prt --> dc
  prt --> dkir
  prt --> rast
  prt --> appc
  prt --> sett
  prt --> vpk
  prt --> rstore
  prt --> tstore
  prt --> reng
  prt --> diag
  prt --> aupd
  prt --> swin
  prt --> cscript
  prt --> pinat
  rew --> sett
  rew --> csettings
  rew --> asc
  rew --> sei
  rew --> rmodel
  rew --> simc
  rew --> eb

  aelg --> dc
  amb --> dc
  aul --> dc

  acts --> dc
  acts --> dkir
  acts --> simc
  acts --> appc
  acts --> sett
  acts --> rstore
  acts --> reng
  acts --> rmodel
  acts --> diag
  pic -.-> appc
  pic -.-> futils
  acts --> eb
  acts --> icons
  acts --> ic
  acts --> sei
  acts --> asc
  acts --> sdk
  acts --> asv

  dc --> ic
  dc --> simc
  dkir --> dc
  dkir --> sdk
  dkir --> simc
  dkir --> sett
  dkir --> appc
  dkir --> rstore
  dkir --> reng
  dkir --> rmodel
  sei --> eb
  sei --> sdk
  sei --> tdata
  sei --> rmodel
  sei --> simc
  sdk --> rmodel
  asc --> asv
  asc --> eb
  asc --> sei
  asc --> cscript
  asc --> sdk
  aasset --> cscript
  dc --> sett
  sett --> csettings
  sett --> cscript
  sett --> appc
  asc --> csettings
  asc --> rmodel
  pic -.-> csettings
  dc --> appc
  vpk --> appc
  vpk --> futils
  vpk --> cscript
  vpk --> pfile
  sett --> pfile
  rstore --> pfile
  tstore --> pfile
  tstore --> sfile
  sfile --> pfile
  tstore --> tdata
  reng --> sdk
  reng --> rstore
  reng --> appc
  reng --> simc
  diag --> appc
  aupd --> appc
  aupd --> futils
  swin --> sett
  swin --> appc
  swin --> cscript
  swin --> aupd

  prt --> udata
  prt --> ureport
  acts --> udata
  acts --> ureport
  sett --> ureport
  udata --> ureport
  udata --> sett
  udata --> eb
  udata --> appc
  udata --> futils
  udata --> dc
  uend --> ureport

  sdk --> pinat
  asv --> anat

  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef sim fill:#d9822b,color:#fff,stroke:#9c5e1f;
  classDef core fill:#2d7dd2,color:#fff,stroke:#1f5793;
  classDef audio fill:#2e9e5b,color:#fff,stroke:#1f6e40;
  classDef adp fill:#16a085,color:#fff,stroke:#0e6f5c;
  classDef plugin fill:#596775,color:#fff,stroke:#3c4651;
```

To keep this readable, `@iracedeck/logger` (imported by nearly every package) and a few cross-cutting edges are omitted — `plugin-runtime` also pulls in the audio stack, `event-bus`, and `sim-events-iracing` directly; the Mirabox and Ulanzi shells import only their adapter and `plugin-runtime`, and at build time `plugin-build`, whose shared Rollup config (`createPluginRollupConfig`) is what imports `pi-components` for the Property Inspectors and `audio-assets` for the sounds. The Stream Deck plugin imports the same, plus what its `elgato-extension.ts` needs: `deck-core` for the profile switcher and `settings` for the `_deckDevices` write and the auto-switch settings, and `iracing-actions` for the bundled-profile list of the automatic profile switch by session kind (#1111) — those three edges drawn, its `app-constants` edge left out — and `@elgato/streamdeck` for the SDK object's type, which its shell also imports to build the adapter. No shell imports a sim package (#1500): the session kind, the tick and iRacing's exit reach the automatic switch through the `HostSim` the bootstrap hands the extension's `start`, and a lint rule refuses an import of `deck-iracing`, `sim-events-iracing`, `iracing-sdk` or `iracing-native` in any plugin shell's sources. The shape that matters: `deck-core` is the hub the device adapters share, and the foundation packages at the bottom depend on nothing internal. Since #1351 `deck-core` imports no sim at all — there is no `deck-core → iracing-sdk` edge — and sees the simulator only through its `SimConnection` interface and `sim-contract`, a foundation package with no dependencies; `deck-iracing` sits on top of it, implements that interface over `iracing-sdk`, and is what `iracing-actions` and `plugin-runtime` import for the iRacing side of the deck layer. A second sim would add a sibling `deck-<sim>` rather than touch `deck-core`. `rasterizer` is a foundation package too (it wraps `@resvg/resvg-js` and has no internal iRaceDeck dependencies), but note the arrow direction: **`plugin-runtime`** imports it and injects a render function into `deck-core`'s rasterizer service at startup (`initializeRasterizer(...)`, gated by the `pngRasterization` feature flag) — `deck-core` itself never imports `rasterizer`, so there's deliberately no `deck-core → rasterizer` edge here. `rasterizer` loads resvg lazily, on first need rather than at import (#1694), because resvg's binding rethrows a failed `.node` load at module scope: imported statically, a binary Windows refused would stop the plugin before it could say anything. `initCore` makes that first ask, reading resvg's load status beside the two native addons' and starting the diagnosis of any failed load's cause, and `initInput` then leaves rasterization off for a failed one, so the keys go as SVG. `callout-script` (#1064) is the other foundation package with more than one importer above it: the voice-pack format — the script grammar and its parser, and since #1134 the `voice-pack.json` schema and the rules a pack is admitted by — with `zod` as its only dependency, imported by `audio-scenarios` (to compile a script against the contracts, and for `lint:pack` to judge a pack by the scanner's own rules), by `voice-packs` (to admit a pack and its scripts while scanning), and by `audio-assets`, whose generator extracts the committed `voice/<id>/callouts.json` from the authored voice config and validates it with the same parser, and whose build entry, which `plugin-build` runs, takes the script's file name from it — a runtime dependency since #1375, not a devDependency, which is why `audio-assets` is drawn among the platform packages beside `voice-packs` rather than in the foundation. It is a separate package precisely so those three never have to import each other: the voice-pack stack must not depend on the Race Engineer to validate a file. (`settings-window`, `settings` and `plugin-runtime` import it too: the settings window's commands check a page-supplied pack id with its `packId`, `settings` qualifies stored voice ids, and `plugin-runtime`'s voice-pack state holds the active scripts by its `CalloutScript` type.) `callout-settings` (#1350) is a leaf for the same reason: it declares every Race Engineer callout opt-in once — each `calloutEnabled*` key, its checkbox label and its default, grouped by callout family — so `settings` builds the settings schema and the `isCalloutEnabled` lookup from it, `audio-scenarios` derives its callout ids from it, and `pi-components` renders the settings window's checkbox rows from it at build time (the dashed edge, a devDependency), without any of them importing another. `race-engineer-wiring` reads it too, for the opponent-flag gate in the translator options it builds (#1378). `app-constants` and `fetch-utils` (#1364) are two more leaves, with no dependencies at all. `app-constants` holds what every layer must agree on — the setting-key names, the voice-pack status payload, the changelog policies, the Focus iRacing Window modes, the Mouse to Sim pointer target, the key map and default-binding parser, the settings window's page name and warning ids, the `_warnings` banner record (`PiWarning`, #1366), `LogLocation`, the host log location the adapter contract reports and the watchdog writes to (#1367), the deprecation registry (#1813) — which actions and modes are being replaced and by what, with the one matcher that `deck-core`'s key funnel and the Property Inspector's deprecation banner both run, so the two cannot disagree — and the display units (#1662): the unit system a reading is shown in, metric or imperial, with the fuel and temperature conversions, so code that draws a fuel amount takes a unit system and needs no sim, while `deck-iracing` keeps only the mapping of iRacing's `DisplayUnits` setting onto it — and is imported by `settings`, `deck-core`, `deck-iracing`, `voice-packs`, `diagnostics`, `app-updates`, `settings-window`, `iracing-actions`, `plugin-runtime`, the three device adapters (for `LogLocation`, edges left out), and `plugin-build`, which reads the page name at build time. `fetch-utils` holds the request deadline and the byte-capped JSON read that `app-updates`' changelog client and `voice-packs`' catalog client use. Neither touches Node, so the Property Inspector's browser bundle takes both: the two dashed `pi-components` edges are devDependencies it bundles, and they are the only workspace packages its build lets through — an import of any other `@iracedeck/` package fails it. That is how the binding field and the plugin's startup binding seed share one parser, and the components read the plugin's own setting keys rather than copies of them, without the bundle ever reaching the `deck-core` barrel and its Node code. `deck-core` imports `app-constants` and re-exports none of it, so every name has one import path. `persisted-file` (#1741) is one more leaf with no dependencies, and Node-only: how iRaceDeck writes its own files and where they live — the atomic write, preserving a damaged file aside before anything writes over it, the stale-temp sweep, the write-retry schedule and the `%LOCALAPPDATA%` and per-ecosystem folder helpers. Every store writes through it (`settings`, for the settings file and the camera catalog, `replay-store`, and `track-store` through `shared-file-store`), each passing its own policy (whether an aside takes a timestamped or a free name, whether a copied original is removed, whether another process may be writing the same folder), and `voice-packs` takes its folder helpers. It is a package of its own rather than part of `settings` so that one copy of the discipline serves every store, a store that only needs to write a file atomically does not take the settings package and the Race Engineer's callout registry into its graph, and the write path that decides whether a user's file is written over is reviewed on its own; a repository test (`scripts/persisted-file-funnel.test.mjs`) refuses, in any package that depends on it, the file renames and copies that would grow a second copy. `shared-file-store` (#2111) is the engine above it for a file several plugin processes write: it reads and judges the file, sets a bad one aside, merges this process's records into what it finds on every write, and checks one debounce later that no other process dropped them. A store on it describes its file and gives one typed table of sections, so a section left out of the merge does not compile. `settings` (#1365) sits between those leaves and `deck-core`: the global-settings schema and cache, the migrations, the plugin-owned settings store, run-scoped keys, the PI warning banners, first run and the startup gates, built on `app-constants`, `callout-settings`, `callout-script` (to qualify voice ids) and `persisted-file` (the settings store's file writes and folder). `deck-core` depends on it and never the reverse, so it cannot name `IDeckPlatformAdapter`; it declares the host surface it needs as `SettingsHost` instead, which the adapter interface extends. `deck-core` re-exports none of its names, so `deck-iracing`, `iracing-actions`, `plugin-runtime`, `race-engineer-wiring` and the Stream Deck plugin import it directly. `voice-packs` (#1366) is the Race Engineer's voice-pack stack — the scanner and the voice-pack service, the catalog and its client, download, archive extraction, storage, the installer, the launch step, the voice labels and the missing-callout-script banner — moved out of `deck-core`. It is built on `app-constants`, `fetch-utils`, `callout-script` and `persisted-file` (for its folder) and on nothing above them: what it needs from settings (the warning writers, the settled signal the launch step waits on, the change listener) `plugin-runtime` injects, and the banner record it builds is `app-constants`' `PiWarning`. `plugin-runtime` is its one importer drawn, and `deck-core` re-exports none of its names. Four more packages left `deck-core` in #1367, which leaves it holding only the deck abstraction: `replay-store` (the per-session replay store, built on `persisted-file` and imported by `deck-iracing`'s replay-session subscriber, the replay actions, the replay engine and `plugin-runtime`), `diagnostics` (the main-thread watchdog, the resource monitor, the CPU profile capture and, since #1387, the registry of plugin-state sections a Telemetry Snapshot records, on `app-constants` alone, imported by `plugin-runtime` and by `iracing-actions` for Telemetry Control's capture and snapshot), `app-updates` (the version check and the What's New update check, on `app-constants` and `fetch-utils`) and `settings-window` (the loopback server and its guard, the launcher, the command handler and the channel publisher, on `settings`, `app-constants`, `callout-script` and `app-updates`, whose `UpdateStatus` type its server serves). With them went `deck-core`'s edges to `callout-script` and `fetch-utils`. `replay-engine` (#1467) is the replay engine the replay actions share — the replay command gate, the cursor, jump playback, the paced search, the speed state, the camera-switch waiter and the lap walks — moved out of `iracing-actions`. It is iRacing's, built on `iracing-sdk`, `replay-store` and `app-constants`, and imports nothing from the deck layer or the settings: `plugin-runtime`'s replay phase injects the SDK controller, the replay and camera commands, the clock, a logger and the two settings it reads, and a lint rule refuses an import of `deck-core`, `deck-iracing`, `settings`, `icons` or `iracing-actions` there. `iracing-actions` and `plugin-runtime` import it. `track-store` (#1112) persists the pit-lane landmarks the translator learns, one file per track in a folder every deck host shares, namespaced by the sim the track identity names; it is built on `track-data`, whose pure landmark model it folds samples with — the same code the translator's learner folds them with, so the two always agree — on `shared-file-store`, which reads, merges and writes its files, and on `persisted-file` for its folder, and on nothing sim-shaped (a lint rule keeps it sim-neutral). `plugin-runtime` is its one importer: the translator gets the store's reader as a function the bootstrap passes in, so `sim-events-iracing` gains no edge to it. `track-data` itself is sim-neutral and imports nothing: the corner markers it bundles and the landmark learner and model are data and pure code, which `sim-events-iracing` and `track-store` import. The three usage data packages (#1814) are drawn with every edge. `usage-report` is a foundation leaf whose only dependency is `zod`: the wire contract and the rule that decides which settings may be reported, imported by `usage-data` to build and validate reports, by `usage-endpoint` to validate them on the server (bundled into its deploy, since Cloud Build cannot resolve a workspace package), by `settings` for the typed `usageMeta` annotations on the settings schema, by `iracing-actions`, whose usage catalog tests run that rule over every action's settings schema, and by `plugin-runtime` for the report types and closed values it fills `UsageSources` with. `usage-data`, the client, is built on `usage-report`, `settings` (the consent key and the file store), `event-bus` (the sim-neutral `SessionDescriptor` and `SessionKind` read types), `app-constants`, `fetch-utils` and `logger`, and on `deck-core` for types alone (the handler type its counting wrapper wraps, the device type), which is the dashed edge; it reads the sim and everything else through the `UsageSim` and `UsageSources` interfaces it declares, so it imports no sim package and nothing the facts come from. `iracing-actions` imports it for the descriptor type of its usage catalog and `plugin-runtime` to wire it. `usage-endpoint` imports nothing else of ours and nothing imports it: it is the Cloud Run function behind `iracedeck.com/api/usage`, built by its own Rollup config and deployed by `deploy-usage-endpoint.yml`, never part of a plugin. The snapshot's state registry adds no edge: `settings`, `sim-events-iracing` and `audio-scenarios` each export a reader of their own state and import nothing from `diagnostics`, and `plugin-runtime`, which already imports all of them, registers the readers at the end of `initCore` for Telemetry Control to collect when a snapshot is taken. (`pi-components`, the Elgato adapter and `voice-packs` each list `settings` as a devDependency for one test, `pi-components` lists `callout-script` as one for the tests that hold its two copies of the pack rules to the originals, `audio-assets` lists `voice-packs` as one for its packer test and `track-data` for its corner-names test, `audio-scenarios` lists `audio-assets` as one for the tests that read the bundled manifest and voice scripts, `sim-events-iracing` lists `iracing-native` as one for two tests, and `iracing-actions` lists `pi-components` as one for its PI template tests `race-engineer-wiring` as one for the tests that draw keys over a recorded race, and `audio-assets` as one for its press-sound clip test, which resolves each clip through the `./sfx/*` export; `plugin-runtime` lists `sim-contract` for a test; those edges are left out, as are the scenario harness and the website, which are not drawn.) The website is sim-neutral all the same, although its icon-gallery generator reaches into `iracing-actions` by relative path to draw the dial samples with the actions' own renderers. Each dial surface that draws its own screen therefore keeps that drawing in a `*-dial-render.ts` module that imports no sim package. A lint rule refuses any import, in a sim-neutral package's sources, of a workspace package outside the sim-neutral list, not only of the four sim packages, since any of the others carries a sim in at one remove. A relative path is invisible to it, though, and so are a dynamic `import()` or `require` and an `.mdx` page, which ESLint never reads, so a repository test (`scripts/cross-package-reach.test.mjs`) walks everything every source of every sim-neutral package loads at runtime, following relative paths across packages and reading `.astro` components and `.mdx` pages by their raw text — every literal module specifier in one counts as a load, and a load computed at runtime fails — and fails on any workspace package outside the list. So the site builds without loading the iRacing SDK or its native addon (#1662).

## Seams & where the abstraction leaks

The system has four intended seams, and naming what each one buys you is the fastest way to understand the codebase:

- **SEAM 1 — `event-bus`.** Everything upstream is sim-specific; everything that subscribes is meant to be sim-agnostic. Adding a new sim is, in principle, "write a new translator that publishes the same event catalog." What a translator would otherwise decide the same way for every sim is in sim-neutral packages it calls: `race-model` for the race around the player (#2108; today the gaps, their trends, when a gap can be trusted, the cars around the player on the road, when the leader has caught the pace car, which pit entries are called and the facts about the moment a call is made by) and `track-data` for what is learned about a track. The translator reads the sim, hands over plain values and publishes the result.
- **SEAM 2 — `IDeckPlatformAdapter`.** One shared action set is defined once and runs on every device. Adding a new device is "write a new adapter that implements the interface", and the shared actions, the bootstrap and the Race Engineer stay as they are — which is how Mirabox and Ulanzi were added after Elgato. Implementing it carries behavioural obligations as well as its shape. The adapter routes every per-key event of `registerAction` through `deck-core`'s `ContextEventOrder` (#1597), so each key's lifecycle events run in arrival order and nothing reaches a key that is not on the device. It puts the order's two arrival answers on every event it builds, through `deck-core`'s `arrivalEventFields`: `isSuperseded` (#1761), which tells the action when a newer settings change for that key has already arrived, and `hasAppearanceEnded` (#1824), which tells it when the key has since left the device or appeared again. `BaseAction` reads both through one write funnel, the per-key settings record (`ContextSettings`) it keeps: every plugin-side settings write is applied to the newest settings that record holds, through `updateSettings`; `seedSettings` for a write that only adds keys, which is refused if it would change a stored value and kept for the rest of the key's appearance, so it is re-added if a Property Inspector saves its whole form without it (the `addedWithVersion` stamp is one); `migrationUpdate` for a migration, decided on the settings the host delivered; or a `SettingsWriter` an action binds to its event for a dial's writes. When a newer change has arrived but not yet been applied, the write waits for it and is re-applied on top of it, so a plugin-side write never reverts a settings change the user has just made; and a write from an appearance that has ended is dropped, so a handler that outlived its key's appearance never writes into the next one. Only that record and the adapters call a key's `setSettings`: `scripts/settings-write-funnel.test.mjs` fails any other call, and names the action writers not yet moved onto the funnel on a pending list that may only shrink (#1794). Its tests run the ordering contract suite (`CONTEXT_EVENT_ORDER_SCENARIOS`, from `@iracedeck/deck-core/testing`) through its real dispatch. A repository test fails any adapter package whose tests do not, so a fourth device cannot skip the order unnoticed. Since #1864 the seam also carries a per-key channel to and from the key's Property Inspector: `IDeckActionContext.sendToPropertyInspector` sends a JSON object to it, and `IDeckActionHandler.onSendToPlugin` delivers what it sends, as one more kind of the same order (`sendToPlugin`), which waits for the key's earlier lifecycle events but never for a press, and is dropped for a key that is not on the device. The send is best effort: it never rejects, and no host confirms delivery. The contract suite holds every adapter to it through a required `piMessages` declaration, so routing is always a statement: an adapter that declares `"routed"` must deliver a PI's messages in that order and deliver a send to its own context's Property Inspector, once and unchanged (while that Property Inspector is closed, a host that can reach only an open one, as Elgato's SDK can, keeps the latest undelivered send for it, a newer one replacing it), and one whose host has no route declares `"none"`, delivers none and implements the send as a no-op, which leaves its Property Inspectors drawing from the stored settings alone. Elgato routes both ways through the SDK (see the leaks below). Mirabox sends the protocol's `sendToPropertyInspector` frame, which VSD Craft relays to the PI (confirmed on a Stream Dock knob in #1941's hand test), and routes a PI's `sendToPlugin` frame by its action. Ulanzi sends `sendToPropertyInspector` on the plugin socket, which UlanziStudio relays to the PI by its SDK simulator's reading, and routes every plain-object `sendToPlugin` that is not one of the adapter's own markers to its action. The one use so far is `BaseAction`'s effective settings: the values a key actually uses where they can differ from what it stores, which its Property Inspector asks for once it is listening and the action pushes again when they change. The interface is not all a host needs, though. Its adapter package also holds what talks to the host (a WebSocket client of its own on Mirabox and Ulanzi, the `@elgato/streamdeck` SDK on Elgato) and, where the host keeps no log of the plugin's own, writes the plugin's log file through `@iracedeck/logger`'s `./file-sink` (Mirabox and Ulanzi; Elgato's SDK writes one), and the host gets a plugin shell over `plugin-runtime` with its own manifest and `platform-features.json` ([feature flags](/docs/development/feature-flags/)), an entry in `plugin-build`'s `PLATFORMS`, an entry in the `HOST_EXTRAS` of `plugin-runtime`'s action-registration test and, when its Property Inspector cannot speak the Elgato protocol, a PI bridge (Ulanzi has one in `pi-components`).
- **SEAM 3 — `SimConnection`** (#1351). The deck layer's whole view of a simulator: connected or not, a per-tick signal, the active flags for the key overlay, and title-template resolution. `deck-core` imports no sim package — a lint rule refuses one — and `deck-iracing` implements the interface over the iRacing SDK. Adding a new sim's deck side is "write a sibling `deck-<sim>` that implements it"; the commands and direct telemetry reads that actions still make are not part of it (see the leaks below). The interface carries one behavioural obligation as well as its shape (#1558): a subscriber whose `onTick` throws never stops another subscriber and never throws back at the caller — the connection catches it, logs it through a bounded reporter (the first throw with its stack, then a count at most once a minute) and keeps the subscriber subscribed. iRacing's connection gets this from the SDK controller, which runs every subscriber call, and its own poll, connect and disconnect work, inside one error boundary from `@iracedeck/logger` (`createErrorBoundary`); a second sim's connection reuses that boundary rather than writing its own. `initializeSimConnection` still collects and rethrows a throw from a queued subscription it replays, but only as a defence against a connection that breaks the contract. On top of the connection `deck-core` derives one debounced presence signal (`isSimAbsent`, `onSimPresenceChange`, #1599), which the disconnected key look reads: the sim counts as absent only once it has stayed disconnected for an absent delay, and present again on its first connected tick. It needs nothing of a connection beyond the interface: it seeds itself from `isConnected()` when it subscribes and then follows the calls a connection makes on every change, so a connection need not call a new subscriber back, nor tick while the sim is closed. The delay is the sim's to choose, passed as `initializeSimConnection(connection, { absentDelayMs })` rather than added to the interface; iRacing passes the same 5 s its app monitor waits before it reads a lost connection as an exit.
- **SEAM 4 — `sim-contract`** (#714). What a key shows and what it asks for, in racing terms. Inbound, a sim fills one neutral **state**, in groups, each fact interpreted once, where it is filled: fixed units, and `null` for what is not available. `SimStateSource` hands it out, and a group is worked out only when something reads it. Outbound, an action sends an **intent**, a name from one closed list, through `SimCommander`, and gets told what came of it. Each sim has a route table that answers every intent with a command of its own, a user's binding, a chat text or "can't", so a new intent fails the build until each sim has answered. `deck-core` holds the installed source and commander; iRacing fills them from `sim-events-iracing`, `replay-engine` (the replay's speed) and `deck-iracing`. A field or an intent is added when an action needs it, never ahead of it, so today the contract holds what Setup Traction and Replay Control's keys use.

Honest architecture documents its leaks, too. These are the places where the clean story above doesn't fully hold today:

- **Inbound is abstracted; outbound mostly is not.** Telemetry is funneled through the sim-agnostic bus, but most of the command path is still iRacing-shaped: `deck-iracing`'s `getCommands()` returns iRacing SDK commands, and most actions tap iRacing's bindings by name. SEAM 4 has the neutral command vocabulary, which only Setup Traction and Replay Control's keys use so far (#714). The deck layer itself is no longer part of this leak: since #1351 `deck-core` imports no `iracing-sdk` and sees a sim only through `SimConnection` and `sim-contract`, and a lint rule on its sources refuses any import of an iRacing package.
- **The shared layer reads iRacing directly.** Measured for #1351 and re-measured for #2077 (2026-12-27): 27 action files read the SDK controller directly — 26 action classes extend `deck-iracing`'s `SimIRacingAction` for its typed `sdkController` to read telemetry and session info, and Race Admin's command helper takes the controller as a parameter — and 12 files of the package call `getCommands()`; the package also imports `iracing-sdk` and `sim-events-iracing` itself. On the Race Engineer side the catalog no longer calls the translator (#1378): it reads the sim only through the dependencies `registerPitCrew` is handed, and a lint rule refuses a value import of `sim-events-iracing`, or any import of `deck-iracing` or `iracing-native`, in its sources. What is left is the shape of what it reads. 18 catalog files import `sim-events-iracing`, every one type-only, for iRacing's payload types; 13 call `iracing-sdk` helpers and enums on telemetry (`hasFlag`, `isLiveOnTrack`, `hasPitLimiter`, `PitSvStatus` and the like); 15 files read the raw tick through their injected `getLatestTelemetry`; and 14 places cast an event's telemetry envelope to `TelemetryData` unchecked. So "everything right of SEAM 1 is sim-agnostic" is an aspiration both consumers fall short of; `SimIRacingAction` at least names the action half, so it is one search away. Porting these reads is #714, one group at a time: Setup Traction was the first to move, which takes one off each of the first two counts. Anything new is built sim-agnostic by default (`.claude/rules/sim-agnostic.md`), a new spec says in its *Sim boundary* section what is iRacing-only and why, and `scripts/sim-use-list.test.mjs` lists by name every file of the two packages that imports an iRacing package, so a new one needs a written reason. It reads imports only: a file that gets raw telemetry from another file of its package, as some of the 15 do, is not on it.
- **Device differences leak around the adapter.** Only a Stream Deck+ dial reports touch, long press and push + turn — a Mirabox knob has turn and press alone — so that extended gesture *set* is handled at *build time* via a platform [feature flag](/docs/development/feature-flags/) (`dialExtendedGestures`), not expressed through `IDeckPlatformAdapter` — a real device difference living outside the device seam. The knob *press* is normalised inside the Mirabox adapter instead: the host never reports a knob's release, so the adapter delivers every press as an immediate `dialDown` + `dialUp` pair and the actions see an ordinary press (#1013). The dial *display* is not: since #1013 it is on the seam through `IDeckActionContext.dialCanvas()` / `setDialCanvas()`, where each adapter reports a `DialCanvasProfile` for its dial screen (the 200×100 Stream Deck+ strip slot, the 176×112 screen above a Mirabox knob, or none on Ulanzi) and the actions pick a drawing by the profile, never by the platform. Every dial frame passes through `BaseAction`'s dial funnel (`setDialImage`) on its way to `setDialCanvas`, and the dial's name card through `setDialNameCard`, which sends it only on the Stream Deck+ strip, where it is the app's dial tile rather than the live screen (#1670). (A previous device difference here — divergent SVG rendering capability between hosts' own engines — was eliminated rather than papered over: since issue #642, icons still cross SEAM 2 as SVG, but each adapter's context implementation converts them to PNG in-plugin via `deck-core`'s rasterizer service before the host send, so no host-specific SVG engine is in the picture anymore.)
- **Elgato's SDK addresses only the Property Inspector it has seen appear.** Its `sendToPropertyInspector` goes to the PI the SDK last saw open and does nothing while none is, and a PI's first request can arrive before the host's `propertyInspectorDidAppear`, so an answer sent at once would be lost. The Elgato adapter therefore holds each key's latest undelivered payload, only while the key is on the device, and sends it when that key's PI appears (#1864). The other half is on the PI's side: a Property Inspector asks for what it needs once it is listening, instead of waiting to be told when it opens, since no host promises that its "appeared" notice reaches a page that has already subscribed.
- **Ulanzi reuses Elgato's plugin and action UUIDs verbatim.** A pragmatic coupling: UlanziStudio doesn't validate the UUID prefix, so reusing the canonical IDs avoided a parallel identity scheme.
- **`onHostReady` sits ON the interface, but optional.** Only the two WebSocket adapters can report the moment their socket opens; Elgato's SDK queues a send until the connection exists, so it declares nothing at all. Optional rather than required so that absence is a statement — "there is nothing to wait for" — instead of a stub that satisfies the type while never honouring the contract. It is on the seam because the settings layer must consume it — `IDeckPlatformAdapter` inherits it, with the global-settings read and write, from `settings`' `SettingsHost` (#1365) — and optional because Elgato, one of the three adapters, has nothing to say.
- **Some pieces are Windows-native.** `iracing-native` (keyboard/window) and `audio-native` (mixer) are C++ addons that fall back to mocks on other platforms — see [cross-platform development](/docs/development/setup/).
