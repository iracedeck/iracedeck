---
title: Architecture
description: How a sim's values reach a key, how a press reaches the sim, and where a second sim or another deck device plugs in.
---

iRaceDeck sits between a racing simulator and a deck of keys and dials. It reads what the sim reports, draws it on the keys, speaks it through the Race Engineer, and sends a press back to the sim as a command. Today the sim is iRacing and the decks are Elgato Stream Deck, Mirabox and Ulanzi. The code in the middle is meant to know neither.

Four **seams** keep it that way. A seam is an interface that one side fills and the other side uses, and neither side imports the other.

| Seam | What crosses it | Who fills it today | Who uses it |
| --- | --- | --- | --- |
| **`event-bus`** | What happened: "a yellow flag is out", "a lap was completed" | `sim-events-iracing` | The Race Engineer, the replay and track records, usage data |
| **`sim-contract`** | What a button shows and what it asks for: the neutral state in, the driver's intents out | `sim-events-iracing` for the state, `deck-iracing` for the intents | The actions, through `deck-core` |
| **`SimConnection`** | The deck layer's own few needs: is the sim there, which flags are out, what do its template variables say | `deck-iracing` | `deck-core` |
| **`IDeckPlatformAdapter`** | Everything about the device: events in, images out | One adapter package per deck host | `deck-core` and the actions |

The first three face the sim and the fourth faces the device. This page shows how the parts fit and how data flows between them. The [Tech Stack](/docs/development/tech-stack/) page lists the tools, and each package's own `CLAUDE.md` in the repository holds its details.

## The big picture

The drawing shows where the code is heading. A solid box exists today. A dashed box does not: it marks where a second sim or another device plugs in. Not every action goes through `sim-contract` yet; [Today and the goal](#today-and-the-goal) says how far that is.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}, "elk": {"lineHops": false}}}%%
flowchart TB
  ir["iRacing"]:::ext
  sim2["a second sim"]:::ghost
  irside["iRacing packages<br/>sim-events-iracing<br/>deck-iracing"]:::sim
  sim2side["its own translator<br/>and deck package"]:::ghost
  bus(["event-bus<br/>what happened"]):::seam
  contract(["sim-contract<br/>state and intents"]):::seam
  conn(["SimConnection<br/>the deck's own needs"]):::seam
  re["audio-scenarios<br/>Race Engineer"]:::audio
  actions["iracing-actions<br/>on deck-core"]:::core
  spk["speakers"]:::ext
  adapter(["IDeckPlatformAdapter<br/>the device"]):::seam
  adp["Elgato, Mirabox and<br/>Ulanzi adapters"]:::adp
  adp2["another<br/>device's adapter"]:::ghost
  deck["keys and dials"]:::ext

  ir <--> irside
  sim2 <-.-> sim2side
  irside --> bus
  irside <--> contract
  irside --> conn
  sim2side -.-> bus
  sim2side <-.-> contract
  sim2side -.-> conn
  bus --> re
  contract <--> actions
  conn --> actions
  re --> spk
  actions <--> adapter
  adapter <--> adp
  adapter <-.-> adp2
  adp <--> deck

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef ghost fill:#33404d,color:#c5ccd3,stroke:#8a96a3,stroke-dasharray:4 3;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
  classDef audio fill:#23804a,color:#fff,stroke:#185a34;
  classDef adp fill:#117a68,color:#fff,stroke:#0b5548;
```

Arrows show what flows while the plugin runs. The colors mean the same in every drawing on this page:

- **Purple**, with round ends: a seam.
- **Orange**: knows iRacing.
- **Blue**: our own code that is neither about one sim nor one device.
- **Green**: the Race Engineer and audio.
- **Teal**: knows one deck host.
- **Gray**: outside the shared code, such as the sim, a file, a device or a website. The three plugin shells are gray too.

Two consumers sit in the middle. The actions draw keys and take presses. The Race Engineer listens to events and speaks; it never goes through the deck. One event travels the other way: a press on a Session Info key asks the Race Engineer, over the bus, to read out the value the key shows.

## Today and the goal

The goal is that no action knows which sim it runs on. The actions have moved onto the `sim-contract` seam. What only iRacing has, such as its chat, still goes through iRacing's own packages directly, and so do the three old replay actions that Replay Control replaced.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  moved["an action"]:::core
  notyet["what only iRacing has"]:::core
  contract(["sim-contract"]):::seam
  dkir["deck-iracing<br/>telemetry, SDK commands"]:::sim
  irside["iRacing's side of the contract"]:::sim
  ir["iRacing"]:::ext

  moved <-->|"state and intents"| contract
  contract <--> irside
  notyet <-.->|"reads iRacing's own values,<br/>sends iRacing's own commands"| dkir
  irside <--> ir
  dkir <--> ir

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
```

The dashed road is the exception, and every file on it says why it is there.

| | Directly on iRacing | On the contract |
| --- | --- | --- |
| Reads | iRacing's telemetry and session info, through `SimIRacingAction` | The neutral state, handed to it as `ird` |
| Sends | An iRacing SDK command, a key bound to an iRacing function, or a chat text, and picks which | An intent: what the driver wants, not how it is done |
| Redraws | When its own code decides to | When a value it showed has changed, decided once in `BaseAction` |
| On a second sim | Has to be rewritten | Works as it is |

### What has moved

This table is the one place that says how far the move has come. The design and the order of the rest are in the [spec of the neutral contract](https://github.com/iracedeck/iracedeck/blob/master/docs/superpowers/specs/2026-12-28-issue-714-neutral-deck-contract.md).

| Reader | Moved |
| --- | --- |
| Actions | All of them, key and dial, but for what only iRacing has: the messages Chat and Race Admin type, the pit macros of Tire Service, Camera Controls' Auto Group and Set Camera State, and the telemetry a snapshot saves. Telemetry Display's text can also use iRacing's own names. Of Replay Navigation, Replay Speed and Replay Transport, which Replay Control replaced, only the drawing has moved |
| Race Engineer callouts | The driver's own live place, the same value the Position key shows while racing. They get events from the bus and read the rest from the translator |

## The neutral contract

`sim-contract` is a small package of types, names and one shared implementation. It holds two things: the **state** a sim fills and the **intents** a driver can ask for. A field or an intent is added when something needs it, never ahead of time, so it is not a model of a whole sim.

### How a value reaches a key

`SimState` is split into groups, such as `car` and `replay`. The sim interprets each value once, where the field is filled: the unit is fixed, and `null` means "not available". A button and a callout that read the same field can therefore never disagree.

An action does not decide when to draw. It declares a view (`SimKeyView` for a key, `SimDialView` for a dial) with two functions. `view(ird, settings)` returns the few plain values the image depends on, and `draw` makes the image from them. One check in `deck-core`, `SimViews`, runs for every key and dial that has a view:

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  tick["sim-events-iracing<br/>has handled a tick"]:::sim
  src(["SimStateSource<br/>a new state, nothing worked out"]):::seam
  q1["Has a value this key<br/>read last time changed?"]:::core
  view["the action's view(ird)<br/>at most 10 times a second"]:::core
  q2["Is what it shows,<br/>or its look, different?"]:::core
  draw["the action's draw()"]:::core
  adapter(["IDeckPlatformAdapter"]):::seam
  key["the key"]:::ext
  none["nothing is drawn"]:::ext

  tick -->|"onTranslatorTick"| src
  src -->|"changed"| q1
  q1 -->|"yes"| view
  q1 -->|"no"| none
  view --> q2
  q2 -->|"yes"| draw
  q2 -->|"no"| none
  draw -->|"SVG"| adapter
  adapter --> key

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
```

1. After each tick the translator signals a change. The `replay` and `camera` groups also signal the replay's own changes, because a paused replay may send no tick. iRacing's state source (`createIracingStateSource`) then hands out a new state and does no work yet.
2. A group is worked out the first time something reads it, then kept and frozen until the next change. A group that no visible key reads costs nothing.
3. While the view runs, `SimViews` notes which values it reads. If none of them has changed after a tick, nothing runs for that key.
4. If one has, the view runs again, at most ten times a second, and the last change always gets its turn. A key that shows whole km/h is redrawn only when that number changes, not on every change of the speed.
5. The image goes out through the same path as any other: `BaseAction` adds the looks every key shares, and the adapter sends it to the device.

New settings and a key that has just appeared always draw. With no sim, the whole state is `null`.

### How a press reaches the sim

An action sends an **intent**, a name from the closed list `SIM_INTENTS`, such as `tractionControl.slot1.increase`. A few carry a value, such as a playback speed. The sim's **route table** says how that intent is carried out. The table must answer for every intent, so a new one does not compile until each sim has said how it does it, or that it can't.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  key["a press on a key"]:::ext
  action["the action<br/>sendIntent()"]:::core
  cmd(["SimCommander<br/>carries out the intent"]):::seam
  table["the sim's route table<br/>one answer for each intent"]:::sim
  api["api<br/>the sim's own command"]:::sim
  bind["binding<br/>the user's key<br/>or SimHub role"]:::core
  chat["chat<br/>a text typed<br/>in the sim"]:::sim
  none["none<br/>this sim can't"]:::sim
  sim["the sim"]:::ext

  key --> action
  action -->|"tractionControl.slot1.increase"| cmd
  cmd -->|"sent, waiting<br/>or not-sent"| action
  cmd --> table
  table --> api
  table --> bind
  table --> chat
  table --> none
  api --> sim
  bind --> sim
  chat --> sim

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
```

`SimCommander` is the interface in `sim-contract`. iRacing's is `createIracingCommander` in `deck-iracing`, built by `deck-core`'s `createRoutedCommander` over the table `IRACING_ROUTES`. A binding goes through `deck-core`'s binding dispatcher, so it can be a keyboard key or a SimHub role, as the user has set it. Each `api` or `chat` route needs a sender function, which the compiler asks for.

The answer is one of three words, and sending never throws. `waiting` means the command goes out once something under way has finished. `not-sent` means that nothing went out and nothing will, for example because no key is bound, there is no sim, or the sim's side turned the press away.

A command that takes a while, such as a replay jump, also reports its progress for each key: waiting, under way or failed. The busy mark on a key is drawn from that, because the jump goes on long after the answer has come.

The two halves are installed once, at startup, by `plugin-runtime`'s `initSim`. How to add a field or an intent, and how to move an action, is in [`packages/sim-contract/CLAUDE.md`](https://github.com/iracedeck/iracedeck/blob/master/packages/sim-contract/CLAUDE.md).

## Adding a sim or a device

A **second sim** brings its own packages and leaves the sim-neutral ones as they are. `plugin-runtime`, which starts whatever sim it is handed, stays as it is too. What has to change is the part of an action that works directly on iRacing ([What has moved](#what-has-moved)). A sim brings:

| Piece | Implements | iRacing's own |
| --- | --- | --- |
| A translator | Publishes the event catalog of `event-bus` | `sim-events-iracing` |
| A state source | A provider for every `SimState` group, given to `createSimStateSource` | `state-groups.ts` and `state-source.ts` in `sim-events-iracing`, `replay-state-group.ts` in `replay-engine`, and `camera-state-group.ts` in `deck-iracing` |
| A commander | A `SimRouteTable`, and a sender for each command of its own | `intent-routes.ts` and `iracing-commander.ts` in `deck-iracing` |
| A connection | `SimConnection` | `SimIRacingConnection` in `deck-iracing` |
| A product | `PluginProduct`: the pieces above and the actions, put together for the startup. A Race Engineer and a replay are optional | `iracingProduct` in `iracing-runtime` |

A plugin chooses its sim by the product it passes to `startPlugin` (see [Startup](#startup-one-composition-root) below). Logic that two sims would share, such as the race around the player or what is learned about a track, is already in sim-neutral packages (`race-model`, `track-data`) that a translator calls.

A **new deck device** is an adapter package that implements `IDeckPlatformAdapter`, plus a plugin of its own around it. The actions, the bootstrap and the Race Engineer stay as they are. Besides the adapter it needs:

- a client for the host's protocol, and a log file if the host keeps none;
- a plugin shell over `plugin-runtime`, with its manifest and its `platform-features.json` ([feature flags](/docs/development/feature-flags/));
- an entry in `plugin-build`'s `PLATFORMS`, and one in the `HOST_EXTRAS` of `iracing-runtime`'s action-registration test;
- a bridge script in `pi-components`, if the host's Property Inspector does not speak the Elgato protocol.

## Which package to open

| To change | Open |
| --- | --- |
| What an action shows or does | `iracing-actions`, one folder per action |
| Its Property Inspector | The `.ejs` template in that folder; the shared parts are in `pi-components` |
| How keys and dials behave everywhere | `deck-core` |
| What a sim value means on iRacing | `sim-events-iracing` |
| How a command reaches iRacing | `deck-iracing`, and `replay-engine` for the replay |
| When the Race Engineer speaks | `audio-scenarios` |
| Which words and clips a voice uses | The voice's script and clips, in `audio-assets` |
| Gaps and the cars around the player | `race-model` |
| What is learned about a track | `track-data`, and `track-store` for the file |
| Global settings | `settings`, and `settings-window` for the window |
| How one deck host talks to us | Its `deck-adapter-*` package |
| What starts when | `plugin-runtime` |
| What iRacing starts at each step, and which actions are registered | `iracing-runtime` |

The full list with every import is under [Package dependency map](#package-dependency-map).

## Inbound: telemetry → semantic events

The **translator**, `sim-events-iracing`, turns iRacing telemetry into events. It gets every tick from the SDK controller, compares it with the one before, and publishes a **semantic event** when something meaningful has changed. An event is named for what it means in racing (`flag.yellow.raised`, `lap.completed`), not for the telemetry it came from.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  ir["iRacing<br/>shared memory"]:::ext
  sdk["iracing-sdk<br/>SDKController"]:::sim
  trans["sim-events-iracing<br/>compares with the last tick"]:::sim
  bus(["event-bus"]):::seam
  prt["plugin-runtime<br/>feeds the replay and<br/>track records"]:::core
  re["audio-scenarios<br/>Race Engineer"]:::audio
  usage["usage-data<br/>when the user opts in"]:::core

  ir -->|"polled"| sdk
  sdk -->|"tick"| trans
  trans -->|"flag.yellow.raised"| bus
  bus --> prt
  bus --> re
  bus --> usage

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
  classDef audio fill:#23804a,color:#fff,stroke:#185a34;
```

No action subscribes to the bus. A key shows what is true now, which is the state's job; the bus says what has just happened.

## What the event bus provides

- **A typed catalog.** About 100 events in families: pit lane and stops, flags and cautions, starts, pit service, tires, car control, incidents, positions and gaps, laps, fuel, radar, session, sim state, and the replay record.
- **Publishers and subscribers that don't know each other.** You can add a listener without touching the translator. A handler that throws never stops another one.
- **The latest raw telemetry on each event**, in a generic field. It is a way out for code that needs the whole picture, and it is not sim-neutral (see the leaks below).

Some payloads are empty and some are rich records:

```text
flag.yellow.raised          → { scope: "local" | "full" }
fuel.lapsLeft.crossed       → { count, lapsLeft }
overtake.completed          → { position, previousPosition, gapBehindMeters?, isLeader, … }
```

Two events describe the screen rather than the race, so that everything that makes sound can stop without knowing iRacing. `sim.pauseChanged` says the sim was paused or resumed, and `sim.liveViewChanged` says the live view of the driver's car has left the screen or come back.

Every event name with its exact payload is in [`event-bus/src/event-catalog.ts`](https://github.com/iracedeck/iracedeck/blob/master/packages/event-bus/src/event-catalog.ts). The types are the source of truth, and this page does not copy them.

## Outbound: images to the device, commands to the sim

Two paths leave the actions. The **render path** turns a value into an image on a key. The **command path** turns a press into something the sim does.

### The render path

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  action["iracing-actions<br/>draws an SVG"]:::core
  funnel["BaseAction in deck-core<br/>adds the shared looks"]:::core
  seam(["IDeckPlatformAdapter"]):::seam
  adp["the host's adapter<br/>SVG to PNG"]:::adp
  dev["keys and dials"]:::ext

  action --> funnel --> seam --> adp --> dev

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
  classDef adp fill:#117a68,color:#fff,stroke:#0b5548;
```

An action builds an SVG with `icon-composer` and hands it to `BaseAction`. One funnel there adds what every key shares: the disconnected look and the deprecation badge. A dial's screen has a funnel of its own that adds the badge. The image crosses the device seam as SVG, and the adapter turns it into PNG with `deck-core`'s rasterizer service, so a key looks the same whichever host draws it.

### The command path

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  dev["keys and dials"]:::ext
  adp["the host's adapter"]:::adp
  seam(["IDeckPlatformAdapter"]):::seam
  wrap["deck-core<br/>event order and wrappers"]:::core
  action["iracing-actions<br/>the action"]:::core
  contract(["sim-contract"]):::seam
  out["deck-iracing<br/>commands for iRacing"]:::sim
  kb["bound key<br/>or SimHub role"]:::core
  ir["iRacing"]:::ext

  dev -->|"press"| adp
  adp --> seam
  seam --> wrap
  wrap --> action
  action -->|"an intent"| contract
  contract --> out
  action -.->|"what only<br/>iRacing has"| out
  action -.-> kb
  out --> kb
  out --> ir
  kb --> ir

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
  classDef adp fill:#117a68,color:#fff,stroke:#0b5548;
```

An adapter hands every event of a key or dial to `deck-core`'s `ContextEventOrder` first. It keeps a key's setup, settings changes and removal in the order they arrived, and drops events for a key that is no longer on the device. A press then passes through five wrappers before it reaches the action, from the outside in:

1. `withUsageCounting`, from `usage-data`, counts the press if the user has opted in.
2. `withWindowFocus` brings the sim's window to the front if the key's settings ask for it.
3. `withPressSounds` plays the press sound that fits the press the action declares: a tap, a hold, or one decided on release.
4. `withHoldsEnded` ends what an action holds through an intent once the key or dial is let go or leaves the screen. It also ends when the sim goes away.
5. `withSimState` puts the neutral state on the event as `ird`.

An action on the contract then sends an intent. One that is not yet on it picks the mechanism itself: an SDK command through `getCommands()` where there is one, otherwise a bound key, or a chat macro.

### The settings path (the settings window and the Property Inspectors)

This path has nothing to do with the sim. The plugin owns its global settings: they live in one JSON file per deck host, and `settings` is the only writer. The settings window and every Property Inspector change them through a small web server inside the plugin, the `settings-window` package.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  win["Settings window<br/>in a browser"]:::ext
  pi["Property Inspectors<br/>in the deck app"]:::ext
  srv["settings-window<br/>server on 127.0.0.1"]:::core
  gs["settings<br/>the only writer"]:::core
  file["global-settings.json<br/>one per deck host"]:::ext
  host["the deck host"]:::ext

  win <-->|"global settings"| srv
  pi <-->|"global settings"| srv
  srv <--> gs
  gs <--> file
  gs -->|"a copy and the server's<br/>address, once per start"| host
  host <-->|"the address, and the<br/>key's own settings"| pi

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
```

- **The window** reuses the Property Inspector's components and speaks the same protocol to the server. Whatever it wants the plugin to do, such as playing a sound preview, goes through one command handler that checks it.
- **A Property Inspector** is opened by the deck host, so it asks the host once where the server is and talks to the server from then on. If it can't reach the server it falls back to the host and still shows its settings.
- **A key's own settings** stay with the deck host and never go through the server.
- **The deck host's copy** of the global settings is read once, to bring an old installation across, and written once per start.
- **The way out to the web** is short. `app-updates` asks iracedeck.com whether there is a newer version and `voice-packs` downloads voices from there. Usage data, below, is sent only if the user opts in.

The security of the server and the details of the store are in the repository rules [`settings-window.md`](https://github.com/iracedeck/iracedeck/blob/master/.claude/rules/settings-window.md) and [`global-settings.md`](https://github.com/iracedeck/iracedeck/blob/master/.claude/rules/global-settings.md).

### The usage data path (opt-in)

If the user turns it on, the plugin sends a small report once a day: how it was used, and an anonymous note for each sim session. It is off by default, and the settings window shows exactly what would be sent.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  press["presses, warnings,<br/>callouts heard"]:::ext
  sim["UsageSim<br/>the session, built by<br/>iracing-runtime"]:::sim
  client["usage-data<br/>counts, seals the day, sends"]:::core
  file["usage-data.json"]:::ext
  fn["usage-endpoint<br/>Cloud Run function"]:::core
  bq["BigQuery, in the EU"]:::ext

  press --> client
  sim --> client
  client <--> file
  client -->|"one report a day"| fn
  fn --> bq

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
```

Three packages carry it. `usage-report` is the format both ends check against, `usage-data` is the client in the plugin, and `usage-endpoint` is the server, which is in no plugin. The client imports no sim package: it reads the sim through `UsageSim`, which `iracing-runtime` fills, and everything else through `UsageSources`, which `plugin-runtime` fills. It declares both.

The install report and the session reports are kept apart at every step, because together they could be matched against public race results. The install report names no track or car, and a session report carries no ID and no usage count. The full design is in the [usage data spec](https://github.com/iracedeck/iracedeck/blob/master/docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md).

## The replay record

The plugin keeps a small file for each session it sees, so that a replay opened days later still finds its markers, laps, race starts, sessions and incidents. The live session and the saved replay carry the same `SubSessionID`, and the file is named after it.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  trans["sim-events-iracing<br/>replay recorder"]:::sim
  bus(["event-bus"]):::seam
  prt["plugin-runtime<br/>replay phase"]:::core
  store["replay-store"]:::core
  file["session file<br/>one folder per deck host"]:::ext
  acts["iracing-actions<br/>replay actions"]:::core
  eng["replay-engine"]:::sim
  ir["iRacing's replay"]:::ext

  trans -->|"replay.lapStarted and others"| bus
  bus --> prt
  prt -->|"records"| store
  store <--> file
  acts -->|"presses, markers too"| eng
  eng <-->|"markers and recorded frames"| store
  eng -->|"one command at a time"| ir

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
```

- **Recording.** The replay recorder in `sim-events-iracing` runs beside the translator with a state of its own. It publishes `replay.*` events, and `plugin-runtime` hands each to `replay-store`. A subscriber in `deck-iracing` opens and closes the file as the session changes.
- **Storing.** `replay-store` knows nothing about iRacing. The folder is per deck host, because each plugin process writes the whole file back.
- **Driving the replay.** iRacing has one replay, and a command sent during a jump ends that jump in the wrong place. So every replay command goes through one gate in `replay-engine`, which also holds the replay's speed and the jumps under way. An action reaches it through the neutral contract; the three old replay actions still do directly. It imports no deck package and no settings; `iracing-runtime` hands it what it needs.

## The track data

iRacing says that a car is approaching the pits or on pit road, but not where on the track that begins. The plugin learns such facts by watching, and remembers them per track: the pit-lane landmarks, the player's fuel use per lap, and which cars drive through the pit zone without stopping.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  trans["sim-events-iracing<br/>reads the cars, live and in the car only"]:::sim
  model["track-data<br/>learns and judges"]:::core
  bus(["event-bus"]):::seam
  prt["plugin-runtime<br/>track store phase"]:::core
  store["track-store<br/>on shared-file-store"]:::core
  file["track file<br/>shared by every deck host"]:::ext

  trans <-->|"samples, and what<br/>they add up to"| model
  trans -->|"pitLane.landmarkLearned<br/>pitLane.zoneClipped<br/>fuel.lapRecorded"| bus
  bus --> prt
  prt --> store
  store <-->|"merged on every write"| file
  store -.->|"what earlier sessions learned"| trans

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
```

The work is split at the sim's edge. `sim-events-iracing` notices that a car has crossed from one state to another and throws away the crossings that a tow or a reset causes. `track-data` knows no sim: it turns those samples into a landmark, and into a judgement such as "the player is slowing for the pits". A landmark counts once two samples agree, and a callout that finds none stays silent.

The file is shared by every deck host, because a pit lane is a fact about the track. Two plugins may write it at once, so `shared-file-store` merges on every write. The replay record can't do that: merging would bring back markers the user has deleted.

## The Race Engineer branch

The Race Engineer listens to the bus and speaks. It has two halves that meet by name. The **code** says when a callout may fire and what it may interrupt; that is its contract. The **voice pack** says which words and clips it uses, in a script called `callouts.json`.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  bus(["event-bus"]):::seam
  site["iracedeck.com<br/>voice catalog"]:::ext
  rt["race-engineer-wiring<br/>SimRuntime: the reads<br/>of the running sim"]:::audio
  scen["audio-scenarios<br/>contracts and engine"]:::audio
  packs["voice-packs<br/>installs, updates, scans"]:::audio
  disk["installed voices<br/>clips and callouts.json"]:::ext
  svc["audio-service<br/>buses and volumes"]:::audio
  nat["audio-native<br/>mixer"]:::audio
  spk["speakers"]:::ext

  bus -->|"what happened"| scen
  rt -->|"what is true now"| scen
  site --> packs
  packs <--> disk
  packs -->|"scripts and clip lists"| scen
  scen -->|"clip by clip"| svc
  disk -->|"clips"| svc
  svc --> nat
  nat --> spk

  classDef ext fill:#33404d,color:#fff,stroke:#1d262e;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef audio fill:#23804a,color:#fff,stroke:#185a34;
```

- **Voices are always packs.** A plugin ships only the radio sounds. `voice-packs` installs the `default` voice at the first start and keeps the packs from the catalog up to date. A user can also drop in a pack by hand.
- **Scripts can't add behaviour.** A script picks from a vocabulary of values and conditions that the code registers. It can leave a callout out, but it can't change when one fires.
- **`callout-script` is a package of its own**, so that the engine, the pack scanner and the clip generator can check the same format without importing each other.
- **`callout-settings` lists every callout's on/off setting once.** The settings schema, the engine and the settings window's checkboxes are all built from that list.

A pack author's view is in the [Voice Packs](/docs/voice-packs/) pages. Everything a new callout needs, step by step, is in the repository's `callout` skill.

## Startup: one composition root

Every plugin starts the same way. Its `plugin.ts` builds the host's adapter and calls `startPlugin` in `plugin-runtime` with two things: the **host**, which is the deck software it runs in, and the **product**, which is what it is for. All three plugins pass the same product, `iracingProduct` from `iracing-runtime`. `startPlugin` then runs thirteen phases in a fixed order. A phase takes what it needs from earlier ones as arguments, so it can't run too early.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  product["iracing-runtime<br/>iRacing's product"]:::sim
  shell["plugin.ts<br/>calls startPlugin(host, product)"]:::plugin
  p1["1. initCore<br/>config, log, the sim's<br/>connection, event bus"]:::core
  p2["2. initTrackStore"]:::core
  p3["3. initSim<br/>the sim's state and commander"]:::core
  p4["4. initInput<br/>keyboard, clipboard, rasterizer"]:::core
  p5["5. initAudio"]:::audio
  p6["6. initVoicePacks<br/>with a Race Engineer"]:::audio
  p7["7. initRaceEngineer<br/>with a Race Engineer"]:::audio
  p8["8. initUsageData"]:::core
  p9["9. initSettings<br/>store and settings window"]:::core
  p10["10. initReplay<br/>with a replay"]:::core
  p11["11. registerActions"]:::core
  p12["12. startServices"]:::core
  p13(["13. adapter.connect()"]):::seam

  product --> shell
  shell --> p1 --> p2 --> p3 --> p4 --> p5 --> p6 --> p7 --> p8 --> p9 --> p10 --> p11 --> p12 --> p13

  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
  classDef audio fill:#23804a,color:#fff,stroke:#185a34;
  classDef plugin fill:#33404d,color:#fff,stroke:#1d262e;
```

A product has four parts: the sim, its actions, and, if it has them, a Race Engineer and a replay. Without one of the last two, its phases don't run.

The sim is started in steps, each in the phase where the order needs it: it connects in `initCore`, makes its state and commander in `initSim`, builds its keyboard, clipboard and pointer in `initInput`, and starts following its process in `startServices`. `initSim` installs the state source and the commander in `deck-core`, right after the sim starts reading. It also returns the running sim, which gives each other reader an interface of its own:

| Interface | Declared by | Read by |
| --- | --- | --- |
| `SimRuntime` | `race-engineer-wiring` | The Race Engineer: live positions, gaps, the caution and so on, 31 reads in all, plus the tick and the neutral state source |
| `HostSim` | `plugin-runtime` | A plugin's own extension, such as Stream Deck's profile switch by session kind |
| `UsageSim` | `usage-data` | The usage data client |

These interfaces keep the readers off iRacing's packages by name, though many of the values in `SimRuntime` still have iRacing's types.

No phase knows that the sim is iRacing. What a phase needs of it, such as whether it is running, the words for a banner or the actions to register, comes from the product. `iracing-runtime` only puts iRacing's packages together; what happens in a phase stays in `plugin-runtime`.

A plugin never tests for the name of its host. What differs comes through the adapter, or through the optional `PluginExtension`, which only Stream Deck has today. The orderings inside each phase are in [`plugin-structure.md`](https://github.com/iracedeck/iracedeck/blob/master/.claude/rules/plugin-structure.md).

## Package dependency map

The drawings above show what flows at runtime. This one shows **imports**: an arrow means "imports". Each box is a group of packages, and arrows only point down. A box may also import anything further down its own arrows, and those arrows are left out.

```mermaid
%%{init: {"flowchart": {"wrappingWidth": 280}}}%%
flowchart TB
  plugins["The three plugins"]:::plugin
  product["iracing-runtime"]:::sim
  root["plugin-runtime"]:::core
  actions["iracing-actions"]:::core
  feedback["audio-feedback"]:::audio
  adapters["deck-adapter-elgato,<br/>-mirabox, -ulanzi"]:::adp
  ire["race-engineer-wiring<br/>audio-scenarios"]:::audio
  usage["usage-data"]:::core
  ir["deck-iracing, sim-events-iracing<br/>replay-engine, iracing-sdk<br/>iracing-native"]:::sim
  voice["voice-packs, audio-assets<br/>audio-service, audio-native"]:::audio
  dc["deck-core"]:::core
  seams(["event-bus<br/>sim-contract"]):::seam
  svc["settings, settings-window<br/>app-updates, diagnostics<br/>replay-store, track-store<br/>shared-file-store"]:::core
  models["track-data<br/>race-model"]:::core
  reg["callout-settings<br/>callout-script"]:::audio
  leaf["app-constants, fetch-utils<br/>persisted-file, usage-report<br/>icon-composer, icons<br/>rasterizer, template-engine"]:::core

  plugins --> product
  plugins --> adapters
  product --> root
  product --> actions
  root --> ire
  root --> usage
  root --> feedback
  actions --> ire
  actions --> usage
  actions --> feedback
  feedback --> dc
  feedback --> voice
  ire --> ir
  ire --> voice
  adapters --> dc
  usage --> dc
  ir --> dc
  dc --> seams
  seams --> leaf
  dc --> svc
  svc --> models
  svc --> reg
  svc --> leaf
  voice --> reg
  voice --> leaf

  classDef seam fill:#8e44ad,color:#fff,stroke:#5e2d73,stroke-width:3px;
  classDef sim fill:#b5651d,color:#fff,stroke:#7d4513;
  classDef core fill:#2468ad,color:#fff,stroke:#194a7c;
  classDef audio fill:#23804a,color:#fff,stroke:#185a34;
  classDef adp fill:#117a68,color:#fff,stroke:#0b5548;
  classDef plugin fill:#33404d,color:#fff,stroke:#1d262e;
```

What the shape tells you:

- **`deck-core` imports no sim package.** `deck-iracing` sits above it and fills its interfaces. A second sim adds a package beside `deck-iracing` and leaves `deck-core` alone.
- **`settings` sits below `deck-core`** and never imports it. It declares the little it needs from a deck host as `SettingsHost`, which `IDeckPlatformAdapter` extends.
- **`template-engine` is one of the small packages at the bottom.** It fills in the `{{variables}}` a user types into a title, a Telemetry Display or a chat message, and it knows no sim. The sim hands `deck-core` its own variables through `SimConnection`, and `deck-core` combines them with any the deck layer adds, so every key reads the same ones. The neutral state is one of those: every single value in it is a variable under `ird`, such as `{{ird.car.speed}}`, and the [Template Variables](/docs/features/template-variables/) page lists them from the same catalog.
- **`rasterizer` is imported only by `plugin-runtime`**, which hands its render function to `deck-core` at startup. A graphics library that fails to load can then never stop the plugin: the keys go out as SVG instead.
- **The bottom packages are small on purpose.** They hold what several packages above must agree on without importing each other.

### Every package and what it imports

`logger` is left out: nearly every package imports it, and it imports nothing. So are dependencies that only a build or a test uses, such as `plugin-build`, which builds all three plugins.

| Package | Imports |
| --- | --- |
| **Plugins** | |
| `iracing-plugin-stream-deck` | `app-constants`, `deck-adapter-elgato`, `deck-core`, `iracing-actions`, `iracing-runtime`, `plugin-runtime`, `settings` |
| `iracing-plugin-mirabox` | `deck-adapter-mirabox`, `iracing-runtime`, `plugin-runtime` |
| `iracing-plugin-ulanzi` | `deck-adapter-ulanzi`, `iracing-runtime`, `plugin-runtime` |
| **Startup and wiring** | |
| `plugin-runtime` | `app-constants`, `app-updates`, `audio-assets`, `audio-feedback`, `audio-native`, `audio-scenarios`, `audio-service`, `callout-script`, `deck-core`, `diagnostics`, `event-bus`, `rasterizer`, `replay-store`, `settings`, `settings-window`, `sim-contract`, `track-store`, `usage-data`, `usage-report`, `voice-packs` |
| `iracing-runtime` | `app-constants`, `audio-scenarios`, `deck-iracing`, `event-bus`, `iracing-actions`, `iracing-native`, `iracing-sdk`, `plugin-runtime`, `race-engineer-wiring`, `replay-engine`, `settings`, `sim-events-iracing`, `usage-data` |
| `race-engineer-wiring` | `audio-scenarios`, `callout-settings`, `event-bus`, `race-model`, `settings`, `sim-contract`, `sim-events-iracing` |
| **Device adapters** | |
| `deck-adapter-elgato` | `app-constants`, `deck-core` |
| `deck-adapter-mirabox` | `app-constants`, `deck-core` |
| `deck-adapter-ulanzi` | `app-constants`, `deck-core` |
| **Actions and the deck layer** | |
| `iracing-actions` | `app-constants`, `audio-feedback`, `audio-scenarios`, `audio-service`, `deck-core`, `deck-iracing`, `diagnostics`, `event-bus`, `icon-composer`, `icons`, `iracing-sdk`, `replay-engine`, `settings`, `sim-contract`, `sim-events-iracing`, `template-engine`, `track-data`, `usage-data` |
| `deck-core` | `app-constants`, `icon-composer`, `settings`, `sim-contract`, `template-engine` |
| **iRacing** | |
| `deck-iracing` | `app-constants`, `deck-core`, `iracing-sdk`, `race-model`, `replay-engine`, `replay-store`, `settings`, `sim-contract`, `template-engine` |
| `sim-events-iracing` | `event-bus`, `iracing-sdk`, `race-model`, `sim-contract`, `track-data` |
| `replay-engine` | `app-constants`, `iracing-sdk`, `replay-store`, `sim-contract` |
| `iracing-sdk` | `app-constants`, `iracing-native`, `race-model`, `template-engine` |
| `iracing-native` | nothing |
| **Seams** | |
| `event-bus` | nothing |
| `sim-contract` | `app-constants` |
| **Models** | |
| `race-model` | nothing |
| `track-data` | nothing |
| **Audio** | |
| `audio-scenarios` | `app-constants`, `audio-service`, `callout-script`, `callout-settings`, `event-bus`, `iracing-sdk`, `race-model`, `sim-events-iracing` |
| `audio-feedback` | `audio-service`, `deck-core`, `settings` |
| `voice-packs` | `app-constants`, `callout-script`, `fetch-utils`, `persisted-file` |
| `audio-assets` | `callout-script` |
| `audio-service` | `audio-native` |
| `audio-native` | nothing |
| `callout-script` | nothing |
| `callout-settings` | nothing |
| **Settings, files and services** | |
| `settings` | `app-constants`, `callout-script`, `callout-settings`, `persisted-file`, `usage-report` |
| `settings-window` | `app-constants`, `app-updates`, `callout-script`, `settings` |
| `app-updates` | `app-constants`, `fetch-utils` |
| `diagnostics` | `app-constants` |
| `replay-store` | `app-constants`, `persisted-file` |
| `track-store` | `persisted-file`, `shared-file-store`, `track-data` |
| `shared-file-store` | `persisted-file` |
| `persisted-file` | nothing |
| **Usage data** | |
| `usage-data` | `app-constants`, `deck-core`, `event-bus`, `fetch-utils`, `settings`, `usage-report` |
| `usage-report` | nothing |
| `usage-endpoint` | `usage-report` |
| **Shared basics and icons** | |
| `app-constants` | nothing |
| `fetch-utils` | nothing |
| `icon-composer` | nothing |
| `icons` | nothing |
| `rasterizer` | nothing |
| `template-engine` | nothing |
| **Build and tools** | |
| `plugin-build` | `app-constants`, `audio-assets`, `pi-components` |
| `pi-components` | nothing |
| `scenario-harness` | `audio-assets`, `audio-native`, `audio-scenarios`, `audio-service`, `callout-script`, `deck-core`, `event-bus`, `iracing-sdk`, `race-engineer-wiring`, `race-model`, `settings`, `sim-contract`, `sim-events-iracing`, `voice-packs` |
| `website` | nothing |

`pi-components` runs in the browser. Its bundle takes in `app-constants` and `fetch-utils`, and its build refuses any other package of ours, so that no Node code can slip in. The list of callouts comes from `callout-settings` while the templates are built. `usage-endpoint` is deployed on its own and is in no plugin.

Lint rules hold these boundaries. A package on the sim-neutral list in `eslint.config.js` may import only others on that list, a plugin shell takes its sim only as the product from `iracing-runtime`, `plugin-runtime` may import neither a sim package nor anything written for iRacing, and `scripts/cross-package-reach.test.mjs` finds the paths that lint can't see. The website is on the list as well: it draws its icon samples with the actions' own code, so a dial's drawing lives in a `*-dial-render.ts` file that imports no sim package.

## Seams & where the abstraction leaks

Each seam asks more of whoever fills it than the right types.

- **`event-bus`:** publish an event once, when the change happens. Leave what every sim would decide the same way to `race-model` and `track-data`.
- **`sim-contract`:** interpret a value once, where the field is filled, and answer every intent, if only with "can't".
- **`SimConnection`:** a subscriber that throws must not stop the others, nor throw back at the caller. The error boundary in `logger` does this. The sim names the groups of template variables it answers, and startup fails if one is also `deck-core`'s. Each sim also chooses how long it must be gone before keys show the disconnected look; for iRacing that is five seconds.
- **`IDeckPlatformAdapter`:** send every event of a key through `ContextEventOrder`, and say whether messages to and from the Property Inspector are routed. An adapter must run `deck-core`'s shared contract tests, and a repository test fails one that doesn't.

Saving a key's settings is a contract on the inside. Actions write them only through `BaseAction`'s functions, which never undo a change the user has just made, and `scripts/settings-write-funnel.test.mjs` fails any other write. The details are in [`packages/deck-core/CLAUDE.md`](https://github.com/iracedeck/iracedeck/blob/master/packages/deck-core/CLAUDE.md).

These are the places where the picture on this page doesn't hold yet.

### Actions read iRacing directly

Counted on 2026-12-31: 6 action files read iRacing's SDK controller. Of these, three are classes built on `SimIRacingAction` (Chat, Race Admin and Replay Navigation), and three are helpers: Race Admin's commands, Camera Controls' Auto Group and Telemetry Control's snapshot. 5 files call `getCommands()`.

### The Race Engineer reads iRacing's shapes

The catalog no longer calls the translator: it reads the sim only through what it is handed. But the values it gets are still iRacing's. Counted on 2026-12-29 in `audio-scenarios`:

- 18 files import types from `sim-events-iracing`;
- 13 files use helpers from `iracing-sdk` on telemetry;
- 15 files read the raw tick through `getLatestTelemetry`;
- 14 places cast an event's telemetry to iRacing's type, unchecked.

`scripts/sim-use-list.test.mjs` keeps this from growing. It lists by name every file of `iracing-actions` and `audio-scenarios` that imports an iRacing package, each with the reason why. It sees imports only, so a file that gets raw telemetry from a neighbour is not on it. New code is sim-neutral by default, as [`sim-agnostic.md`](https://github.com/iracedeck/iracedeck/blob/master/.claude/rules/sim-agnostic.md) says.

### Device differences around the adapter

- **Dial gestures.** Only a Stream Deck+ dial has touch, long press and push and turn. A [feature flag](/docs/development/feature-flags/), `dialExtendedGestures`, handles that at build time, outside the seam.
- **Dial screens** are on the seam. Each adapter reports the size of its dial's screen, or that it has none, and an action picks a drawing by that and never by the host's name.
- **Property Inspector messages.** Elgato's SDK can only reach a Property Inspector it has seen open, so that adapter holds the latest message until then. On every host, a Property Inspector asks for what it needs once it is listening.
- **`onHostReady` is optional.** Mirabox and Ulanzi report when their connection opens. Elgato's SDK queues what is sent before that, so its adapter has nothing to report.
- **Ulanzi uses Elgato's action IDs.** UlanziStudio doesn't check the prefix, so a second set of IDs was not needed.

### Windows only

`iracing-native` (keyboard and window) and `audio-native` (mixer) are native addons for Windows. On other systems they are replaced by mocks, so the plugin builds and its tests run there. See the [setup page](/docs/development/setup/).
