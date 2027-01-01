---
title: Pit Crew
description: Directional proximity radar driven by the iRaceDeck audio framework.
sidebar:
  badge:
    text: "3 modes"
    variant: tip
---

Pit Crew bundles iRaceDeck's pit-side audio into one Stream Deck action. It exposes **Race Engineer Toggle** (the default — flips the engineer voice on/off), **Radar** (directional proximity ticks when a car pulls alongside), and **Corner Names** (toggles the corner-name callouts, the sector-start calls or both in practice and test sessions, with a separate choice for a tap and a long press). The Race Engineer voice also speaks **Spotter** side-awareness calls ("car left", "three wide", "clear") — these are a voice callout family, not a separate mode (see [Spotter (side-awareness calls)](#spotter-side-awareness-calls) below).

Radar volume (Up/Down stepping) lives in the [Audio Controls](/docs/actions/audio-voice/audio-controls/) action under the **Radar** mode, alongside the **Race Engineer** volume buttons.

A Pit Crew key still set to the old **Radar Volume** mode keeps working, and keeps its `VOL +` / `VOL −` title with the volume percentage whatever the Settings window's **Show title text on key** setting says, because that title is the key's readout. New keys can't pick that mode; use Audio Controls → **Radar** instead.

Both the Race Engineer and Radar gates ship **off by default** so a fresh install stays quiet until you opt in. The first press of each toggle is what enables it; the on/off state is plugin-wide, so two Pit Crew buttons (e.g. one on a Stream Deck, one on a Mirabox) always agree.

## Modes

Select the mode from the **Mode** dropdown in the Property Inspector.

### Race Engineer Toggle

The default mode. Pressing the button flips `raceEngineerEnabled` in plugin-global settings (off by default). When off, both the engineer voice (Voice bus — messages, acknowledgments, toggle confirmations) and the pit ambience (Background bus — pit ambient loop and walkie-talkie SFX) are silenced synchronously, so any in-flight clip cuts off on the same key press. Radar ticks are unaffected — they have their own toggle. Re-enabling restores Voice to the configured Race Engineer Volume and Background to the configured Background Volume.

The engineer plays a short voice acknowledgment on every press — *"Okay, going silent."* when you disable it and *"Roger, resuming communication."* when you re-enable. The disable line plays through after the gate flips off (every other Voice clip silences immediately so it's the only thing you hear), then Voice mutes once the line finishes. A routine callout that comes due while *"Roger, resuming communication."* is playing waits for it instead of cutting it off; a safety call, such as a flag, still cuts in. Disable from **Race Engineer Callouts → Race Engineer Toggle** in the Settings window to keep the toggle silent.

The Settings window's **Race Engineer → Enabled** checkbox flips this same state, with the same acknowledgment, and its **On startup** setting decides what the engineer comes up as after a restart — see [Now versus on startup](/docs/getting-started/settings/#race-engineer-and-radar-now-versus-on-startup).

When iRacing telemetry first starts flowing — typically a few seconds after you launch iRacing with Race Engineer already enabled — the engineer fires a short *"<name>, radio check. Standing by."* line so you have audible confirmation that the plugin is talking to iRacing. This is a separate opt-in (**Race Engineer Callouts → Telemetry Connect**) from the toggle acknowledgment, so you can keep one and silence the other. The line re-fires on a real reconnect (iRacing closed and reopened, or a transient SDK drop) but not on repeated telemetry ticks within the same connected session. A session or race-start brief that comes due while the radio check is playing waits for it and plays right after it, rather than cutting it off. If the engineer is already talking when telemetry connects, the radio check is skipped, since hearing the engineer already confirms the connection.

#### Details

- **Dial:** No rotation support
- **Default binding:** None — button-driven feature, no keyboard binding
- **Telemetry-aware icon:** No — the status bar follows the current global flag
- **Title:** Hidden by default, so the artwork fills the key above the status bar. The Settings window's **Show title text on key** and title **Position** settings don't apply to this key; to show the title, set **Title Overrides → Show Title** to **Yes** in the key's Property Inspector, and it appears at the top of the key by default, clear of the status bar; a **Position** override on the key still moves it

### Radar

Toggles the directional proximity tick loop on/off. Pressing the button flips `radarEnabled` in plugin-global settings (off by default) and synchronously stops or starts the tick loop on `AudioChannel.Radar` (so a tick can't fire after the user already muted it). The status bar flips green ↔ red.

The Settings window's **Radar → Enabled** checkbox flips this same state, and its **On startup** setting decides what the radar comes up as after a restart — see [Now versus on startup](/docs/getting-started/settings/#race-engineer-and-radar-now-versus-on-startup).

#### Details

- **Dial:** No rotation support
- **Default binding:** None — button-driven feature, no keyboard binding
- **Telemetry-aware icon:** No — the status bar follows the current global flag
- **Title:** Hidden by default, so the artwork fills the key above the status bar. The Settings window's **Show title text on key** and title **Position** settings don't apply to this key; to show the title, set **Title Overrides → Show Title** to **Yes** in the key's Property Inspector, and it appears at the top of the key by default, clear of the status bar; a **Position** override on the key still moves it

### Corner Names

Toggles the [corner-name callouts](#corner-names-practice--test), the [sector-start calls](#sector-starts-practice--test), or both, from one key. A tap and a long press each have their own choice, so out of the box a tap switches the corner names and a long press switches the sector calls. The key flips the same two switches as the Settings window's **Race Engineer Callouts → Corner Names and Sectors → Corner names (practice/test)** and **Sector starts (practice/test)** checkboxes, so the key and the checkboxes always mirror each other — and unlike the other two toggles, both callouts ship **enabled** by default. The key follows the settings live, whichever surface changed them.

**Both** switches the two together: if either one is on, a press turns both off; if both are off, a press turns both on. A press on a key that shows something on therefore always silences the corner and sector calls, even when only one of them was on.

When a press acts depends on whether the key has a long press:

- **With a long press** (the default) — the key waits for you to let go. A tap acts as you release it, and a hold past the plugin-wide [Long-press threshold](/docs/getting-started/settings/#general) on the Settings window's **General** tab (default 500 ms) acts as the long press. The press is decided when you let go, so one press never does both.
- **Without one** — with **Long press toggles** set to **Nothing**, or to the same choice as **Tap toggles**, there is nothing to tell apart, so the key acts the moment it goes down and holding it does nothing more.

A Corner Names key you set up before these settings existed keeps toggling the corner names on a tap, and a long press on it now toggles the sector calls. Set its **Long press toggles** to **Nothing** if you want it to act on the press again.

The artwork and the default title follow what a tap toggles: the corner glyph and `CORNER NAMES` for **Corners**, a sector glyph and `SECTOR CALLS` for **Sectors**, and a combined glyph and `TRACK CALLS` for **Both**. The status bar shows every switch the key can flip, tap and long press together. When the key covers one switch, or covers both and they agree, the bar reads ON in green or OFF in red. When it covers both and they disagree, the bar splits in two, `CORNER` on the left and `SECTOR` on the right, each half green or red, and the border stays green because one of the calls is still on.

The engineer confirms each press with a short line for what the key switched, as long as the Race Engineer master is on:

- **Corners** — *"Roger that. Corner calls coming up."* / *"Copy that. Dropping the corner calls."*
- **Sectors** — *"Roger that. Sector calls coming up."* / *"Copy that. Dropping the sector calls."*
- **Both** — *"Roger that. Corner and sector calls coming up."* / *"Copy that. Dropping the corner and sector calls."*

The line says where the calls end up, so a **Both** press that silences a key showing one call on speaks the "dropping" line. All six are switched by the one **Race Engineer Callouts → Corner Names and Sectors → Toggle on/off acknowledgment** checkbox. A voice pack that has no recording of a line stays quiet for that press, and the switch still flips. With the Race Engineer master off, the toggle still flips the settings silently — but the corner and sector calls themselves stay quiet regardless of this key, because every engineer callout requires the master.

If the engineer is talking when you press the key, the confirmation cuts in at once (or as soon as the line ends, if it is [almost done](#let-a-line-finish)), and the line it interrupted picks up again right after it, unless that line was only worth saying in the moment. A safety call — a flag, or the spotter calling a car alongside — is never cut: the confirmation is skipped instead, and the key still flips the setting.

#### Details

- **Dial:** No rotation support
- **Default binding:** None — button-driven feature, no keyboard binding
- **Telemetry-aware icon:** No — the status bar follows the switches the key covers
- **Title:** Hidden by default, so the artwork fills the key above the status bar. The Settings window's **Show title text on key** and title **Position** settings don't apply to this key; to show the title, set **Title Overrides → Show Title** to **Yes** in the key's Property Inspector, and it appears at the top of the key by default, clear of the status bar; a **Position** override on the key still moves it

#### Setting: Tap toggles

What a tap switches. Default **Corners**.

- **Both** — the corner names and the sector calls together: off when either is on, on when both are off
- **Corners** (default) — the corner-name callouts
- **Sectors** — the sector-start calls

#### Setting: Long press toggles

What a hold past the Long-press threshold switches. Default **Sectors**. Choosing the same as **Tap toggles** works like **Nothing**.

- **Nothing** — no long press: the key acts the moment it goes down
- **Both** — the corner names and the sector calls together: off when either is on, on when both are off
- **Corners** — the corner-name callouts
- **Sectors** (default) — the sector-start calls

:::tip
With [Press Sounds](/docs/features/press-sounds/) set to **Long-press** or **Both**, you hear a double bleep when your hold reaches the threshold: let go then and you get the long press.
:::

## Global Audio Settings (shared across every Pit Crew button)

These apply to every Pit Crew button at once, so they live in the [Settings window](/docs/getting-started/settings/#race-engineer) on the **Race Engineer** tab rather than in one button's Property Inspector. Open it with the **iRaceDeck Settings** button directly under any iRaceDeck key's own settings.

- **Race Engineer Voice** — which voice the engineer speaks with. iRaceDeck's own voices come first: **iRaceDeck: Shawn**, which every install has, and **iRaceDeck: Shawn (Short callouts)**, the same engineer in radio shorthand, once you [install it](/docs/features/race-engineer-voices/#shawn-short-callouts) from the **Voice Packs** card. Any other voice pack you have installed follows. A change takes effect on the next callout. If the voice you chose is no longer installed, the engineer speaks with Shawn until it is back.
- **Your Name** — name the engineer addresses you by; resolves a clip from `voice/<voice>/names/`. Type to search the list, move with the arrow keys and press Enter to pick. **Generic callouts** come first (Boss, Champ, Driver and Mate), for when your own name isn't there, then **Names**. iRaceDeck's own voices know more than 600 names. A spelling said like another name in the list, such as Dominik, Geoff or Kris, plays that name's clips (Dominic, Jeff, Chris) in a voice that has none of its own for it; your pick is stored as you made it.
- **Call Other Drivers By** (`raceEngineerCallDriversBy`) — **First name** (default) or **Car number**, for how the engineer refers to another driver in the [briefing](#briefing-races) and in the [gap](#gap-callouts-car-ahead--car-behind), [sector](#sector-comparison-races), [fastest lap](#fastest-lap-of-the-race) and [penalty flag](#opponent-penalty-flags-races) calls, and in the call about [the car ahead after a pass](#the-car-ahead-after-a-pass). Without a recorded name, the briefing says the car ahead or behind, and the other calls say the car number.
- **Race Engineer Volume** (0–100, default 50) — slider + Test button for the engineer voice (`AudioBus.Voice`). Pressed while the engineer is talking, the test cuts in the same way as the [Corner Names](#corner-names) confirmation does. Sliding to 0 silences voice scenarios without disabling the Race Engineer feature.
- **Background Volume** (0–100, default 25) — slider + Test button for the pit ambience and walkie-talkie SFX (`AudioBus.Background`, which carries both the ambient loop and the radio open/close SFX). The Test button plays the selected voice's own radio frame around a short silence — minus whichever half you have switched off under **Radio Frame** (the **Radio beeps** and **Pit ambience** checkboxes on the same tab), so what you hear is what a real callout's frame will carry. A voice that defines no radio frame previews the built-in tick-open + ambient + tick-close instead. The test gives way to the engineer: pressed while he is talking it does nothing, and a callout arriving mid-test cuts it short. Defaults to 25 so it sits under the engineer voice cleanly out of the box; turn it up if you want a louder pit-lane atmosphere. Only takes effect while Race Engineer is enabled — when the engineer is off, Background is muted regardless of this value.
- **Let a Line Finish** (`raceEngineerLetLineFinish`) — **Off**, **Up to 1 second** (default) or **Up to 2 seconds**: how little the engineer must have left to say for a more important call to wait for him. See [Let a line finish](#let-a-line-finish).
- **Spotter calls always cut in** (`raceEngineerSpotterAlwaysCutsIn`, off by default) — calls about cars beside you never wait for a line to finish.
- **Quiet during Damage Report** (on by default) — after you press a [Damage Report](/docs/actions/audio-voice/ai-spotter-controls/#damage-report) key, the engineer waits 5 seconds so you can hear iRacing's own spotter. Calls about cars beside you still play.
- **Radar Volume** (0–100, default 50) — slider + Test button. Shared across every Pit Crew instance; the button lets you preview the left → right → both sequence without waiting for a live proximity event. Sliding to 0 mutes the radar without toggling the feature off. Radar Volume is also the level of iRaceDeck's other tones: the [pit road speeding](#pit-road-speeding) tick, the [pit exit beep](#pit-exit-beep), the [limiter on beep](#limiter-on-beep), and the [tick on every volume step](/docs/actions/audio-voice/audio-controls/#a-tick-on-every-step) of iRacing's voice chat, master and spotter volume from [Audio Controls](/docs/actions/audio-voice/audio-controls/) and [AI Spotter Controls](/docs/actions/audio-voice/ai-spotter-controls/#a-tick-on-every-step). The volume step tick never plays below 20, so it stays audible with Radar Volume at 0, and a Radar or Race Engineer volume step ticks at the level it sets rather than at this one. The slider itself makes no tick; use its Test button.
- **Output Device** — the audio device used for the iRaceDeck audio engine; shared globally across the plugin. The selection is persisted by the platform-stable device id (WASAPI endpoint ID on Windows), so it survives replug and Windows audio-preference changes — no need to re-pick after rebooting or moving the headset to a different USB port.

## Let a line finish

When something more important comes up, the engineer stops mid-sentence to say it. If he only has a moment left, he finishes the line first and says the new call straight after it. With the default setting that is a second at most. Under **Race Engineer** in the Settings window, **Let a Line Finish** sets how long he may need: **Up to 2 seconds** cuts off fewer lines, and **Off** always cuts in at once.

Some calls never wait, whatever you choose, because a second late is too late: the start lights, the green flag at a restart, the pit box countdown, the pit limiter and pit speeding calls, *"Watch for cars."* in the pit exit lane, a car right behind you when you rejoin, and the last call about a faster car. To add the spotter to these, turn on **Spotter calls always cut in**. The Radar ticks are never delayed.

## Race Engineer voice coverage

The lines quoted on this page are **Shawn**'s. **Shawn (Short callouts)** makes the same calls at the same moments in fewer words — *"Blue flag."*, *"Too far left."*, *"Leader's pitting."* — see [Race Engineer Voices](/docs/features/race-engineer-voices/#shawn-short-callouts).

When the engineer is enabled, the Pit Crew catalog calls out every flag transition the iRacing translator publishes:

- **Yellow** — scope-aware: full-course yellow ("pace car deployed") and local sector yellow ("mind the slow cars") play different lines. The full-course line is for a caution that comes out static, with no waving flag ahead of it. When the caution waves first — which is what happens on an oval — the **Caution waving** line below announces it instead and the [full-course caution](#full-course-caution) sequence takes it from there, so you no longer hear "pace car will be deployed" a minute and a half late, with the pace car already leading the field.
- **Yellow waving (local)** — a separate, more urgent line ("Local yellow waving — slow, hazard ahead!") for a waving local yellow, distinct from the static local yellow above.
- **Caution waving** — a separate, more urgent line ("Caution coming out!") for a waving full-course caution, distinct from the static full-course yellow above. It now waits its turn behind radio traffic already in progress instead of being dropped: in testing the spotter was mid-call when the caution came out, and the announcement was lost outright.
- **Yellow cleared** — engineer announces when a **local** yellow drops. It waits until every yellow-ish flag (static and waving, local and full) has stayed down for three seconds, so escalating a static yellow to its waving variant never triggers a false "all clear". It is deliberately local-only: a local yellow ends with no flag shown at all, so this line is the only way you learn the sector is clear. A full-course caution never ends that way — it ends with a restart, which the engineer now calls in its own right (see [Full-course caution](#full-course-caution)) — so no all-clear lands on top of the restart.
- **Green** — the green-flag call, with its own line for practice, qualifying and races. It stays quiet when iRacing gives the start signal together with the green, at the race start itself, and at every restart after a full-course caution, whether or not the start signal comes with it. [Start Lights](#start-lights) covers the race start, and the [full-course caution](#full-course-caution) sequence covers the restart.
- **Blue** — alternates between two recorded variants ("faster car approaching" / "check your mirrors").
- **White** — a two-stage final-lap alert in races: a heads-up when the white flag comes out (iRacing shows it while the leader is closing on the line to start the final lap — *"White flag. We're about to start the final lap."*), then *"This is the last lap."* as you cross start/finish and begin yours — leader included. If you cross while the heads-up is still playing, you keep just the heads-up (the two lines never talk over each other). Practice and qualifying keep their single raise-time line. A third stage covers everyone else in the field: when the OVERALL race leader starts their final lap — detected from lap counting, or in a timed race from the leader's first start/finish crossing after the clock expires — the engineer announces *"The leader is about to start their final lap."*, so you have advance notice even while your own white flag is still a lap or more away. It fires once per race (a new green flag — overtime, a restart — re-arms it) and stays silent if you ARE the leader or your own white flag is already up, since you'll hear your own heads-up instead. All three stages share the White callout toggle.
- **Crossed** — "Crossed flags." (leaders and tail-enders sharing the track at the halfway point).
- **Green held** — the green is being held a moment longer: a "green any second, get ready" heads-up as the field bunches up (several recorded variants).

The two race-formation / progression callouts above (Crossed, Green held) fire **in race sessions only, and only while you are in the car** — iRacing raises the grid flags while forming the race grid at the end of a qualifying session, so gating them to the race (and to being on track, not watching a replay or spectating the grid) keeps them from firing at the qualifying checkered. They are also silenced **after the race finishes** (the checkered / cool-down phases), so a late progression flag can't blurt out once the race is over.

**"Green held"** is the green lead-in itself — the engineer's heads-up (several recorded variants) that the field is bunching up and the green is seconds away. The call for the last pace lap of a rolling start used to sit in this list as **One pace lap to go**; it is **One lap to green** now, names the car you form up behind, and is covered under [Rolling Start](#rolling-start).

- **Red / Black / Debris** — single dedicated callout each.
- **Disqualify** — its own "Disqualified. Pull off." line, split out from the generic Black callout so a DQ reads distinctly.
- **Furled** — "Black flag furled." (a furled black flag: a slowdown penalty, given back on track by slowing down). Announced only after the flag has stayed up for a full second — a brief off-track excursion flashes iRacing's furled bit for about half a second, and that flicker stays silent. And if the call gets queued behind other radio traffic and the warning is withdrawn before it can play, it stays silent too — the engineer never announces a flag that's already gone.
- **Furled cleared** — "Black flag cleared." when an announced furled warning is withdrawn. It fires only if the furled callout actually played, so a transient flicker triggers neither callout.
- **DQ scoring invalid** — "DQ — scoring's off." (disqualification because scoring is invalid).
- **Checkered** — session-aware: practice, qualifying, and race finishes get distinct lines. In qualifying and races it's spoken as you take the flag at the start/finish line, not the moment the session ends — so on your final qualifying lap the call comes when you actually cross the line. In practice it's spoken immediately when the flag rises (the flag there just means the session is over). (In qualifying, if you're in the pits or out of the car when the checkered flies, it's spoken right away; driving into the pits after the flag also counts as done. In a race you take the flag at the line — even from pit lane.)
- **Meatball** — the only flag callout marked **urgent + preempt**: it cancels in-flight engineer chatter mid-message, since failing to pit on a meatball costs a black-flag penalty. All non-meatball flag callouts share a `flag` family so a newer flag preempts an older one.

Pit-service confirmations (fuel on/off, every tire-set selection, dry/wet compound switch, windshield-tearoff on/off, fast-repair on/off) continue to fire on the relevant Tire Service / Pit Service action presses.

When you switch iRacing's **autofuel** on or off, the engineer says so, and says what your fuel request is left at: *"Auto fuel is on. We're refueling at the next pit stop."*, *"Auto fuel is on. We're not refueling at the next pit stop."*, *"Auto fuel is off. The plan is still to refuel during the next pit stop."* or *"Auto fuel is off. We're not refueling at the next pit stop."* The third is the one worth listening for: autofuel sets the ordinary fuel request when it decides to fuel, so switching autofuel off can leave the car queued to refuel with nothing else to tell you. There is no "Got it." in front of any of them — that prefix answers a request you made, and this is the sim's doing.

iRacing can also switch autofuel on by itself as you reach the pit approach, clearing any fuel you queued by hand. You hear the same line there, once, which is how you learn your request is gone before you reach the box. If the engineer is already reading back your pit service, the line follows the readback. It is left out if your fuel plan has changed again by then, or if you are already in your box.

**While autofuel is armed, a change to the fuel request says nothing at all.** iRacing gives no way to tell a toggle you made from one autofuel made, so the engineer doesn't guess — and that silence is what keeps a session with autofuel from filling the radio with fuel confirmations nobody asked for. Your own fuel toggles with autofuel off are confirmed exactly as before, and the plan autofuel left you with is stated the moment autofuel goes off. A pit stop uses autofuel up as it begins, which switches it off; that is the sim's bookkeeping, so it is silent too.

The engineer also calls out every iRacing-reported pit-service status transition during the stop itself — "crew working", "all done", positioning corrections ("too far left, line it up", etc.), and "crew can't fix that this stop" — so you can keep your eyes on the windscreen and react by ear.

## When several calls come at once

The engineer speaks one line at a time. A call that comes up while he is talking, or while the spotter is calling a car alongside, waits its turn instead of being lost, and when several calls are waiting the more urgent one goes first. Calls that pile up in a busy moment, such as a crash that brings out a full-course caution, wait their turn instead of crowding each other out — unless one would come too late to still be news, as below.

Two things keep the radio from falling behind. A newer call replaces a waiting one that it makes out of date: a newer fuel estimate replaces the one still waiting, and a disqualification replaces a waiting black flag. And a call that can't be spoken within a few seconds of its moment is skipped, so you never hear a line about something that has already passed. News that stays true for longer waits longer: a penalty flag, the damage heads-up, the tire wear report and the pit service readbacks wait up to half a minute for the radio, the full-course caution calls up to twenty seconds, and an incident call ten seconds.

A call cut short by a more urgent one, such as the spotter calling a car alongside, is picked up again afterwards only within that same limit, counted from its moment rather than from the cut. Calls about gaps, positions and other cars' pit stops wait for two quiet seconds first, and come back only once. The [session-start](#session-start) and [race-start](#race-start) briefs are not repeated at all once cut short.

## Pausing iRacing and leaving the car

Pause iRacing and everything iRaceDeck plays for the race stops: the Race Engineer, the spotter, the radar and the pit beeps. A line the pause cuts off is dropped, not finished after you unpause, and so is every call that was waiting its turn. What you ask for yourself still plays while paused: a key's spoken acknowledgment, a [Session Info](/docs/actions/display-session/session-info/) readout and the Test buttons. When you unpause, the radar and the [pit road speeding](#pit-road-speeding) beeper come back at once if a car is still alongside or you are still over the limit, the spotter's reminder follows after its usual interval, and the engineer says nothing about the pause.

Opening a replay or getting out of the car lets the line being said finish, then drops the calls that were still waiting, since they were about the car you just left. A finished result is the exception: a lap time or the [race result](#race-end-final-result) still waiting for the radio plays after it, so climbing out during the checkered-flag call does not lose the result. The briefs and the start countdown that play while you sit in the garage are not affected.

## Start Lights

On a **standing start** the Race Engineer walks you through the gantry sequence so you can keep your eyes on the lights and your hands on the wheel. The moment the gantry shows its ready state the engineer says *"Lights. Get ready to go."*, and *"Go, go, go!"* the instant the lights drop and the race is live. Both calls are **critical and interrupt** any chatter in progress so nothing buries them at the most time-sensitive moment. (Nothing is spoken when the lights go solid red — by then the start is moments away and a callout would land too late to act on.)

During the pre-start countdown the engineer also speaks the numeric marks — *"Ninety seconds to race start."*, *"Sixty seconds to race start."*, *"Thirty seconds to race start."*, *"Ten seconds to race start."* — as the clock crosses each threshold. The countdown plays **even while you're out of the car** — in the garage, the session screen, or the in-session replay view — since it's exactly the "get in the car" reminder (watching a saved standalone replay stays silent). The gantry lines above stay in-car only: if you're not in the car when the lights come up, you've missed the start. The countdown is **standing-start only** and announces only the marks that genuinely fall inside the live countdown window, so a compressed procedure (a short pre-start, an AI race) that starts below a mark simply skips the higher numbers rather than blurting a stale burst.

On a **rolling start** there's no light gantry and no numeric countdown — the lead-in is the [Rolling Start](#rolling-start) sequence instead: *"Pace car's rolling."* with the car you form up behind as the field moves off, and **One lap to green** as the pace car begins the last lap of a two-lap formation. Then comes **Green held** as the field bunches up, *"Pace car's off."* when the pace car actually peels off to pit road a few seconds later, and *"Go, go, go!"* the moment the field is released. The **Green held** lines only warn that the green is coming: iRacing holds the green several seconds before the pace car leaves, so the pace car's exit gets its own call. That call shares its switch with the caution restart's, **Race Engineer Callouts → Caution → Pace car off**.

*"Go, go, go!"* belongs to the start of the race, and only to it. On the oval we tested, iRacing signals the **restart after a full-course caution** exactly the way it signals a start, which is why the go line used to speak there as well; it now stands down for the length of a caution and the [full-course caution](#full-course-caution) sequence calls the restart in its own words, after its own **Green held** heads-up. The **Green** flag callout stays quiet at both.

Two opt-ins live under **Race Engineer Callouts → Start Lights** in the Settings window, both on by default:

- **Start lights** — the get-ready line (standing starts) and the go line (the start of the race).
- **Start countdown** — the four numeric marks (ninety / sixty / thirty / ten).

## Rolling Start

On a **rolling start** the Race Engineer talks you through the formation, from the pace car pulling away until the green is held: who you form up behind, which lane you are in where there is one, and when the last pace lap begins. It is the help he gives under a [full-course caution](#full-course-caution), in the same words wherever the moment is the same.

What you hear, in the order it happens:

1. **The pace car pulls away.** *"Pace car's rolling."*, and the car you form up behind — by its number, spoken the way the sim spells it. On an **oval running double file** he names your lane as well: *"Inside line, behind car …"* or *"Outside line, behind car …"*. Anywhere else — and any time the grid is single file — there is no lane to name, so it is *"Form up behind car …"*. On pole you hear *"You're on pole — just you and the pace car."* On the outside of a double-file front row, with nobody ahead of you in your own line but somebody else on pole, you hear *"Nothing ahead of you but the pace car."*
2. **One lap to green.** On a formation that runs **two pace laps**, as the pace car crosses the line to begin the last one (your own crossing is the fallback when the pace car can't be tracked): *"One lap to green."* and the car ahead of you again — *"Take the inside line behind car …"* or *"Take the outside line behind car …"* on a double-file oval, *"Line up behind car …"* anywhere else. On pole it is *"One lap to green. You're leading them away."*, and on the outside of the front row a plain *"One lap to green."* These are the caution's own one-lap-to-green lines, so the start and a restart sound alike; they replace the five *"one pace lap to go"* lines the engineer used to rotate through here.
3. **The car ahead of you changes.** If the car you form up behind drops out of the formation, or iRacing moves another car into the slot ahead of you, he tells you the new one: *"Change — you're on the inside behind car …"*, *"Change — you're behind car …"*, or *"Change — you're at the front now, just the pace car ahead."*

From there the green lead-in takes over — **Green held**, *"Pace car's off."* and *"Go, go, go!"*, described under [Start Lights](#start-lights).

When you hear less, or nothing:

- **A multi-class start goes by your own pace car.** When each class has a pace car of its own, he follows the one just ahead of you as the formation begins. The other classes' pace cars are never called, and the first car of your class in each line is told there is only the pace car ahead. iRacing holds the green once, for the first class, so yours counts as held when your pace car reaches the same place on the track, which gives you the same notice.
- **A standing start has no formation.** None of this is spoken there, and the [Start Lights](#start-lights) gantry lines and countdown are unchanged.
- **A formation of one pace lap never hears "One lap to green".** It has no earlier lap for the call to follow, so the pace car pulling away is the only formation call before the green is held. (The engineer assumes a rolling start runs at most two pace laps.)
- **Where iRacing publishes no formation order, there is no car to name.** The same goes for a car ahead that the session cannot name. The pace-car call then falls back to one of five general lines — *"Pace car's rolling. Time to go, get moving and follow the car ahead."* and four more — and *"One lap to green."* is spoken plain.
- **A pass on track is not a change.** The engineer goes by the slots iRacing gives the grid, so a car passing another on track while iRacing keeps the slots where they were changes nothing. The sim's own on-screen *"catch up"* prompt doesn't count either. It can name a car further up your line, but iRacing doesn't publish it, and the car you form up behind is still the one in the slot ahead of you.
- **A change is called only when it is news.** He waits a second and a half for a shuffle to settle, and speaks only if the car ahead is then not the one he last named — so a car that slips out of place and straight back is not announced, and neither is a change the next call names anyway.
- **Nothing is spoken once the green is held.** The field rolls out side by side, so the spotter is often talking when these calls come up; they wait their turn behind him instead of being dropped. A call still waiting when the formation ends stays unsaid, so none of them lands on top of the launch.
- **No position is spoken.** Your grid position is in the [Race Start](#race-start) brief; the formation calls name the car and the lane only.

Like the caution calls, these follow iRacing's own formation order — the order the sim forms the grid up in — and are made in race sessions only, while you are live in the car.

Three opt-ins live under **Race Engineer Callouts → Rolling Start** in the Settings window, all on by default:

- **Pace car moving** — the call as the pace car pulls away, with the car you form up behind.
- **One lap to green** — the last pace lap of a two-lap formation. This switch used to be **One pace lap to go** under **Flags**; it has moved here and kept whatever you had it set to.
- **Car ahead changed** — the car you form up behind has changed during the formation. It is a separate switch from the caution's **Car ahead changed**, so turning the caution narration off does not silence the start.

## Full-course caution

When the whole track goes yellow, the Race Engineer talks you through it from the flag to the green — so you can keep your eyes up, find the car you belong behind, and know where you will be when the field is released. It works in every race, not only on an oval.

What you hear, in the order it happens:

1. **The caution comes out.** The announcement itself, as before — and it now waits its turn behind a call already in progress instead of being dropped.
2. **Who you line up behind.** A couple of seconds later, once iRacing has settled the order behind the pace car, the engineer names the car you form up behind — by its number, spoken the way the sim spells it, so `09` and `9` are never confused for one another. If there is nobody ahead of you in your own line, he tells you that instead.
3. **The pace car reaches the track.** A short heads-up, roughly twenty seconds after the flag.
4. **The leader catches the pace car.** From here the field bunches up from the front, so you are told to expect the cars ahead to slow: *"Leader's caught the pace car. Expect the cars ahead to slow."* You hear it once per caution, before the pace car has gathered the field. It is skipped when nobody but the pace car is ahead of you, and while you sit in your pit stall. On a road course, where *"Two to green"* is not called, it is what tells you that the field is gathering.
5. **Two to green.** About a minute and a half in, as the pace car finishes gathering the field, the engineer calls *"Two to green."* and names the car to follow. On a road course there is no such moment — iRacing shows one to go the instant the field is gathered — so this call is not made there.
6. **Another caution lap.** If the caution runs longer than the two laps it defaults to, you are told each time the field goes around again.
7. **One lap to green.** The last lap under caution, with the car ahead of you named again. On an **oval running double file** the engineer also tells you which lane you form up in, inside or outside. Anywhere else — and any time the field is single file — there is no lane to name, so he just names the car.
8. **Your position on the last lap.** About a third of the way around the last caution lap, your race position — *"We're currently P fourteen."* It is the number your display shows, not your place in the queue behind the pace car: a lapped car lined up ahead of you is still behind you in the race. If you are on pit road or out of the car at that moment, the call is skipped, like every position call. Like the other position calls, it holds the next twenty seconds: a pass straight after the restart can still get its reaction, but not a second position call.
9. **The pace car peels off.** About five seconds before the green, once *"One lap to green"* has been called. On a road course the pace car waits parked until the caution needs it and then rolls out through pit exit to deploy — that moment is announced as the pace car reaching the track, never as it leaving.
10. **The restart.** The green, called in its own right rather than borrowing the race start's line.

If the car ahead of you changes while the caution is still running — somebody pits, or the order is shuffled — the engineer tells you, so you are never left following a car that has gone. He says so only when the new car is not the one he last named: a car that slips out of place and is back within a couple of seconds is not news, and neither is a double-file re-form the one-lap-to-green call has already named (with that call switched off, the change tells you instead). A change never cuts another caution call short; it waits for the call in progress to finish.

**If you drop back from the car ahead, he tells you to close up.** Once the pace car has the field and the pack has had about ten seconds to settle, the engineer watches the gap to the car you line up behind. He judges it against how tightly the rest of the field is running, not against a fixed distance or time. When your gap has stayed well over twice the pack's own spacing for a few seconds you hear *"Close it up. Catch car …"*, *"Gap's opened. Close up on car …"* or *"You've dropped back. Catch up to car …"*. With only the pace car ahead of you in your line it is *"Close up on the pace car."* or *"You've dropped off the pace car. Close it up."* — and the pace car is allowed its usual longer lead, so the front of the field is not nagged for holding station. A car the session cannot name gets *"Close the gap to the car ahead."* or *"You've dropped back. Close it up."* No lane is named: your lane has not changed, and this call is about distance.

If the gap is still open thirty seconds later and you are not closing it, he reminds you — *"Still a gap. Close up on car …"* or *"Keep closing. You're still off the back of car …"* — at most twice for one gap. While you are closing he leaves you alone, and once you are back with the pack the matter is closed without a word. If the car ahead of you changes while the gap is open and stays changed for a few seconds, the count starts over and the next call names the new car; a car that drops out of your line for an instant and comes straight back changes nothing. This carries on through the last caution lap, which is exactly when being in place matters, and stops when the green is held.

He does not ask you to close up:

- **While the caution is still waving**, before the pace car has picked the field up. A field that is still slowing down has no spacing to judge you against.
- **For a gap that opens only for a moment** — the field re-forming double file, a car changing rows.
- **On pit road, and for about ten seconds after you leave it.** After a stop under caution you get the call once, naming the car to catch, if you are still off the pack when you are up to speed — and no reminders, because you are catching the field on purpose.
- **While you are being sent round to the tail** — a wave-around, a free pass, or the end of the line — until you have taken your place there. From then on you are an ordinary car in the queue again.
- **When the car you line up behind is nearer behind you than ahead.** You are ahead of your slot, and "catch" is the wrong word for a car you have to let by.
- **Once the green is held**, a few seconds before the pace car peels off, when gaps open on purpose — and after the green.
- **In a very small field** — fewer than six cars lined up, or fewer than seven once the field runs double file — where there are too few cars to say what normal spacing is.
- **In a rolling-start formation.** These calls belong to a caution.

A first call that has to wait for the radio is dropped if you have closed up by the time it could be spoken. A reminder never waits: if the radio is busy it is skipped, and the next one takes its place.

**No lap count is ever spoken beyond "two to green" and "one lap to green", and each only where iRacing shows a flag for it.** iRacing gives no warning that a caution has been extended: any admin in the session can add a pace lap, and nothing says so until the lap you expected to be the last one simply is not. So the engineer never promises a count past the flag in front of him, and reports each extra lap as it happens, which is the only honest thing he can tell you.

Who you line up behind, and which lane, come from iRacing's own caution order — the order the sim actually forms the field up in — rather than from the live race positions. The two can disagree for a lap or so after the caution comes out, and the caution order is the one that matches what you see out of the window. The position you are given on the last lap is the other way round: it is your race position, the same number your display shows, because the queue behind the pace car can put a lapped car ahead of you without it being ahead of you in the race.

### What changes while a caution is out

- **"Yellow cleared." no longer plays after a full-course caution.** That line exists for a local yellow, which ends with no flag shown at all and so is the only way you learn the sector is clear. A caution ends with the restart instead, which is now called in its own right — so the all-clear no longer lands a few seconds into the green. A yellow that stayed local still gets it, including one raised moments after a restart.
- **Your lap-time and position-change callouts stay quiet.** A pace lap is not a lap time, and the running order freezing while the official positions catch up to it is not a position lost — both used to be announced as though they were. That covers the lap that ends the caution too, which you complete a few seconds after the green. The position call on the last caution lap gives you your race position instead, once the order has settled.
- **The gap callouts and the every-3-laps race status stay quiet.** Behind the pace car a gap opens and closes for reasons that have nothing to do with pace, and the order is frozen, so neither *"We're gaining on the car ahead."* nor your position every third lap would be news. The race status also skips the lap that ends the caution, which you complete a few seconds after the green, and the first lap after the restart is treated like the opening lap of the race — see [Gap callouts](#gap-callouts-car-ahead--car-behind). A local yellow quiets neither, and Session Info's [Gaps display](/docs/actions/display-session/session-info/#gaps) keeps showing the live gaps throughout.
- **Pit open and pit closed calls are untouched.** Every change is still announced: whether the pits are open is exactly what you need to know under a caution.
- **The start lights' *"Go, go, go!"* no longer speaks at a restart.** The restart has its own call now, and its own switch.

Twelve opt-ins live under **Race Engineer Callouts → Caution** in the Settings window, all on by default — listed in full [below](#race-engineer-callouts-per-subject-opt-inout). The caution announcement itself keeps the existing **Caution waving** switch under **Flags**.

## Pit Service Readback

Per-toggle confirmations alone fall short when several services are queued back-to-back — only the most recent one is heard in full and you lose the holistic picture of what's queued. The pit-service readback fixes that with a coherent recap at two key moments:

- **Pit entry** — as you roll onto pit road the engineer reads the queued plan: *"We're taking fuel, four tires, and cleaning the windshield."* If your pit limiter is off, the [limiter reminder](#pit-limiter-reminders) comes first and the plan follows it. When this fires is track-type aware: on a **dirt oval** iRacing usually teleports the car straight into the pit stall and skips the approach zone, so there the readback fires when the car genuinely **drives onto pit road** — a teleport or tow straight into the stall stays silent. On **every other track type** the readback fires as the car enters the approach zone, in time for the limiter reminder to help. At some tracks, Oran Park for example, the racing line itself runs through that zone. Once you, or two other cars, have been seen driving through it and back onto the track, driving through it says nothing, and the readback comes when you **brake hard where you normally speed up**, still in time for the limiter reminder. For that the engineer has to know how you usually take the pit entry, so he needs two laps past it on a clear road first; what he learns in practice still counts in the race, until you change car or track or leave the session. Until he knows, and whenever something else may be slowing you (a car alongside or less than 30 m ahead, a blue or yellow flag, an incident), the readback waits until you cross the line where pit road starts. It waits for the same if you coast in without braking hard. How far you drive in the zone doesn't matter at such a track, since at some, such as Oran Park South, the racing line stays in it almost to that line. If you are the first to cut through the zone you hear the readback once by mistake, and after that a normal lap stays silent. iRaceDeck [remembers such a track](/docs/getting-started/settings/#what-iracedeck-learns-about-tracks), so once you have done a few laps there your next visit is silent from the first one. On the **first lap of a race** the readback waits at every track until you cross that line, or are 100 m into the zone where the racing line isn't known to run through it, since cars are often pushed wide into the zone there and hardly anyone pits. Cars exiting the pits never trigger it. If you stay out after all, he stops: once you speed up on the track, or have been back on it for two seconds, the recap or the reminder being spoken is cut short with a few words like *"Oh, you didn't pit. My bad."*, and one still waiting is dropped. He never does that while you are still on the pit entry lane, however fast you are going. If he had already finished, nothing more is said.
- **Pit exit** — a few seconds after you leave pit road the engineer plays a short *"To confirm: …"* recap of what was serviced. The settle delay keeps the line from colliding with the limiter callout that can follow pit exit.

The readback is composed from per-slot clips (opener, fuel, tires-or-compound, fast repair, windshield, closer) so the catalog stays bounded. While you're still on pit road, toggling a service refires the readback so the recap reflects the latest plan — the running readback is preempted and replaced wholesale, distinct from the per-toggle confirmations which merge live.

When nothing is queued, the engineer plays a dedicated *"Not changing tires, not refueling."* line instead of stitching a series of negatives.

The fast-repair line in both readbacks is **damage-aware**: the engineer stays silent about repairs on a clean car (regardless of whether you happened to queue fast-repair). When iRacing reports damage on the car, the readback speaks the appropriate line — *"We're doing fast repairs to any damage you might have."* if fast-repair is queued, or *"We're not doing fast repair."* as a heads-up if it isn't. This stops the engineer blurting fast-repair status during routine green-flag stops while still flagging when you've forgotten to queue a repair on a damaged car.

## Tire wear report

A pit stop is the one moment iRacing tells you how your tires held up, and it tells you on a screen you are not looking at while you merge back into traffic. So after a stop the Race Engineer reads it out: once you have left pit road and the *"To confirm: …"* [exit readback](#pit-service-readback) has played, he gives you the tread left on all four tires and then where the wear is heaviest:

*"Remaining tread at the pit stop. Left front. Ninety-eight percent. The other three. Ninety-nine percent. Wear is heaviest on the left front, inside shoulder."*

Tires with the same figure share it: *"All around. Ninety-five percent."* when all four match, *"Fronts. Ninety-one percent. Rears. Ninety-four percent."* when they match in pairs, and the same for a left side, a right side or two tires diagonally across the car. When three match, the odd one out comes first. When none do, you hear all four, front to rear. Tires match when their rounded figures are the same, so a shared figure is always right for every tire it covers.

iRacing measures each tire's tread in three zones across its width — the inside shoulder, the middle and the outside shoulder — and the number you hear for a tire is the lowest of its three, rounded to a whole percent and spoken with its unit, because the most-worn zone is the one that ends the tire's life. The closing sentence names the tire and zone with the least tread left on the whole car; when that is the middle, it says so in its own words (*"Wear is heaviest in the middle of the right rear."*). Inside and outside are named from the middle of the car, so the inside shoulder is always the edge nearer the car's centerline, whichever side the tire is on. When every tire still reads one hundred there is no wear to point at, and the closing sentence is left out.

iRacing only updates tire wear while the car is in its pit box: the readings are taken as you arrive and do not change again until your next stop. So **after a tire change the numbers describe the set that came off** — a summary of the stint you just drove, which is what tells you whether the next stop needs tires at all, or only two. Without a tire change they describe the tires still on the car.

The report only follows a stop you drove into. Leaving the garage at the start of a session, or driving out after a tow or a reset into your box, says nothing — those tires have not run a stint. It works in every session type, practice included, where stint length is being judged, and stays silent while you are watching a replay or when iRacing gives no tire-wear figures for your car. If you drive back onto pit road before the exit readback comes due, that stop's report is dropped along with it.

The report waits its turn behind the exit readback rather than talking over it. If a more urgent call — the spotter, say, as you rejoin traffic — is on the radio when they come due, both wait for it and then play in order, the readback first. A call that comes up while the readback is playing waits its turn too, and the report still follows. It has its own switch: turning off **Pit exit readback** does not silence it — the report then plays on its own, about four and a half seconds after you leave pit road.

One opt-in lives under **Race Engineer Callouts → Pit Service** in the Settings window, on by default:

- **Tire wear report** — the tread left on each tire and the heaviest-wear sentence after a stop. Turning the Race Engineer master off silences it too.

## Damage Heads-Up

Drivers focused on the racing line can miss small impacts — a tap on the wall, an inside-line bump. The Race Engineer fires a spoken heads-up the first time iRacing reports damage that requires repair, so you know to consider a pit stop without having to look away from the track. The callout fires once on each clean → damaged transition (after a short debounce window that filters frame-rate flicker), and re-fires after a repair if you pick up new damage later.

The heads-up waits its turn rather than being lost: if the spotter is calling a car alongside, or another call is on the radio, it plays as soon as its turn comes, even when the crash brings out a full-course caution and several calls are waiting at once (see [When several calls come at once](#when-several-calls-come-at-once)). When the same crash also costs you an incident, the damage heads-up never comes before the [incident call](#incident-callouts): you hear the incident call first and the damage heads-up after it, with any caution calls in between, unless the incident call had to wait so long that it was skipped as too late. If the damage has been repaired by the time it would play, the engineer says nothing.

## Incident callouts

When iRacing charges you with an incident, the Race Engineer tells you what it saw and what it cost — one line per incident category, spoken a moment after the sim reports it (a quick multi-stage crash collapses into a single call with the worst outcome):

- **Off track** — the track-limits nudge ("Watch out for track limits.") when four wheels leave the racing surface. No point count — you felt it.
- **Out of control** — a composure line after a spin. No point count.
- **Contact (wall)** — a light brush against the wall or an object. It carries no penalty points, so it is currently never announced (see below).
- **Collision (wall)** — a proper wall hit, with the point count spoken: *"That cost us two penalty points."*
- **Contact (car)** — light car-to-car contact. No points, so currently never announced either.
- **Collision (car)** — heavy car-to-car contact, with the point count spoken.

**The engineer only names an incident your incident count can account for.** iRacing reports the kind of incident and moves your count separately, a moment apart, and it also reports light contact that costs you nothing. So before he speaks, the engineer checks the kind against how far the count has moved over the incident so far: a fresh incident that cost you one point is an off-track, never a car collision — while an off-track that turns into a spin a few seconds later still escalates to two points, as iRacing scores it. A light car contact followed a second later by an off-track is announced as the off-track it was scored as. That is also why the two contact lines stay quiet: a contact is worth no points, so a count that moved was moved by something else.

The spoken count is **the value iRacing actually scores for the incident** — the Sporting Code value of the detected incident category, resolved per discipline, so heavy car contact is announced as four points on pavement but two points in dirt racing. iRacing scores a multi-stage crash as one incident that escalates to its worst outcome: go off track and end up in the wall a few seconds later and the whole thing is a single two-point incident, not one plus two. The engineer follows that model — each escalation announces the incident's full current value, and a worse outcome that lands after an earlier stage was already announced corrects it, cutting the earlier line off mid-sentence if it's still playing. If no matching count line exists for the active voice, the engineer describes the contact without naming a number.

**An incident call waits for the radio instead of being lost.** A collision with another car nearly always happens while the spotter is calling that car alongside, and a crash often brings a caution call in the same few seconds. The incident call plays once the spotter has said clear or the call in progress has finished, followed by the [damage heads-up](#damage-heads-up) if the crash damaged the car. When the crash also brings out a full-course caution, the caution calls and the damage heads-up all play, one after another, and the incident call plays too unless the caution calls keep the radio busy for more than about ten seconds, in which case it is skipped as too late. If the incident escalates while its first line is still waiting, you hear only the escalated line, with the corrected point count. A call still waiting ten seconds after the incident is dropped, because by then it could be mistaken for news of a new one.

## Pit Service Status

Once the car is in the box, iRacing's status display tells you whether the crew is working, whether you're parked correctly, and whether the queued damage repair is actually feasible. The Race Engineer reads each of those state transitions out loud so you don't have to glance at the status box mid-stop:

- **In progress** — the crew is working on the car (*"Pit stop in progress."*).
- **Complete** — service finished, ready to leave the box (*"Done. Go."*).
- **Nothing to do** — you stopped in the box with no service queued, so iRacing never reports the stop complete; the engineer releases you with the same *"Done. Go."* If the radio is busy at that moment, the release waits its turn, and it is dropped if you have already driven out of the box. If a more urgent call cuts it off, such as the pit exit traffic call, it is not repeated afterwards: by then you are already on your way. It follows the **Complete** checkbox.
- **Too far left / right / forward / back** — positioning correction; line the car up so the crew can reach the wheels (*"Car's too far forward, back it up."*).
- **Bad angle** — the car is parked at an angle the crew can't reach properly.
- **Can't fix that** — iRacing has decided the queued damage repair won't actually be performed this stop. This is the only iRacing-exposed signal that fast-repair / damage repair will fail, and it has no other audio surface.

The nine callouts share a single family so a positioning correction (e.g. *"too far left"* → *"too far right"* while you wiggle into the box) cleanly preempts the previous one without queueing. "Pit stop in progress." waits a quarter-second after the crew starts and is skipped if nothing is being done by then, so a stop with nothing to do hears only the release. Other returns to the idle state are silent: once the crew has been working on the car, a stop that ends without iRacing reporting it complete — pulling away mid-service, for example — gets no release.

### Repeated positioning corrections

A positioning error is the one status that needs saying twice. iRacing announces it **once** — its own spotter says *"You are too far forward, back up!"* and then goes quiet — so a driver who backs up but stops with the wheels still short of the box sits there getting no service, with nothing to tell them they're still in the wrong spot.

While one of the five positioning errors is still uncorrected, the Race Engineer therefore keeps nudging you with a short follow-up roughly **every two seconds** — *"Still too far forward."*, *"Back it up."*, *"Back up, you're too far."* — until the car is in the box or iRacing reports a different error. These are terse and deliberately have no radio beeps around them, since at that cadence the beeps would drown the words.

Four things keep it from becoming noise:

- **It goes quiet while you're moving.** As soon as the car is rolling — even at the inch-by-inch crawl a box correction takes — the repeats stop, because you're already fixing it. They pick up again about half a second after the car comes to rest, if the error is still there.
- **A different error starts over.** Over-correct from *too far forward* into *too far back* and you get the new error's full call, spoken in the usual conversational form, and the repeat cycle restarts from there. A repeat never talks over that full call.
- **It stops when you leave the pit lane.** Give up on the stop and drive out and the corrections stop with you — they'll never follow you onto the track and start up again the next time you happen to come to a stop.
- **It won't tell you something that's stopped being true.** Each correction re-checks how the car is actually parked in the moment before it speaks, so one that had to wait behind a longer message is dropped rather than telling you to back up when you're already sitting correctly in the box.

The corrections also survive the plugin restarting mid-stop — an automatic Stream Deck update in the middle of a pit stop won't leave you parked wrong in silence for the rest of it.

There is **no separate setting** for the repeats — they're part of the same callout, so turning off e.g. **Too far forward** under Pit Service Status silences both its initial call and its follow-ups. *In progress*, *Complete*, and *Can't fix that* never repeat: they state a fact rather than an error waiting to be fixed.

## Session Start

A few seconds after a **practice or qualifying** session starts — even if you're still in the garage — the Race Engineer greets you by name and reads a short situational brief — *"Ok, Niklas, it's time to qualify. The pit speed limit is 80 kilometers per hour. Track temperature is 28 degrees, air temperature is 20 degrees, and the track is mostly dry."* The session-type line varies between practice and qualifying. The brief also fires when you connect into a practice or qualifying session that is already in progress.

Right after a session change iRacing can take a moment to report the track conditions, so the engineer waits for them — usually about 3 seconds, never more than 10. If a reading still isn't available by then, the brief plays without it: a missing temperature is left out, and a missing track wetness becomes *"Track conditions are still unknown."*

Units follow iRacing's own display setting — metric drivers hear km/h and temperatures in Celsius, imperial drivers hear mph and temperatures in Fahrenheit. A temperature is read as its figure and the word "degrees" in one breath, and the unit's name isn't spoken, and a reading below zero is read as "minus" ("minus four degrees"). The pit speed limit is rounded to the nearest whole unit before it's spoken, and is only read out when it matches one of the known iRacing pit limits the engineer has a clip for — otherwise the pit-speed part of the brief is simply skipped rather than guessing a number.

If an urgent call, such as the spotter calling a car alongside, cuts the brief short, the brief is not repeated.

In **race** sessions the session-start brief is suppressed entirely — the dedicated **Race Start** callout below takes its place.

## Race Start

A few seconds after iRacing changes to a race session — even if you're still in the pit or garage — the Race Engineer greets you by name, reports your grid position, and reads the same temperature + wetness brief as the session-start callout (without the pit speed limit, since you already heard it during practice / qualifying). Like the session-start brief, it waits up to 10 seconds for iRacing to report the track conditions, then plays with whatever is known.

- **P1** — *"Time to race. Adam, we're starting from pole, well done. Track temperature is twenty-eight degrees, air temperature is twenty degrees, and the track is mostly dry."*
- **P2..P64** — *"Time to race. Niklas, qualifying put us to P seven. Track temperature is thirty-two degrees, air temperature is twenty-four degrees, and the track is dry."*
- **Position unknown or above P64** — the grid-position clause is skipped entirely; the engineer still speaks the greeting and conditions.

In a multi-class race the grid position is your **class** grid slot, not your overall qualifying rank — so a GT3 racer who qualified P15 overall but third in class hears *"qualifying put us to P three,"* and leading your class off the line plays *"we're starting from pole."* This matches how the rest of the race callouts focus on your class.

Because the callout fires off the session-change event, it arrives in time to be useful during grid prep — even if you sit in the garage. Practice and qualifying sessions get the same treatment from the session-start brief above, which fires the same way at session start.

If an urgent call, such as the start lights or the spotter calling a car alongside, cuts the brief short, the brief is not repeated, so a busy start never plays it over and over.

## Start Review

About two thirds of the way round the first lap of a race, once the opening shuffle has settled, the Race Engineer tells you how the start went and where you are now. The verdict comes from the places you gained or lost since the grid, and the position follows it:

- **Five or more places gained** — *"What a start! We've made up a lot of places. We're currently pee four."*
- **Three or four gained** — *"Really good start. We've picked up a few places. We're currently pee six."*
- **One or two gained** — *"Good start. We've made a bit of ground. We're currently pee seven."*
- **No change** — *"Clean start. We've held our position. We're currently pee eight."*
- **Still leading from pole** — *"Clean getaway from pole. We're still out front, keep it tidy."*
- **One or two lost** — *"Not the best start. We've slipped back a little. We're currently pee nine."*
- **Three or more lost** — *"Rough start. We've lost some ground there. We're currently pee twelve."*

After a poor start the engineer adds how much race is left to put it right. When 20 laps or fewer follow the first one, he counts them — *"Rough start. We've lost some ground there. We're currently pee twelve. We've still got nineteen laps to fix it."* — and in a longer race, or a timed one, he says *"There's still plenty of racing left. Stay patient and it will come."* instead. A good start gets no such line, and nor does a one-lap race, which has nothing left to fix it in.

Only the cars that took the start count. An empty grid slot, or a car that starts from the pit lane, never turns into a place you gained, so if two such cars were ahead of you on the grid and you passed nobody, you hear that you held your position. In a multi-class race everything is about your class: only cars of your class count, the position is your class position, and leading your class from class pole plays the clean-getaway line.

The verdict and the position are both read at the moment the line is spoken, so if the radio was busy and you lost another place in the meantime, the two still agree. Overtake calls keep running through the first lap as usual, but for a short while after the review they don't repeat the position it just gave you. The position update at the end of the lap still comes, unless you cross the line right after the review.

The review stays silent:

- in practice, qualifying and warmups, and in heat and consolation races;
- when you start from the pit lane, or join the race after the start;
- when you reach the pit lane, get towed or reset before the review is due on the first lap;
- when a full-course caution is out as the review comes due, or comes out before it is spoken — a caution that has already ended by then doesn't silence it;
- on pit road or out of the car. If you turn into the pit lane while it waits for the radio, it's dropped.

If an urgent call, such as the spotter calling a car alongside, cuts the review short, it is not repeated. Toggle it from **Race Engineer Callouts → Race → Start review**, enabled by default.

## Setup Warning

Right after the qualifying or race intro, the Race Engineer adds a quick "double-check your setup" nudge when the loaded setup's **name** looks wrong for the session — *"Our setup name suggests that we're on a race setup. Please double-check."* in qualifying, or *"Our setup name suggests that we're on a qualifying setup. Please double-check."* in a race. It's an easy, costly mistake to line up for the race still trimmed out on the qualifying setup (or qualify on a heavy race setup), and a name-based heads-up catches it before it matters.

This is a **heuristic on the setup name only** — it never reads the setup's actual contents and never changes anything, so it only ever asks you to verify. Matching is done by two **case-insensitive regular expressions** you can edit under **Setup Warning Patterns** — one applied during qualifying (default flags a race-looking name), one during a race (default flags a qualifying-looking name). By default a word is matched when it's bounded by the start or end of the name, a space, a period, a hyphen, or an underscore, so `qualifying.sto`, `Q.spa`, `quali-fast`, and `VRS_quali_v2` all match while `race.sto` and `baseline` don't. Each pattern has a **Reset to default** button, and if you enter a pattern that isn't valid regex the Settings window shows a warning banner and the callout is simply skipped until you fix it.

Toggle the whole feature from **Race Engineer Callouts → Setup Warning**. It fires once at session entry (a mid-session setup reload doesn't re-trigger it), and practice sessions never warn.

## Lap Time

A couple of seconds after you cross the start/finish line, the Race Engineer can tell you the time of the lap you just completed. Three callouts do that, each with its own switch under **Race Engineer Callouts → Lap Time**, and on any one lap you hear **at most one** of them, in this order:

1. **Fastest lap of the race** — your lap is the fastest anyone in your class has run in this race.
2. **New best lap** — iRacing took your lap as your best of the session so far.
3. **Every lap** — any other lap iRacing counted.

The first one that applies speaks for the lap and the others stay quiet. When that callout is switched off, or the voice you've chosen has no line for it, the lap goes to the next one down: with **Fastest lap of the race** off, a fastest lap of the race is still read out as your best lap, and with only **Every lap** on you hear every lap iRacing counts, your best ones included.

None of them speaks on the final lap of a race, where the race-end result takes the floor, or while a [full-course caution](#full-course-caution) is out. Lap times of 11 minutes or longer stay silent too — the engineer never speaks a partial readout. A lap iRacing doesn't count, such as a track-limits cut, stays silent as well: iRacing gives it no time, so there is nothing to read.

**Shawn (Short callouts)** makes all three calls in fewer words — *"Previous lap. One forty-five point two three seven."*, *"Fastest lap for you. One twenty-three point four five six."*, *"Fastest lap for car five. One twenty-three point four five six."*

### Best lap

The engineer announces your lap time when you just set a new personal best — *"That was your best lap yet. One twenty-three point four five six."* The first best lap of a session uses a different intro since there's no prior best to beat — *"That lap was. One twenty-three point four five six."*

Your best lap is iRacing's: the engineer calls a lap your best exactly when iRacing takes it as your best lap. A lap with an off-track that iRacing still counts can be your best; a lap iRacing doesn't count, such as a track-limits cut, never is. Nor, after a rolling start, is the lap you start the race on: iRacing times it from the green but doesn't take it as a best lap, so it goes to [Every lap](#every-lap) instead.

The time is read the way a timing screen shows it, to the thousandth, just as [Every lap](#every-lap) reads it: a lap under a minute starts with the seconds — *"That was your best lap yet. Thirty-four point eight one two."* — and trailing zeros are left off, so 1:23.450 is *"one twenty-three point four five"*. Like the other lap-time calls, it stays silent for a lap of 11 minutes or longer.

Besides the final lap of a race and a caution, the best-lap callout is also silent for the lap that ends a caution, which you complete a few seconds after the green: a lap behind the pace car is timed like any other, so without that it could be announced as your best yet at forty-odd seconds.

### Every lap

Any lap you complete that neither the best-lap nor the fastest-lap call speaks for, in practice, qualifying and races, is read out the way a timing screen shows it, to the thousandth — *"Previous lap was. One forty-five point two three seven."* The engineer varies the opening (*"That one was …"*, *"You did a …"*), a lap under a minute starts with the seconds — *"Previous lap was. Fifty-eight point oh four one."* — and trailing zeros are left off, so 1:23.450 is *"one twenty-three point four five"*.

It stays quiet on laps that don't say anything about your pace: an out-lap (a lap you start on pit road), an in-lap (a lap on which you drive into the pits), and, like the best-lap call, the lap that ends a caution. A lap iRacing doesn't count, such as a track-limits cut, isn't read out at all: iRacing gives it no time.

This is the least urgent line on the radio, so fuel, flag and position calls go first. If the lap time has to wait so long that you've completed another lap in the meantime, it's dropped rather than read out a lap late.

### Fastest lap of the race

In races, the engineer tells you whenever a car in your class sets a new fastest lap of the race — yours or anyone else's. The line says whose it is, then the time the way a timing screen shows it, to the thousandth, as [Every lap](#every-lap) reads it:

- **Yours** — *"That's the fastest lap of the race. One twenty-three point four five six."* On that lap this replaces the best-lap call.
- **Taken from you** — when another car beats the fastest lap you held, whoever it is: *"Chris just took the fastest lap from you. One twenty-three point four five six."*
- **The leader** — *"The leader just set the fastest lap of the race. One twenty-three point four five six."*
- **The car in front of you, or behind you** — *"The car in front of you just set the fastest lap. One twenty-three point four five six. Gap is one point two seconds."* (or *"The car behind you …"*). The gap is added when that car is still your neighbour, on the same lap as you, and the gap is under a minute; the gap is read to the tenth, like the [gap callouts](#gap-callouts-car-ahead--car-behind).
- **Any other car**, by driver and position — *"Chris in pee six just set the fastest lap of the race. One twenty-three point four five six."*

A driver whose name the voice has not recorded is called by car number (*"Car five in pee six …"*), and so is everyone when you set **Call Other Drivers By** to **Car number**.

"In front of you" and "behind you" mean your neighbours in the class standings, as in the [gap callouts](#gap-callouts-car-ahead--car-behind), not the car nearest to you on track, and the positions are read at the moment the line is spoken. In a multi-class race everything here is about your class: another class's laps never count, and "the leader" is your class leader. A lap of yours can set the record only when iRacing takes it as your best lap, so neither a lap iRacing doesn't count, such as a track-limits cut, nor, after a rolling start, the lap you start the race on, which iRacing doesn't take as a best, is ever announced as the fastest lap of the race.

The first laps of a race are noisy — one car after another lowers the record — so a fastest lap set on a car's own first or second lap is never announced. It still counts, so the first call you hear is for a lap that beat everything run so far. If you set it yourself on your first or second lap, you hear the best-lap call instead.

The call stays quiet in practice and qualifying, under a full-course caution, and once you've taken the checkered flag. If the radio is busy it waits its turn: a newer fastest lap replaces one still waiting, and a call still waiting when you complete your next lap is dropped.

## Qualifying Lap Invalidation

When you pick up an incident during a qualifying lap — an off-track, contact, anything iRacing counts — the Race Engineer tells you that the lap is gone: *"This lap will be invalidated."* In a lap-limited qualifying he follows up with how many attempts remain after this one:

- **Out of laps** — *"We're out of qualifying laps, so that's it for now."* (the incident happened on your final counted lap)
- **1–5 laps left** — a per-count line with its own encouragement, e.g. *"One lap left. Make sure to have a flying start for the last lap."* or *"Two laps left. Take a breath, reset, and go again."*
- **6 or more** — *"We still have plenty of laps left. Take your time to settle in."*

In a time-limited qualifying only the core line plays — a lap count would be meaningless there.

Multiple incidents on the same lap collapse into a single callout. The engineer also stays quiet on laps that aren't timed attempts: the out-lap (and any lap that started from pit exit), and the extra laps after your counted attempts are done — in a lap-limited qualifying iRacing lets you keep circulating once your attempts are used up, but an incident there invalidates nothing, so nothing is announced.

On a counted lap this line takes the place of the ordinary [incident call](#incident-callouts) for the same incident, so you never hear both. Like the incident call, it waits for the spotter or a call in progress to finish rather than being lost; if you have already crossed the line onto your next lap by then, it is dropped, since it would describe the wrong lap.

Toggle it from **Race Engineer Callouts → Qualifying → Lap invalidated**. Race and practice sessions never fire this callout.

## Position Change (qualifying + race)

After each completed lap in qualifying or race, the engineer announces your current position when it changed since the previous lap.

In qualifying the wording follows the standings-after-lap-time model: *"That puts us to pee three."* on a gain, *"We're currently pee five."* on a loss. The engineer also speaks the status line on a slow lap where position holds, and an improvement to P1 gets a dedicated *"That puts us on pole."*

In race the wording is always *"We're currently pee N."* regardless of direction — race standings come from overtakes and pit stops, not lap times, so "that puts us to" reads wrong there. The pole call doesn't apply in race either. The every-3-laps race-status callout below handles hold-position updates, and the final lap stays silent so the race-end result has the floor. Practice and test sessions stay silent entirely.

When iRacing doesn't count the qualifying lap you just completed (a track-limits cut, say), the engineer opens the readout with *"That lap didn't count."* and always uses the "currently" framing — *"That lap didn't count. We're currently pee five."* — so you know the time was thrown out. You hear it on every lap iRacing throws out, even when your position holds, and it overrides the pole and "puts us to" branches even if standings shifted on paper from other drivers' laps. When you have no counted lap yet, so there is no position to give, *"That lap didn't count."* plays on its own. A lap iRacing counts never gets this line, even one with an off-track or one that ends on pit road.

The callout is silent while a [full-course caution](#full-course-caution) is out, and for the lap that ends one, which you complete a few seconds after the green. The running order freezes under yellow and iRacing's official positions then catch up to it, which used to read as a handful of places changing hands on a lap where nobody passed anybody. The caution's own position call, on the last lap before the green, gives you your race position instead, by which time the order has settled.

## Race Position Status (every 3 laps)

During race sessions, the Race Engineer announces your current position every 3 laps as long as your position holds — *"We're currently pee five."* The lap counter resets every time your effective position changes, so a gain or loss restarts the cadence cleanly. Every lap you complete counts toward the three, a lap iRacing doesn't count included. When you're running first, you get a dedicated line — *"We're still leading the race. Keep it up."* — instead of the generic status. In a multi-class race this tracks your **class** position, so leading your class plays *"We're still leading our class. Keep it up."*

The status is suppressed on the final lap; the race-end callout speaks the result there instead. Qualifying, practice, and test sessions stay silent — the qualifying position-change callout already covers those.

The status is also silent while a [full-course caution](#full-course-caution) is out, and for the lap that ends one, which you complete a few seconds after the green. The order is frozen behind the pace car, and the caution's own position call, on the last lap before the green, gives you your race position. A caution does not restart the three-lap count: a status that would have fallen on a caution lap is skipped, and the next one comes three laps later.

## Halfway (races)

Once per race, at the middle of it, the Race Engineer says so and adds how much is left: *"We're about halfway through the race. We have eight laps left."* Whether that is laps or time follows the limit that ends the race, and up to 30 laps the number is exact. More laps, and time, are rounded to an amount the voice has and said with "about". When none is close enough, as with less than five minutes left, you hear only the first sentence.

You don't hear it in a race whose length isn't known, or when you join after the middle.

When a [laps to go](#laps-to-go-races) or [time to go](#time-to-go-races) mark falls on the middle of the race, only the halfway call plays. Turn the halfway call off and the mark is called instead.

## Laps to go (races)

In a race that ends after a set number of laps, the Race Engineer tells you how many are left: *"Ten laps to go."* You choose the marks: **400**, **300**, **200**, **100**, **50**, **25**, **20**, **15**, **10**, **5**, **3** and **2** laps. **10** and **5** are on by default.

The count follows the leader, because the leader's race decides when yours ends, so a lapped car hears the same number as everyone else. Each mark is called once, as the leader starts that lap. There is no mark at one lap to go: the [White flag calls](#race-engineer-voice-coverage) cover the last lap.

- **Joining late.** Marks that passed before you joined, or while you were out of the car or watching a replay, are not called afterwards.
- **More laps added.** When a race is extended, a mark that comes round again is called again.
- **Races with a time limit too.** The engineer counts laps only when the lap limit ends the race first. When the clock does, you hear the [time to go](#time-to-go-races) instead.
- **Cautions.** The marks keep coming during a full-course caution, since those laps count.

These calls replace the old **Ten to go** and **Five to go** flag calls, which came only when iRacing raised its own flag for them.

## Time to go (races)

In a race that ends on time, the Race Engineer tells you how much time is left: *"Three hours to go."*, *"Ten minutes to go."* You choose the marks: **every full hour** from 23 down to 1, with one switch for all of them, and **50**, **40**, **30**, **20**, **15**, **10** and **5** minutes, with one each. Every full hour, **30**, **10** and **5** minutes are on by default.

Each mark is called once, as the race clock reaches it, and never late: when the radio is so busy that the call would come half a minute after the mark, it is skipped. Marks that passed before you joined, or while you were out of the car or watching a replay, are not called afterwards, and when time is added to the race, a mark that comes round again is called again. In a race that has a lap limit too, you hear time only when the clock ends the race, and [laps](#laps-to-go-races) otherwise.

The race goes on after the clock runs out, until the leader has finished the lap. That part belongs to the [White flag calls](#race-engineer-voice-coverage).

## Race End (final result)

When you cross start/finish under the checkered flag in a race session, the Race Engineer greets you by name and speaks the result once per session:

- **P1** — *"Niklas, we won! We won! Well done. Amazing job. You deserved this win."*
- **P2** — *"Niklas, that's second place. Very well done."*
- **P3** — *"Niklas, we made it to the podium. We're third. Well done."*
- **P4 and below** — *"Niklas, the race is over. The final result for us is pee seven."*

The result comes on that last lap even when iRacing doesn't count it, such as a track-limits cut on the final lap.

In multi-class series the engineer reads your class position, not the overall — winning your class always plays the *"we won!"* line even if you crossed the line behind faster cars from another class. Disabling this in the Settings window silences only the final-result line; the periodic status callout above remains independent.

## Overtakes (gained / lost during a race)

Mid-race position swaps fire as they happen, in **two parts**: a reaction, then the current position. When you pass someone and hold the new spot for about three seconds, the engineer reacts — *"Nice pass."* — and then, a beat later, reads your position — *"We're currently pee five."* Taking the lead gets a single dedicated line instead — *"Nice pass! We're now leading race. Let's keep it that way!"* — with no position follow-up (it already says you're leading). When someone passes you and the new (worse) spot sticks for the same window, the engineer says *"Come on... Niklas, don't give up positions like that."* and then *"We're currently pee five."*

The position in that second part is read from **live telemetry at the moment it's spoken**, so it's accurate even if you've gained or lost another spot in the second or two since the pass settled. Every "We're currently P[n]" line works this way — the mid-race overtake readout, the per-lap position update, and the every-3-laps status all read your live position when they speak. **The position is announced on every overtake**, except for a short while after the [start review](#start-review) — in a sustained battle you'll keep hearing where you are, even when the reaction catchphrase is throttled.

None of these position lines play while you're on pit road — in the pit lane or in your pit stall — or out of the car, and the lap that takes you into the pits is never announced, even when its call would come after you have rejoined. A line already being said as you turn into the pit lane is cut short. The order is in flux during a stop, so a line still waiting to be said when you reach pit road is dropped rather than saved for later. A stop or a drive-through that gained or cost you places gets its own call once you're back on track — see [Places gained or lost in the pits](#places-gained-or-lost-in-the-pits-races); otherwise the next ordinary call — the position update after your next lap, or the next every-3-laps status — tells you where you are then.

The catchphrase itself ("Nice pass." / "Come on…") has its own **20-second per-direction cooldown** so it doesn't repeat on every pass — make three passes in quick succession and you'll hear "Nice pass." once, then just the position on the next two. Taking the lead is exempt: that line always plays. A separate 20-second cooldown stops the per-lap and every-3-laps position updates from piling on right after an overtake already told you where you are.

The engineer stays quiet about a swap that wasn't a clean racing move. The whole callout — both the catchphrase and the position — is suppressed when:

- **a car is alongside** (the proximity radar shows someone immediately left or right) — wheel-to-wheel, the position is unstable;
- **you're off-track**, **crawling below 50 km/h**, or **on pit road** — you weren't racing for that spot;
- **you just had an incident** (within the last 10 seconds) — the drop or gain is a consequence of the moment, not a clean fight;
- the race has **already ended**.

A 10 m physical-gap check on top of the three-second sustainment also filters the "clean but still side-by-side" case where the swap could easily reverse, and sim-glitch position jumps (more than three places in a single tick — a tow or teleport) are ignored.

**Places gained on cars in the pits.** A car stopped in its pit box or driving down the pit lane still holds its place in the running order, so driving past it while you stay out gains you that place. That isn't a pass, and the engineer doesn't treat it as one: there is no *"Nice pass."* and no position readout as you go by. From the first pitted car that changes places with you, he says nothing about places until you are past the pit lane. Then he compares your position with the one you had before, and sums up the difference in one line — *"We gained a position by passing a pitted car."*, or *"We gained positions by passing pitted cars."* when it was more than one — followed by *"We're currently pee six."* The line always matches what you really gained: a place you won and lost again on the way by is not in it, and if you come out level, nothing is said. The position at the end is always said, even when a lap call gave you the same number a moment earlier. In **Shawn (Short callouts)** the line is *"Gained a place on a pitted car."* or *"Gained places on pitted cars."* On a track where the engineer hasn't learned the pit lane yet, the line comes once the changes have stopped for a moment instead, and it never waits indefinitely while you stay alongside the pit lane.

If you also passed a car racing on track on the way by, the whole gain is called as an ordinary pass, with the usual reaction and readout, once you are past the pit lane — so a real pass made beside the pits while a pitted car changes places with you comes a little later than elsewhere. The other way round, if you come out with fewer places than before and only cars from the pits got ahead of you, nothing is said: *"Don't give up positions like that."* is not for a car you couldn't have held off. If a car racing on track is among those that got ahead, he calls the loss once. A car that gets back past you after the line is an ordinary lost place, called like any other. A lapped car sitting in its box never counts, since passing it doesn't change your position, and in a multi-class race only cars of your class count and the position given is your class position.

The line is never said under a full-course caution, before the green, or while you're on pit road yourself — the places you make on your own stop or drive-through, cars in their boxes included, are told by the [places gained or lost in the pits](#places-gained-or-lost-in-the-pits-races) call instead. If you turn into the pits before it has been said, it is dropped. Like an overtake, it holds back the per-lap and every-3-laps position updates for a short while after it, so you don't hear the same position twice.

Toggle it from **Race Engineer Callouts → Overtakes → Gained on cars in the pits**, enabled by default. With it off, those places are silent — they are still never announced as a pass.

In multi-class series the engineer reads your class position, not the overall — including the leader line: taking your **class** lead plays *"Nice pass! We're now leading our class. Let's keep it that way!"* (the overall-leader wording is reserved for single-class races). The gain and loss callouts have independent opt-outs in the Settings window — disable one without affecting the other.

### The car ahead after a pass

When the next car in your class is less than three seconds ahead after a pass, the engineer tells you who it is: *"Sam ahead."* It comes after *"Nice pass."*, when that is said, and before your position. A driver whose name the voice has not recorded is called by car number (*"Car eighty-five ahead."*), and so is everyone when you set **Call Other Drivers By** to **Car number**.

- **It follows every pass that counts**, by the same rules as *"Nice pass."* but not only one time in three. A place gained because a car retired doesn't count.
- **You hear about the same car at most once in two minutes**, and not at all if a [briefing](#briefing-races) or a [gap call](#gap-callouts-car-ahead--car-behind) has just named it as the car ahead. A different car is named at once.
- **The briefing on that car waits half a minute**, then gives the license and ratings as usual.
- **When it is silent.** When you take the class lead, on the first lap, on the lap after a full-course caution, and when the car ahead is in the pits, off the track, crawling or a lap apart. Two cars that swap places ahead of you say nothing, since you haven't passed anyone.

Switch it off with **Race Engineer Callouts → Overtakes → Car ahead after a pass**. It works whether or not **Gained position** is on.

## Places gained or lost in the pits (races)

When a pit stop or a drive-through gains or costs you places in a race, the Race Engineer tells you once you're back up to speed. Shortly after you rejoin the track at the end of the pit exit lane, he says *"We lost a position during the pit."* or *"We gained a position during the pit."*, or *"We lost positions during the pit."* or *"We gained positions during the pit."* when it was more than one, and then reads your position — *"We're currently pee eight."* **Shawn (Short callouts)** says *"Lost a place in the pits."*, *"Gained places in the pits."* and so on before giving your position.

When the visit cost you nothing, he says that too: *"We didn't lose any positions during the pit."* (*"No places lost in the pits."* with **Shawn (Short callouts)**), and then your position. That covers a visit where nobody got past and one where you gained as many places as you lost. He says it only when he is sure, so a visit that changed nothing can also end with no call: see below.

The count covers the whole visit: from your last moment on the racing line before the pit lane until the engineer reads the order, shortly after you rejoin. He counts car by car: the cars that were behind you and are now ahead, against the cars that were ahead and are now behind you. If more got ahead of you, you lost places; if more fell behind you, because they pitted too and took longer, say, you gained them. Cars that pass you as you brake into the pit lane, while you're on pit road or in your box and while you merge back onto the track all count. A car that joins or leaves the race during your visit doesn't. If the call has to wait its turn, a place won or lost after that reading doesn't change the count, but the position is read live when the line is spoken, like every *"We're currently P[n]"* line. So the position he gives isn't always exactly the count away from where you started. In a multi-class race only cars of your class count, and the position is your class position. Whether you stop makes no difference: a drive-through counts, served as a penalty or not, and so does a stop-and-go penalty.

A long stop keeps its call. You can leave the car while the crew repairs it, or watch a replay while you wait in your box or roll down the pit lane, and the call still comes once you rejoin. If you watch a replay during the stop, a car that disconnects or is towed to the pits in that time isn't counted, because iRaceDeck can't place it the same way before and after the replay. Neither is a car that both turns into the pits and reaches its box while the replay is on, since that looks the same as a tow.

From the moment you turn into the pit lane until he reads the order, the [overtake](#overtakes-gained--lost-during-a-race) callouts stay quiet. A car that passes you in the merge gets no *"Come on…"* line of its own, and one you get ahead of in the pits gets no *"Nice pass."*: both are part of the visit's count. That stays true with this call switched off. If the [exit readback](#pit-service-readback) or the [tire wear report](#tire-wear-report) is still waiting to be said, it comes first.

There is no call when:

- **nothing changed and he can't be sure of it** — the count comes out level, but a car that was behind you couldn't be followed, mostly because you watched a replay during the stop, or your position number got worse anyway;
- **nothing changed and you had nobody behind you** in your class before the visit, since there was no place to lose;
- **you never reached pit road** — you turned towards the pits and went back out onto the track before getting there. A replay that hides all of your time on pit road looks the same to iRaceDeck, so there is no call after one of those either;
- **you were towed or reset to the pits from the track**, since what changed there came from the incident, not the pits;
- **a full-course caution was out** at any point during the visit — the caution's own [position call](#full-course-caution) on the last lap gives you your race position instead. iRaceDeck can't see a caution that starts and ends while you watch a replay, so after one of those the call still comes;
- **the race has ended** for you.

If you turn into the pits again before he reads the order — to serve a drive-through straight after your stop, say — the two count as one, and a single call comes once you finally rejoin. If you turn in after he has read it, a call still waiting to be said is dropped, and the new visit gets a call of its own. Toggle the call from **Race Engineer Callouts → Position → Places gained or lost in the pits**; it is on by default. The one switch covers gains, losses and no change.

## Opponent pit entries (races)

Knowing who is diving into the pits is strategically valuable: it tells you when track position is about to change, whether to stay out or react, and when the leader has handed you the lead. In **race sessions** the Race Engineer announces when the drivers that matter enter the pits — the race leader, and same-lap competitors within **two positions** of you. The wording follows the car's relation to you: *"The leader is pitting."*, *"The car ahead is pitting."*, *"The car behind is pitting."*, and for a car two positions away, *"The car in, P4, is pitting."* — the position number is read live at the moment the line is spoken, from the same live race order the position callouts use. In multi-class races everything is read in **your class**: only class rivals are announced, and "the leader" means your class leader.

The call comes when the car's pit entry is **confirmed**, not when the car reaches the approach zone: as it crosses the line where pit road starts, or 100 m into the approach zone at a track with a longer approach, unless the racing line is known to run through that zone. A car you have just passed as it slowed for the pits is not announced either: you saw it go in, and [the place you gained](#overtakes-gained--lost-during-a-race) has its own call. Nor is a car **right in front of you on the road**, up to three seconds ahead, whether it is the car ahead in the race, a car two places up or the leader lapping you: you can see it turn in. Such a car is not one of the group below either. A car whose racing line only cuts through that zone, as at Oran Park, is not announced. Cars three or more positions away, lapped cars, and cars far ahead (other than the leader) are never announced, and each car announces at most once per stop.

**Cars that go in together are called together.** After the first car goes in, the engineer waits until no other car you would hear about has followed for two seconds, and at most four. One car gets its call, two get one each, and for **three or more** he names the most important one (the leader, then the car ahead, the car behind and the cars two positions away) and adds *"And it seems there are other cars pitting as well."* So a full-course caution that sends half the field down pit road is two calls, not ten. More cars going in within twelve seconds of each other add nothing once two calls have been made, except the leader, who is always called.

If a more urgent call cuts one of these short, he says it once more, whole, when the radio has been quiet for two seconds. He doesn't if you had already heard most of it, if the car has left the pits by then, or if the radio stays busy for about eight seconds. The [gap](#gap-callouts-car-ahead--car-behind) and [position](#position-change-qualifying--race) calls come back in the same way.

Nothing is announced in practice or qualifying, before the green flag, or while watching a replay. Two opt-ins live under **Race Engineer Callouts → Opponent Pits**, both enabled by default — see [the opt-in list below](#race-engineer-callouts-per-subject-opt-inout).

## Incident ahead

When a car has crashed or stopped on the road ahead of you, the engineer warns you before any yellow flag is shown, and names the corner: *"Seems there's an incident in Eau Rouge."* With two or more cars stopped there he adds *"Involving multiple cars."* He says *"Seems there's an incident ahead."* instead when you have already reached the corner the car is in or just past, on a track iRaceDeck has no corner names for, or for a corner the voice has no recording of.

iRacing doesn't tell other programs about a crash, so the engineer works it out from how the cars move. A car counts once it has been slower than 30 km/h for two seconds on the circuit, on the track or beside it. That leaves out a car that runs wide and carries on, but not one that nearly stops off the track and then drives on. Cars on pit road never count, and a car leaving the pits doesn't count until it has got going on the track, or has been on the track for 20 seconds without getting going. Stopped cars within 200 m of each other are one incident, and so are all the cars standing in one corner at the same time.

He looks as far ahead as one kilometer or three corners, whichever is further, and never more than half a lap. Each incident is announced once: when it happens in that range, or when you come up to one that is already there. A damaged car limping round the lap is announced once too, not again at every corner. A car that drives on and crashes again is a new incident, in the same corner too, unless it stops there within ten seconds of the last call for that corner: that call then covers it. An incident you would reach in less than three seconds is not called, since you see it before he could finish.

**A yellow flag comes first.** While a yellow is out for you, the engineer says nothing about the incident, since the flag has already warned you, and he doesn't come back to it when the yellow clears. A call that had to wait for the radio is checked again before he speaks: he drops it if a yellow is out by then, if you have already passed the place or are about to, or if the car has been towed away. Two incidents in different corners get a call each, and neither replaces the other while they wait. A call that has waited for about eight seconds is dropped.

The warning plays in races, practice, test sessions and open qualifying. In a race it works until you cross the finish line yourself; once the leader has finished, he leaves out cars standing past the line, since those are mostly cars that have finished. He stays quiet in lone qualifying, before the green flag, under a full-course caution, after your own finish, while you are in the pit lane and while you watch a replay. One opt-in lives under **Race Engineer Callouts → Incident Ahead**, enabled by default. See [the opt-in list below](#race-engineer-callouts-per-subject-opt-inout).

## Opponent penalty flags (races)

iRacing flags other cars for the same penalties you can pick up yourself, and hearing about a rival's is often as useful as hearing your own: a black flag or a slowdown explains why the car you are fighting is about to lose time. In **race sessions** the Race Engineer announces four penalty flags on other cars (the slowdown, which iRacing shows as a furled black flag, the black flag, the meatball for mandatory repairs, and disqualification), but only for the cars you are actually racing: a car **in your class and on your lap** that is up to **three positions ahead** of you or **directly behind** you, and no further away in the race than your **Opponent flag range** (1 to 10 seconds, 3 by default). For a car ahead that has slowed right down, the distance is how soon you will reach it. A flagged car of another class, a lapped car, a rival further up the road than your range, or a car on pit road, in its pit box or heading into the pits is never announced, and nothing is announced while you are in the pits yourself. If a flagged rival closes into range later, you widen the range, or you rejoin the track with a flagged rival in range, the call comes then.

The engineer calls the driver by first name: *"Brad ahead has a slowdown penalty."*, *"Brad ahead has a black flag. They'll be serving a penalty."*, *"Brad ahead has the meatball flag. Expect them to be slow."*, *"Brad behind has been disqualified."* A driver whose name the voice has not recorded is called by car number (*"Car 42 ahead has a slowdown penalty."*), and so is everyone when you set **Call Other Drivers By** to **Car number**. When the voice has no recording of the number either, nothing is said. A black flag is only announced once it has stayed up for three seconds, and a slowdown once it has stayed up for one, so a flag that flickers on and straight back off says nothing. A car carrying several flags at once gets one call, for the worst of them: disqualified, then black flag, then meatball, then slowdown.

Each car only announces once per flag until that flag actually drops, and once a flag has been announced about a car it won't repeat about that same car and flag for at least 30 seconds. A worse flag on a car that is still carrying an announced one always gets through: it is news about that car, with its own cooldown, and it plays individually even while a burst has collapsed into the combined call below. A lesser one stays silent. A slowdown that becomes a black flag counts as a new flag rather than a second one: it is announced after its three seconds like any other black flag, so during a burst it folds into the combined call.

As with opponent pits, a burst of flags — a full-course caution catching out several cars at once — collapses into a single *"Several cars around us have penalty flags."* once a third distinct car joins the rush in quick succession (one car collecting several flags never counts as "several cars"), then stays quiet until the rush has been over for about 12 seconds. Only flags you've left enabled ever count toward, or are described by, the combined call.

Nothing is announced in practice or qualifying, before the green flag, after the race finishes, or while watching a replay. Four opt-ins live under **Race Engineer Callouts → Opponent Flags**, all enabled by default — see [the opt-in list below](#race-engineer-callouts-per-subject-opt-inout).

## Gap callouts (car ahead / car behind)

In race sessions the Race Engineer watches the time gaps to the cars one position ahead and behind you in your **class** standings — the same crossing-time measurement as Session Info's [Gaps display](/docs/actions/display-session/session-info/#gaps). What he says is decided by **relevance**, not by raw change: the question he keeps asking is *will this development actually reach us, and how soon?* The trend calls (closing in, breaking away) read how the gap has changed over the last lap, measured at the same point on track: the gap now against the gap a lap ago at this corner. That is checked continuously, mid-lap, with no waiting for the start/finish line, and because it compares like with like, a rival who is quicker down the straights and slower through the hairpins does not read as escaping or catching when the lap-to-lap gap is holding. The price is that a trend call needs a full lap of racing history with the same car. The opening lap doesn't count, because gaps there are distorted by the start, so the first trend call can come on lap 3. After anything that breaks the measurement (a neighbor change, a pit stop by either car, a car leaving the track, a tow, or a stopped car), it takes another full lap before the next trend call. A [full-course caution](#full-course-caution) breaks it too, and the first lap after the restart doesn't count either, because a restart bunches the field up just as a start does, so after a caution the first trend call can come on the third lap under green.

- **Closing in (either side)** — with a sustained closing rate, the engineer projects when contact would happen (the gap divided by how fast it's shrinking). The first call comes when that projection drops inside roughly **8 laps**, and never for a catch that would only complete after your race ends — someone eating 2 seconds a lap out of a 30-second gap with 5 laps to go stays unmentioned. The laps that count are your own, up to your own chequered flag: in a multi-class race, or when you are a lap down, you run fewer laps than the leader, and once the leader has finished you still have the rest of your lap. A rival steadily grinding down a 10-second gap does get called: *"Chris is catching us."* / *"Chris is ahead, and we're catching."* As the situation develops, he follows up roughly each time the projected laps-to-contact halve, so the calls naturally get more frequent as it gets serious. Once the threat fades (they stop closing), the episode resets.
- **Breaking away** — escaping a battle is announced once, as it happens: a small gap (up to ~10 seconds) being opened hard (half a second per lap or more) fires *"Chris is behind, and we're pulling away."* / *"Chris is pulling away."* once the gap has grown at that rate over a lap. Stretching an already broken gap is never news: opening 30 seconds into 36 says nothing. A new breakaway is only announced again after the first one is over: the pair is back in battle range (under ~5 seconds) and the gap is no longer growing by more than about a quarter of a second a lap.
- **Threshold crossing** — a gap first drops under your alert threshold (0.5–3 s, default 1.0 s): *"Chris is right in front of us."* / *"Chris is right behind us."* Each crossing announces once; it re-arms only after the gap has opened about half a second beyond the threshold again, so a nose-to-tail battle doesn't repeat the alert every corner.

**The driver is called by first name** when the voice has a recording of it, or of a name close enough, as in the [briefing](#briefing-races). For everyone else you hear the car number, spelled as iRacing shows it, so *09* is "oh nine" and *9* is "nine": *"We're gaining on car forty-two."*, *"Closing in behind us is car eight."*, *"We've caught up to car forty-two."* Set **Call Other Drivers By** to **Car number** to hear the number every time. A voice pack made for an older version keeps saying the number until it is updated.

It is always the car the gap was measured against: your neighbour in the class standings, which in traffic or in a multi-class race may not be the car right in front of you on the road. When there is neither a recorded name nor a number for that car, the engineer says *"the car ahead"* or *"the car behind"* instead: *"We're gaining on the car ahead."*

When the live gap is under a minute, the engineer follows a closing in or breaking away call with it — *"Gap is one point five seconds."* — read at the moment it's spoken, not at the moment the event fired. If a gap call had to wait behind another one and its car is no longer on that side of you, because you have swapped places for example, it isn't said at all. The threshold calls don't give the gap: it is always about the threshold you chose.

The engineer keeps quiet when there's nothing worth saying: a shared **cooldown** (1–360 s, default 30) spaces all gap callouts; a **consistency gate** (0–10 s, default 1.5; set it to 0 to turn the gate off and hear every development) requires each new call about the same car to agree with the story so far — "closing in" only once the gap is down that much from its highest point since the previous call, "pulling away" only once it's up that much from its lowest — so a hovering gap can't ping-pong and a sector where your rival is always briefly quicker can never fake "they're catching us" while the gap is actually growing; on the **opening lap** the engineer assumes the grid put your neighbors about 0.7 s away — being close off the start is expected, so nothing (including "right with us") is announced until a gap has genuinely moved from that spacing, and on the **first lap after a restart** from a full-course caution a "caught" or "right with us" call waits the same way, until the gap has genuinely closed from where it stood, because the field is still sorting itself out; and a **stability guard** ignores telemetry glitches — a gap reading only counts toward a callout after it has evolved plausibly for a fraction of a second, so a frame or two of bad data can never fire a call; nothing is announced about a neighbor a lap or more away, while either car is on pit road or off track (a rival serving a pit stop is not a battle), while a full-course caution is out (behind the pace car a gap opens and closes for reasons that are not pace), during messy moments (a car alongside, you're crawling, a recent incident), or after the race has ended. A neighbor change — someone pits, you get passed — resets the measurement so the trend never mixes two different cars.

Both callouts are individually toggleable under **Race Engineer Callouts → Gaps**, enabled by default, with the threshold and cooldown sliders right below them.

## Briefing (races)

In a race, the engineer tells you about the two cars you are racing for position: the one a place ahead of you in your class and the one a place behind. Cars of other classes don't count.

| When | Shawn | Shawn (Short callouts) |
| --- | --- | --- |
| The first time about a driver | *"Chris is ahead, and we're catching. The gap is two point four seconds. B license, safety rating three point two. iRating one point five K."* | *"Chris ahead, two point four seconds. Closing. B license, …"* |
| Later, the same driver | *"Chris is catching us. The gap is one point four seconds."* | *"Chris is catching us. One point four seconds."* |
| A driver whose name isn't recorded | *"Car behind is catching us. The gap is one point four seconds."* | *"One point four behind. Closing."* |
| The gap holds steady | *"Chris is ahead of us. The gap is two point four seconds."* or *"Car ahead, the gap is two point four seconds."* | *"Chris ahead, two point four seconds."* or *"Two point four ahead."* |
| A new car already close to you | *"Chris is ahead of us. B license, …"* or *"Car ahead, B license, …"* | *"Chris ahead, B license, …"* or *"Car ahead, B license, …"* |

You hear about a car once it has held its place for five seconds, whether you passed someone, someone passed you, or a car between you stopped. After that you hear about it every three laps. Change that with the **Briefing every (laps)** slider, from 1 to 20.

- **The license, safety rating and iRating are said once per car.** Later briefings give only the gap and which way it is moving. If [Closing cars](#closing-cars-races) has already told you them, the briefing leaves them out. A team car that changes driver counts as new.
- **The gap** is left out when a new car is already within your gap alert threshold, when it is a minute or more or a lap apart, and when another call has just told you it.
- **Which way it is moving** compares this lap with the last at the same point on track, so it needs a full lap with the same car. While the gap holds steady, the engineer says only who it is and the gap.
- **The driver's first name** is used when the voice has a recording of it, or of a name close enough: Volodymyr is called Vladimir, and Tomi is called Tommy. For everyone else it is the car ahead or the car behind.
- **The car number instead**, if you prefer to match what you see on the car: set **Call Other Drivers By** to **Car number**, and you hear *"Car eighty-five is catching us."* whether or not the name is recorded.
- **It never talks over anything.** The briefing waits for the spotter and for every other call, for up to half a minute. If the car has lost its place by then, it is dropped. Two briefings on the same side are at least thirty seconds apart.
- **When it is silent.** In practice and qualifying, on the first lap after the start or a restart, under a full-course caution, once you have finished, on pit road, off the track, below 50 km/h, and for ten seconds after an incident of your own. A car that is in the pits, off the track or crawling is not mentioned. AI drivers have no ratings, so for them you hear only the gap.

Two opt-ins live under **Race Engineer Callouts → Briefing** in the Settings window, one for each side and both on by default, with **Briefing every (laps)** below them. **Call Other Drivers By** is with the main Race Engineer settings, under **Your Name**.

## Sector comparison (races)

The gap callouts tell you how far away a rival is; the sector comparison tells you who is quicker, and where on the lap. In race sessions, as you cross the start/finish line, the Race Engineer compares your recent laps with the cars around you in your **class** standings, sector by sector, using the track's own sectors from iRacing however many it has:

- **The car ahead and the car behind, as pace**, however far away they are: *"Chris ahead is slower than us by zero point three seconds. Most of it is in sector two."* The figure is your lap pace against theirs, read to the tenth. The line then names the one sector that adds the most to it, when one stands out: *"Most of it is in sector two."* when that sector carries at least half of the difference, and *"We gain the most in sector two."* or *"We lose the most in sector two."* when it is spread out.
- **The car ahead and the car behind, sector by sector**, when they are within 3 seconds: *"Chris ahead is slower than us in sector two. That's worth zero point two seconds."* names the sector where you can attack, and *"Chris behind is quicker than us in sector three."* the one to defend. This call goes first when it has something new to say.
- **The class leader**, now and then: *"Pace check. The leader is quicker by zero point eight seconds."* That is the pace alone, at most every 15 minutes, and it tells you too when you're the quicker one. When you are second or third in class and within one second a lap of the leader, you get the full comparison instead, with the sector where you lose the most and the one where you gain the most.

A driver whose name the voice has not recorded is called by car number (*"Car twelve ahead …"*), and so is everyone when you set **Call Other Drivers By** to **Car number**.

"Ahead" and "behind" mean your neighbours in the class standings, as in the [gap callouts](#gap-callouts-car-ahead--car-behind), not the cars nearest to you on track, and "the leader" is your class leader. A pace difference is called from 0.2 up to 5 seconds a lap: less is level, and more means that somebody is not racing. A sector is named only from a tenth of a second, and the attack and defence calls only from 0.15 seconds. You hear nothing about the leader when you lead your class, or when the leader is the car directly ahead, whom the calls about the car ahead already cover, unless you have switched those off.

The pace calls don't argue with what you've just heard. While the gap to a car is moving the other way, the pace against it waits, and so it does for half a minute after the engineer has told you the gap. A car in the pits is left alone.

**Clean laps only.** Each car's sector times are the middle value of its last three clean laps among the last five laps it completed, so one lap in traffic doesn't skew the picture and a stint from long ago never counts. A car that has left the track for good, in the garage or retired, is not compared with. A clean lap is one driven entirely on the racing surface with no full-course caution out: a lap with an off-track, a lap you start from or end in the pits, a lap under or ending a caution and the race's opening lap never count, for you and for every other car alike. So the first comparison can come at the end of lap 4. The engineer also compares only on a clean lap of your own: the lap you pit on, an off-track lap, a caution lap or a lap iRacing doesn't count gets no sector call.

**When he speaks.** At most one comparison every other lap, and only when there is news. A pace call is news about another car, when the quicker one becomes the slower one, or when the pace difference has moved by at least 0.3 seconds a lap and by at least a third since he last said it. An attack or defence call is news about another car or another sector. When more than one is due on the same lap, the car ahead goes first, then the car behind, then the leader, and the others wait for a later lap. If he spoke about the car ahead last, the car behind goes first. The sector call comes just after the lap time, never instead of it, and is one of the least urgent lines on the radio: if it has to wait until you complete another lap, or a caution comes out, it's dropped. Nothing is said once you've taken the checkered flag. A call naming a sector or a car number the voice has no recording for is skipped; the bundled voices record sectors one to ten.

Three opt-ins live under **Race Engineer Callouts → Gaps**, below the gap callouts and all enabled by default — see [the opt-in list below](#race-engineer-callouts-per-subject-opt-inout).

## Pit-box count-in

As you drive down pit road toward your box, the Race Engineer counts the remaining distance down so you know exactly when to stop without overshooting the stall: *"Five… four… three… two… one… pit now."* The marks are spoken by distance to the box — five at 120 m, four at 100 m, three at 80 m, two at 60 m, one at 40 m, and "pit now" at 20 m remaining — so the count tracks your approach regardless of pit-lane speed.

The box location comes straight from iRacing (`DriverInfo.DriverPitTrkPct`), so the count-in works on your very first stop of a session — no need to have visited the box before. Each mark is spoken once per pit-road visit and the count resets when you leave pit road, so a second stop counts down again. If you join pit road already within range, only the marks still ahead of you are spoken, and once you've passed the box the count stops. The six marks share a `pit-box` family, so a quick approach that crosses two marks in close succession cleanly preempts the in-flight clip.

The count-in fires whenever you're on pit road approaching your box, so it isn't tied to having requested pit service — a drive-through will count down too.

The count-in takes priority over the [pit entry readback](#pit-service-readback): a readback the count-in cuts short continues where it left off once the count is done, or starts over if you changed the queued service in the meantime.

## Pit road speeding

Go over the pit lane speed limit and a short tick starts repeating, about three times a second, for as long as you're over it — a beeper, like a road car's over-speed chime. It stops as soon as you're back at or under the limit, with the beep already sounding allowed to finish; a brief hold keeps a momentary dip across the limit from chopping the tone into pieces. Sitting right on the limit is silent, and you never have to drive under it to earn quiet. Unlike everything else the engineer says this isn't a spoken line and it doesn't wait its turn on the radio: it plays straight away, because a warning that arrives after the penalty is no warning at all.

**Driving without the pit limiter, it starts the moment you exceed the posted limit, with no grace margin.** That is deliberate: you are the one holding the speed, so the tick has to tell you the instant you drift over — if you're hearing it you are genuinely over.

**With the pit limiter engaged, it allows about 0.3 km/h before it speaks.** The limiter parks your car right on the limit rather than under it, and while it's holding you there you have nothing left to do about it — you can't lift, the car is already doing the only thing available. A tick in that situation would be nagging about something you've already handled. It still sounds if a limiter car is genuinely speeding, so a limiter that isn't holding is not silently ignored.

The cue fires on **every car**, whether or not yours has a pit limiter. Pit-road speeding penalties apply to everyone, and a car with no limiter is the one whose driver has no dashboard cue to fall back on.

It also starts if you're **already speeding when the engineer starts listening** — reconnecting to iRacing, or the plugin restarting mid-session after a deck software update. The tick describes what your car is doing right now rather than announcing a moment that has passed, so there's no sense in which it can be "too late to mention".

Two things are worth knowing about how it's mixed. The tick plays on the same channel as the [Radar](#radar) proximity ticks, so it follows your **Radar volume** — turning radar volume to zero silences this too. And it doesn't duck under spotter calls: if a car pulls alongside while you're speeding on pit road you'll hear both, which is deliberate, since both are telling you something you need at that moment.

### The spoken warning

Stay over the limit and the tick is joined by a spoken line. The tick is the reflex signal — it tells you *that* you are over — and the line is the escalation that tells you what to do about it. What it says depends on the car, because the remedy does:

- **A car with a pit limiter** hears *"You are speeding. Slow down."*
- **A car without one** hears *"Over the limit. Lift."*

A limiter car is almost always speeding because the limiter is off, so the useful instruction is to reach for the button. A car with no limiter has no button to reach for and has to lift instead. The line is chosen from whether your car **has** a limiter at all, not from how it is behaving, so neither one reaches the car it was not written for.

The tick itself is unchanged and still sounds on every car — the spoken line rides on top of it rather than replacing it.

Three opt-ins in the Settings window cover pit-road speeding, all on by default:

- **Race Engineer Callouts → Pit Speeding → Pit road speeding** — the repeating tick. Turning it off silences the cue entirely.
- **Race Engineer Callouts → Pit Limiter → Speeding (limiter car)** — the spoken line on cars that have a limiter.
- **Race Engineer Callouts → No Pit Limiter → Speeding (no limiter)** — the spoken line on cars that do not.

Turning the Race Engineer master off silences all three.

## Pit exit beep

The moment you cross the pit exit line, where the pit speed limit ends, a short rising two-note beep plays — so you know you can get on the throttle without looking at the dash. It plays whatever your speed: a car queueing out of a closed pit exit still hears it as it crosses the line. It rises where the [speeding tick](#pit-road-speeding) doesn't, so the two never sound alike: one means you're too fast, this one means the limit is off.

It only plays while you're driving. Getting out of the car, a tow or a reset back to the pits makes no sound, and neither does watching a replay.

Like the speeding tick, it isn't a spoken line, so it plays with every voice, a voice pack without a callout script included, and it doesn't wait its turn on the radio. The *"Limiter's still engaged"* reminder and the *"To confirm: …"* exit readback that can follow you out of the pits neither cut it short nor hold it back. It plays at your **Radar volume**, so turning radar volume to zero silences it too, but on a channel of its own, so the [Radar](#radar) ticking again as you rejoin the circuit can't cut it off.

It is off by default: turn it on in the Settings window under **Race Engineer Callouts → Pit Speeding → Pit exit beep**. Turning the Race Engineer master off silences it too.

## Limiter on beep

The moment your pit limiter switches on, a short falling two-note beep plays — so you know it took without looking at the dash, even when you press the button at speed on the way into the pits. It plays wherever you are: out on the circuit, on the pit approach, between the cones, or stopped in your pit box. It falls where the [pit exit beep](#pit-exit-beep) rises, so the two never sound alike: falling means the limiter now holds you, rising means the pit speed limit has ended. Neither sounds like the [speeding tick](#pit-road-speeding).

It doesn't matter who switched the limiter on: if iRacing's pit limiter driving aid engages it for you, that beeps too. Every switch-on beeps, so on, off and on again quickly gives two beeps. Switching it off makes no sound, so a quick double press on the way in that leaves it off gives one beep and then nothing — listen for the second one. A car without a pit limiter never hears it, since there is nothing to switch on.

It only marks a moment you were there for. A press while the crew is working on your car, or in the half second after they finish, makes no sound, and neither does a tow or a reset, getting in or out of the car, or watching a replay. Connecting to iRacing, or the plugin restarting, with the limiter already on is silent too: the moment it switched on has passed.

Like the pit exit beep, it isn't a spoken line, so it plays with every voice, a voice pack without a callout script included, and it doesn't wait its turn on the radio. The [pit entry readback](#pit-service-readback) and the [limiter reminders](#pit-limiter-reminders) on the way in neither cut it short nor hold it back. It plays at your **Radar volume**, so turning radar volume to zero silences it too, but on the same channel of its own as the pit exit beep, so neither the [Radar](#radar) ticking with a car alongside nor the [speeding tick](#pit-road-speeding) can cut it off.

It is off by default: turn it on in the Settings window under **Race Engineer Callouts → Pit Limiter → Limiter on beep**. Turning the Race Engineer master off silences it too.

## Pit limiter reminders

Speeding is only half of what can go wrong with a pit limiter, and what the engineer can usefully say about it depends on whether your car has one at all. So these callouts come in two groups that never both apply — the plugin checks for the limiter control itself rather than inferring it from how the car is behaving, and stays quiet when it cannot tell.

### Cars with a pit limiter

Four reminders, one for each state worth flagging:

- **Pit limiter reminder** — you head into the pits with the limiter off: *"Remember the pit limiter."* It is the first thing you hear, before the [pit service recap](#pit-service-readback) and before any line about other cars pitting. With the limiter already on you hear nothing. If you stay out after all while he is saying it, he [takes it back](#pit-service-readback).
- **Limiter off on pit road** — a couple of seconds into pit road and the limiter still is not on: *"The pit limiter is off. Please, turn it on."* This is deliberately the **second** thing you hear about it. The reminder above already nudges you as you arrive; this follows only if that went unheeded, and engaging the limiter in the meantime keeps it quiet. You hear it on the way out too: if you leave your pit box with the limiter off, it follows a couple of seconds after you get going, unless you have switched the limiter on or left pit road by then. If you cross the pit exit while he is saying it, he breaks off with a *"never mind"*.
- **Limiter dropped** — it was on and has come off again while you are still between the cones: *"Your limiter dropped. Turn it back on."* This is worded differently from the one above on purpose: "dropped" tells you it *was* engaged, which changes what you go looking for. Switch it back on before he gets to say it and he stays quiet.
- **Limiter still on after pit exit** — a moment after you rejoin the circuit the limiter is still engaged, quietly capping your speed: *"Limiter's still engaged. Switch it off."* The check happens about a second and a half after you leave pit road, and it re-reads the car at that point rather than at the moment you crossed the line — so switching the limiter off on your way out is silent, as it should be. If the engineer is mid-sentence when it comes due — and leaving the pits usually means he is, since he calls you out of the pit lane — the reminder waits its turn and follows, rather than being lost. It re-checks once more when it actually speaks, so a limiter switched off while it waited stays silent too.

These are the lines that would be nonsense on a car with no limiter, which is exactly why they are gated on having one.

### What they cut off

Only a second or two lies between the pit entry and the line where the speed limit starts, and a penalty costs more than a missed line. So the first three, the speeding warnings and the reminder for cars without a limiter stop most of what the engineer is saying, *"The car ahead is pitting."* included, even in the middle of a sentence. They also speak with a car alongside. They don't cut off a flag: they wait for it, except the speeding warning, which comes again five seconds later if you are still speeding. A flag that comes while one of them is being said follows it. **Limiter still on after pit exit** never cuts anything off.

### Cars without a pit limiter

A car with no limiter has nothing holding it under the limit and no dashboard cue to glance at, so instead of limiter reminders it gets the number itself on the way in:

*"Pit entry. Mind the limit. The pit speed limit is sixty kilometers per hour."*

The second half of that line is literally the [session-start briefing](#session-start) clip — the same recording of the limit, in the same units, rather than a second wording of the same fact. At a track whose limit has no recorded number the callout plays its opening line and stops there rather than reaching for a nearby one, so you may hear only *"Pit entry. Mind the limit."*

It plays as you head into the pit lane (on most tracks a second or more before the speed line, but not on the first lap of a race), at the same moment as the [pit entry readback](#pit-service-readback). The reminder speaks first and the readback follows it. When your car is placed straight into its pit stall (clicking **Drive**, a tow, or a reset), you have not driven in, so the reminder stays silent.

Every callout in both groups is individually switchable under **Race Engineer Callouts → Pit Limiter** and **→ No Pit Limiter**, all on by default.

## Laps of fuel left

In races, practice, qualifying and test sessions alike, the Race Engineer estimates how many full laps of fuel you have left and calls the count out once per lap, around the middle of the lap: *"We're estimating that we have about 3 laps of fuel left after completing this lap."* The count means full laps **after** you finish the current one, so when the tank won't cover another full lap the engineer switches to the dedicated *"Box this lap for fuel."* call. On ovals the engineer says "pit" instead of "box": *"Pit this lap for fuel."*

The estimate comes from the same validated fuel-consumption tracker as Session Info's **Laps to Empty** display — clean laps only, no out-laps, in-laps, tow laps, refuel laps, parade or cool-down laps, or qualifying laps polluting the average — so the spoken number tracks what the display shows. The count is always rounded down to whole laps, which already keeps it on the safe side: with the display reading 3.05 laps, mid-lap you'll hear *"about 2 laps"*. If you want the engineer to call you in earlier, set a **safety margin** (0–3 laps in 0.1 steps, default 0), which is subtracted from the estimate before the count is derived. The average starts from the clean laps iRaceDeck [remembers](/docs/getting-started/settings/#what-iracedeck-learns-about-tracks) for your car at this track, so the countdown can speak from the first lap; somewhere new, the engineer stays silent until you've driven one clean lap. A qualifying lap never counts, so in qualifying the countdown speaks only when there are laps to remember.

Each count announces at most once per stint, and only on the way down — saving fuel and raising the estimate never re-announces a higher count, and a count already spoken stays spoken. When the estimate drops several counts between laps you hear only the current one, never a stale burst. A refuel re-arms every count for the new stint. The eleven callouts share a `fuel` family, so a fresher count cleanly preempts one still playing; the 1-lap warning and the box call are treated as must-hear (they cut lesser chatter mid-sentence), 2–3 laps rank with the safety callouts, and 4–10 laps are ordinary commentary.

In a race, the engineer also stays quiet when refueling wouldn't help — and says so, once. When the fuel in the tank covers what's left of the race, no count is announced. That check is made on the tank itself with a small allowance for estimate error, not after any safety margin you set, which is there for the pit decision earlier in the stint — so a tank that will make it to the flag doesn't get a box call on the last lap or two; instead, once the race is inside its last 10 laps and the tank covers them **with at least a lap to spare**, you hear a one-time *"We have enough fuel to finish the race. No need to box for fuel."* confirmation (*"No need to pit for fuel."* on ovals), which stays latched until a refuel or a later real warning re-opens the fuel callouts. A tank that covers the distance but without a lap to spare stays silent both ways — no warning, but no promise either at the estimate's precision. (In a race of 10 laps or fewer the confirmation effectively becomes a strategy brief near the start: no fuel stop needed.) The consumption and lap-time averages behind all of this exclude caution laps, so slow laps behind the pace car can't skew the estimate toward a false all-clear. This works in **every race format**: a lap-limited race compares the tank against the laps left, and a **timed race** works out when the race actually ends from the session clock and the leader's recent lap times, since the clock expires on the leader's race: the leader takes the white flag at their first crossing after the clock runs out, so the engineer works out from where the leader is on their lap when that will be, and counts one lap more when it's too close to call. If you'll still be within a lap of the leader when the flag falls, your laps are counted from theirs, since you take the flag at your next crossing after them; otherwise your own lap times decide how many laps you still start. A race with both limits uses whichever ends the race sooner. The reassurance re-arms after a refuel, and if a consumption spike later shrinks the estimate below the race distance the warnings come back (coverage is re-evaluated every lap — suppression never eats a genuine emergency), followed by a fresh reassurance if you save your way back to coverage. Everything only suppresses on a positive "the fuel covers the race" determination: if neither the lap count nor the clock and lap times can be read, the callouts keep coming.

Your own final lap and everything after the checkered are always quiet, though, even when the estimate says the tank is short: at that point the estimate isn't precise enough to tell a real shortage from a scare, so the engineer leaves the last lap to you. The final-lap silence latches when you take the white flag and holds even if a caution replaces the white mid-lap — but a new green flag (overtime, or a restarted race) re-opens the fuel callouts, so an extended race never goes without its warnings.

Outside a race the countdown runs the same way, without the checks that only mean something in a race. Your own final lap and everything after the checkered stay quiet here too: in practice and qualifying iRacing shows the white flag when you start your own last lap, and the engineer goes quiet for that lap. A session with a lap limit, such as a Lone Qualify, checks the tank against the laps it still counts for you, so a qualifying run fuelled for its laps with a little to spare hears no warning, and one lap short it does. A session with no lap limit has no distance to cover, so the count follows the tank alone. The timed-race estimate from the leader's lap times and the *"We have enough fuel to finish the race."* confirmation are race-only. Warmups and heat races follow the **Race** switch below but get these checks rather than the race ones.

You choose which kinds of session you hear the countdown in under **Race Engineer Callouts → Speak in**, just above the Fuel checkboxes: **Race**, **Practice**, **Qualifying** and **Test**, all on by default. Offline Testing counts as Test; warmups and heat races count as Race. A kind left unchecked hears none of the countdown, and **Enough fuel to finish** also needs **Race**. The per-count checkboxes are shared by every kind, so the counts you picked for races are the ones you hear in practice too. A change takes effect from the next count, even mid-session. Replays never speak the countdown.

Which counts you hear — and the reassurance — is configurable per callout under **Race Engineer Callouts → Fuel** — see [the opt-in list below](#race-engineer-callouts-per-subject-opt-inout).

## Corner names (practice & test)

When you're learning a track, coaching videos, setup guides, and community references name corners — *"brake later into Eau Rouge"* — rather than cite distances. In **practice and test sessions** the Race Engineer announces each named corner as you approach it: just the bare name — *"Eau Rouge."*, *"Turn five."* — timed to land **before** the corner, not in it. The lead scales with your speed: the call fires when your projected position a configurable number of seconds ahead (default **1 second**, tunable 0–5 s under **Race Engineer Callouts → Corner call lead**) crosses the corner's entry marker, so a fast approach announces earlier down the road than a slow one. Keep the lead short — through a sequence of consecutive corners a long lead blurs the calls together; a fresher corner always preempts one still being spoken.

Names are spoken the way a local would say them: *Brünnchen* and *Südkurve* in German, *Acque Minerali* in Italian, *Château d'Eau* in French, and so on for Dutch, Spanish and Portuguese names.

Each corner announces once per lap. Resetting to the pits or getting towed starts a fresh run — the corners announce again on your next pass. Nothing is announced while you drive down pit road, in race or qualifying sessions, while watching a replay, or when you're out of the car.

Corner data © 2025 [Lovely Sim Racing](https://github.com/Lovely-Sim-Racing/lovely-track-data) (lovely-track-data, modified: pruned and normalized for iRaceDeck), corner names by Racing Circuits — [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/), used with permission — thank you! The dataset covers roughly 68 iRacing track configurations with named turns; tracks outside it simply stay silent, and dataset updates ship with plugin releases.

Three opt-ins live under **Race Engineer Callouts → Corner Names and Sectors** — the corner-name announcement itself, the toggle acknowledgment and the [sector starts](#sector-starts-practice--test), all enabled by default — see [the opt-in list below](#race-engineer-callouts-per-subject-opt-inout). The Pit Crew action's [**Corner Names** mode](#corner-names) flips the corner names, the sector starts or both from a deck key, with a spoken confirmation.

### Sector starts (practice & test)

In the same sessions the engineer also tells you where each sector begins — *"Sector two."*, *"Sector three."* — using the track's own sectors from iRacing, however many it has. The call is timed by the same **Corner call lead** as the corner names, so it lands as you reach the sector line, and changing the lead moves both. Sector one starts at the start/finish line and is never called, so a three-sector track gives you *"Sector two."* and *"Sector three."* each lap. When a named corner comes due at about the same moment as a sector start, you hear both, each at its own point and neither cutting the other: the one you reach first is spoken first and the other follows straight after it. Usually that is *"Sector three."* on the sector line with the corner name close behind, up to about a second late. If the second would have to wait more than a second and a half for the first, it is skipped rather than called after you have passed its point. Each sector start is called once per lap, and like the corner names, nothing is called on pit road, in qualifying, warmup or the race, or while watching a replay. A track whose first sector does not start at the start/finish line gets no sector calls. Switch them off with **Sector starts (practice/test)** under **Race Engineer Callouts → Corner Names and Sectors**, or from the Pit Crew action's [**Corner Names** key](#corner-names), whose long press toggles them by default.

## Spotter (side-awareness calls)

The Race Engineer voices spoken side-awareness as cars come and go alongside you — "Car left.", "Two cars right.", "Three wide.", a de-escalation "One car left.", combined swaps like "Clear right. Car left.", and a final "Clear." — plus a short repeating "Still there." reminder for as long as a car stays beside you. This is a **Race Engineer voice callout family** (like flags, position, or lap time), not a separate Stream Deck mode or button: it's gated by the Race Engineer master (the **Race Engineer Toggle** button) plus two Settings window opt-ins, both on by default. With the engineer off, the spotter is silent.

The wording adapts to the track. On a **road course** (no track rotation) the calls use left/right. On an **oval** the engineer uses inside/outside, derived from `WeekendInfo.TrackDirection` — a left-going oval makes your left "inside", a right-going oval reverses it. You don't configure this; it follows the loaded track automatically.

A proximity call is **always heard, and right away**: when a car pulls alongside (or the picture changes — a second car arrives, sides swap, it goes three wide), the call cuts whatever the engineer is saying mid-sentence, no matter how important — even a meatball or fuel-critical line loses the microphone to "Car left.". Only a line that is almost done, with a second or less to go unless you set it otherwise, is left to finish first. The call then says what is beside you at that moment, and nothing if the car has already gone. To have the spotter never wait, turn on **Spotter calls always cut in** (see [Let a line finish](#let-a-line-finish)). Critical calls aren't lost, though: a meatball, fuel-critical, or start-gantry line that gets cut (or that arrives while a spotter call is speaking) plays again as soon as the proximity call ends. The informational lines ("Clear." and the "Still there." reminder) are politer: they interrupt routine chatter but never cut a critical call — or a proximity call still being spoken.

While a car is alongside, the spotter also holds an exclusive focus on the engineer's Voice bus, so routine chatter (lap times, position updates, pit recaps) is held back to keep the channel clear — but safety-critical flag callouts still break through. The moment the car clears, the floor releases and any held chatter resumes.

"Clear" is buffered so it doesn't stutter when a car sits right on the detection boundary. Instead of calling clear the instant the proximity signal blinks off, the spotter waits until the car has actually pulled away — the gap to the nearest car (computed from each car's lap-distance and the track length) has to grow by about half a metre before "Clear" plays. If a car somehow separates purely sideways so that gap never grows, a short timeout clears anyway.

The spotter reads the **same proximity signal as the Radar mode** but is otherwise independent: Radar is the non-vocal proximity tick on the Alerts bus, the spotter is a spoken voice call on the Voice bus. Run either, both, or neither — with both enabled you'll hear a tick *and* a spoken call when a car pulls alongside.

Two callout opt-ins live under **Race Engineer Callouts → Spotter** in the Settings window, both on by default, plus one timing setting:

- **Announce cars around you** (`calloutEnabledSpotterCars`) — every transition call (car / two cars / one car / three wide / clear / combined). Turning this off silences the spoken calls while leaving the focus gate and the "still there" reminder logic intact.
- **Repeat reminder while alongside** (`calloutEnabledSpotterStillThere`) — the "Still there." / "Hold your line." loop that repeats for as long as a car stays beside you.
- **Reminder interval (s)** (`spotterStillThereSeconds`, 1–10, default 3) — how often that reminder repeats. Read live, so a change takes effect on the next reminder without a restart.

## Faster class approaching

In a session with more than one class, the engineer tells you when a car of a faster class is catching you: that it is coming, how many cars are in between, and when it is right behind you.

| When | Shawn | Shawn (Short callouts) |
| --- | --- | --- |
| The car is coming | *"Faster car approaching. Two cars in between."* | *"Faster car. Two cars between."* |
| Nobody is in between | *"Faster car approaching."* | *"Faster car."* |
| Several arrive together | *"Faster cars approaching."* | *"Faster cars."* |
| It has passed a car in between | *"One car in between."* | *"One car."* |
| It is about to be with you | *"Faster car right behind us."* | *"Right with us."* |

The first call comes when the car is closing on you and is three seconds behind, or about the **Faster class notice** away from being right behind you, whichever is first. The notice is 15 seconds unless you change it. A car that is already closer than 1.2 seconds, as after your pit stop, gets only the last call. That one comes when the car is within 0.7 seconds of you, or about six seconds before it reaches you.

The engineer names no time. How soon a car arrives can only be estimated, from the two classes' reference laps in iRacing and from how fast the car has closed on you over the last half minute, and in a real race that can be far off. The closer the classes are in pace, the less the notice counts: such a car is called three seconds behind you, and can then need more than half a minute to get past.

A faster class is one with a shorter reference lap than yours. The gap is measured on the road, so a car counts whether it is lapping you or racing its own class for position.

- **Cars in between.** Every car on the track between you and the faster car counts, whatever its class. Cars in the pit lane do not. From four up the engineer says *"Several cars in between."* The number is called again only when it goes down, and *"No cars in between now."* only with some seconds to go before it is right behind you.
- **Once per car.** A car is not called again until it has passed you or has stayed away for a full lap.
- **Cars close together.** Faster cars within about three seconds of the one ahead are one group with one first call, about when the first of them arrives. Each gets a last call of its own, unless the engineer has made one in the last five seconds.
- **Next to other calls.** The last call waits while a car is beside you, which is the spotter's to call, and is left out when the engineer has called the blue flag in the last five seconds.
- **When the calls are silent.** On pit road, when you are stopped or crawling, before the start of a race and in the first lap after it, under a full-course caution and in the lap after the restart, and once you have finished. In a single-class session nothing is ever called.

The calls cut in over background lines such as a gap call, which the engineer picks up again afterwards. They wait up to four seconds for any other line to finish. A first call that would then leave less than about ten seconds before the car arrives is dropped, and so is every update to it.

The **Faster class approaching** opt-in, on by default, and the **Faster class notice** slider are under **Race Engineer Callouts → Traffic** in the Settings window.

## Closing cars (races)

In a race, when a car comes within four seconds of you, the engineer tells you who it is: the driver's license and safety rating, and their iRating. Below a safety rating of 1.95 he adds a warning. If you're catching a car of another class, he also says whether that class is slower or faster than yours.

| Safety rating | Shawn | Shawn (Short callouts) |
| --- | --- | --- |
| 1.95 and above | *"Car behind, B license, safety rating three point one. iRating four point four K."* | the same |
| Below 1.95 | *"Car behind, A license, safety rating one point six. Be careful with that car. iRating two K."* | *"… Careful with that one. …"* |

| Situation | Both voices |
| --- | --- |
| Catching a car of a slower class | *"Slower car ahead, B license, safety rating three point one. iRating four point four K."* |
| Catching a car of a faster class | *"Faster car ahead, B license, safety rating three point one. iRating four point four K."* |
| The same, when the driver has no rating | *"Slower car ahead."* or *"Faster car ahead."* |

The car is the nearest one ahead of or behind you on the road, however many laps apart you are. The safety rating is cut to one decimal, so 2.49 is "two point four", and the iRating is rounded to the nearest hundred. A license other than Rookie, D, C, B or A is left out of the line, and so is an iRating iRacing doesn't show.

- **Once until it has been away.** A car is not announced again while it stays near you, however long that is. It is announced again once it has been more than 30 seconds away, which a pit stop usually takes, or when a team car changes driver. On a lap under about a minute no car gets that far, so each is announced once.
- **Not twice in a row.** If the [briefing](#briefing-races) has already told you the driver's ratings and the car has stayed around since, it is not announced when it comes close. The warning about a driver below 1.95 is still given.
- **It waits for the spotter.** The line never talks over the spotter or any other call. If the spotter cuts it off, the engineer says it again afterwards, unless the car is no longer the nearest one ahead or behind. If the car has passed you in the meantime, he names the side it is on now.
- **Cars of another class** are only announced ahead of you, and only while you are catching them. About one behind you, that it is coming is what matters, which [Faster class approaching](#faster-class-approaching) tells you. A slower class is one with a longer reference lap than yours. When the two are within about 2 % of each other, the car is just *"Car ahead"*. A faster car that has just gone past you is not announced, since it is pulling away.
- **The class by itself.** *"Slower car ahead."* or *"Faster car ahead."* comes alone when the rest of the line isn't said: for an AI driver, or when the line for that driver's safety rating is switched off or missing from your voice.
- **When it is silent.** In practice and qualifying, on the first lap after the start or a restart, under a full-course caution, once the race is over, on pit road, off the track, below 50 km/h, and for ten seconds after an incident of your own. AI drivers have no rating, so the only thing you hear about them is the class of one you are catching.

Four opt-ins live under **Race Engineer Callouts → Closing Cars** in the Settings window, all on by default.

## Traffic at the pit exit

When you leave your pit box after a stop, the Race Engineer works out whether a car on the track will reach the end of the pit exit lane at about the same time as you. He looks at every car on the track or just off it, whatever its class and the pace car included, and works out when each one will get there from iRacing's own reference lap times, so the track's fast and slow sections are already in the number. Cars in the pits and cars that are not on the circuit at all — being towed, in the garage or not in the car — are left out, and a car that has stopped on the track is not counted as approaching.

He warns you; he never tells you what to do: the engineer tells you what traffic to expect, and how you merge is your call, made with your own mirrors.

### What the engineer says

Some of the lines in iRaceDeck's two voices:

| When | Shawn, for example | Shawn (Short callouts), for example |
| --- | --- | --- |
| Leaving the pits, traffic expected | *"We're estimating traffic at the pit exit. Watch out."* | *"Traffic likely at pit exit. Watch out."* |
| Leaving the pits, no traffic expected | *"Looks like the pit exit will be clear."* | *"Pit exit looks clear."* |
| In the pit exit lane, a car close at the merge | *"Watch for cars."* | *"Watch for cars."* |

The two pit exit calls each have four wordings, picked at random each time; the merge warning is one line.

The pit exit calls, the merge warning included, play with the radio frame.

### Leaving the pits

From the moment you leave your pit box, the engineer works out when you will reach the end of the pit exit lane, where it joins the track — at the pit speed limit to the end of pit road, then at racing pace — and whether a car on the track will get there at about the same time. A car counts as traffic when it arrives anywhere from **Pit exit window before you** (default 2 seconds) ahead of you to **Pit exit window after you** (default 4 seconds) behind you. The window is wider behind you on purpose: a car arriving after you is at full speed while you are still accelerating, so it closes on you, while one that gets there first is already ahead and matters only when it is practically alongside.

He makes the call about three seconds before you reach the end of pit road — straight away as you pull out, if your box is closer to the end than that — so you hear it before the pit exit unless a more urgent call is holding the radio, which can delay it or, for the traffic warning, drop it, and again only if the answer changes, and stays changed for about a second, before you reach the end of the exit lane. On a track where pit road ends right at the merge, that puts the call three seconds before the merge. Both lines are worded as the estimate they are — a lot can still happen before the merge — and carry no number: at the pit exit the window is the information, and you cannot sit and wait the way a stopped car can. Both cut in over the engineer's routine calls: the *"To confirm: …"* [exit readback](#pit-service-readback) and the [tire wear report](#tire-wear-report) are held back and play after it. The traffic warning also cuts a caution or flag call; neither line cuts the meatball, the start lights, a fuel-critical warning or the spotter. Nothing more is said once you are back on the track, and a tow, a reset or leaving the car ends it too. A drive-through, which never stops in your box, gets no call.

So that the call does not cut off a line that has only just started, the engineer starts no routine line from about seven seconds before the end of pit road until you are back on the track, or for 20 seconds at most. A line already playing finishes if it can, and one that waits too long, about eight seconds for most, is left out rather than said late. Flags, the spotter, the pit speeding and pit limiter warnings, and anything you ask for with a key are still said at once. Nothing is held back on a track where the call cannot come, or with **Traffic at pit exit** switched off.

Once you are past the end of pit road, in the exit lane, he adds a short *"Watch for cars."* if a car is going to reach the merge within **Pit exit merge warning** (default 1.5 seconds) of you, ahead or behind, whatever the first call said, and only once. It is for a car that will truly be there with you, so a car he cannot time never triggers it. It cuts in like the traffic warning, and a pit exit call still playing when it comes is cut short.

The call needs to know where the track's pit road ends and where the exit lane joins the track, which iRaceDeck [learns while you drive](/docs/getting-started/settings/#what-iracedeck-learns-about-tracks). On a track where it has not learned both yet, there is no pit exit call at all rather than a guess. Online, that usually takes two of your own pit stops at the track, because iRacing does not report other drivers' pit road reliably there; what it learns is kept, so from then on the call is there on every visit — until iRacing changes the track's layout, when the call stays silent again until iRaceDeck has relearned both points.

### Multiclass races

Every car is timed at its own class's pace. iRacing keeps a separate reference lap per class, so the engineer learns each class's reference lap from that class's cars as they drive and times every car against its own: a prototype closing on your GT car is timed at prototype pace, not at yours. A class's timing is exact once its cars have driven past the point in question, which is usually within the first lap; until then it is estimated from the class's lap time.

A car that cannot be timed at all — which should practically never happen — never turns the call into a reassuring one: it counts as traffic.

### When the radio is busy

A newer pit exit call replaces an older one, whether it is still waiting or already playing, and once *"Watch for cars."* has been said, nothing more is said about that exit. The traffic warning and the merge warning wait at most three seconds for the radio and are dropped after that rather than played late, since by then the car they are about has gone by. The clear call waits its turn like other callouts, since a change in the traffic replaces it with a newer call. A pit exit call that a more urgent call cuts off is not repeated afterwards, and one that has not started by the time you are back on the track, or after a reset to the garage, is dropped; a call already playing finishes.

The **Traffic at pit exit** opt-in, on by default, and the three pit exit sliders above live under **Race Engineer Callouts → Traffic** in the Settings window — see [the opt-in list below](#race-engineer-callouts-per-subject-opt-inout). With the Race Engineer master off, the calls are silent.

## Readouts on request (Session Info)

Besides the calls it makes on its own, the engineer reads out a figure when you ask for it: press a [Session Info](/docs/actions/display-session/session-info/) key showing fuel used last lap, average fuel per lap, track temperature or air temperature, and the engineer says the value the key shows. It is switched per key with **Speak value on press**, not under **Race Engineer Callouts** — see [Speak value on press](/docs/actions/display-session/session-info/#speak-value-on-press).

## Race Engineer Callouts (per-subject opt-in/out)

Some sessions throw the same flag over and over — debris that goes on/off every lap, rolling local yellows in a busy multi-class race. The **Race Engineer Callouts** section on the [Settings window](/docs/getting-started/settings/#race-engineer)'s **Race Engineer** tab lets you switch off any individual callout while keeping the rest. The choice is plugin-global (every Pit Crew button agrees) and takes effect **live**: unchecking a callout stops new ones of that subject on the next event, but does **not** cut a callout already playing.

### Test mode

**Race Engineer Callouts → Test mode → Play every call** in the Settings window turns every callout on at once, including the ones that are off by default. It is off by default, and made for testing calls or a voice pack.

- Your own choices are never changed. The checkboxes and the *24 of 26 on* counts keep showing them, and a checkbox you change while test mode is on counts once it is off. The same goes for the [Corner Names](#corner-names) key: it keeps showing and switching your own choice, while the corner and sector calls play either way.
- It stays on until you turn it off, also after a restart. An orange note above the sections says that it is on, and the plugin's log does too.
- The Race Engineer still has to be on. The volumes, the voice, every slider and each call's own conditions apply as usual, so a race-only call still waits for a race.

### Every callout

Under **Flags**, all 19 flag callouts are toggleable, all enabled by default:

- **Yellow (local)**, **Yellow (full course)**, **Yellow waving (local)**, **Caution waving**, **Yellow cleared**
- **Green**, **Blue**, **White**, **Red**, **Black**
- **Disqualify**, **Furled**, **Furled cleared**, **DQ scoring invalid**
- **Crossed**, **Green held**
- **Checkered**, **Debris**, **Meatball**

Disabling a flag also disables its preemption — a disabled callout can't interrupt one already playing. When **Meatball** is disabled, no meatball callout fires; the flag itself is still active in iRacing and you'll still see the on-screen indicator.

Under **Start Lights**, two callouts are toggleable independently, both enabled by default (see [Start Lights](#start-lights) above for the full behavior):

- **Start lights** — the get-ready line (standing starts) and the go line (the start of the race). Disabling silences both without affecting the numeric countdown. A restart after a full-course caution is not covered here — it has its own **Restart** switch under **Caution** below.
- **Start countdown** — the four numeric marks (ninety / sixty / thirty / ten) spoken during the standing-start countdown window. Disabling silences the numbers without affecting the gantry lines.

Disabling either does not affect the other. On a rolling start only the go line applies; the rest of the lead-in comes from the **Rolling Start** callouts below and the **Green held** flag callout.

Under **Rolling Start**, three callouts are toggleable, all enabled by default (see [Rolling Start](#rolling-start) above for the full behavior). They only ever fire in a race, while you are live in the car, during the formation of a rolling start:

- **Pace car moving** (`calloutEnabledRollingStartPaceCar`) — the pace car pulling away, with the car you form up behind and, on a double-file oval, your lane.
- **One lap to green** (`calloutEnabledFlagOnePaceLapToGo`) — the last pace lap of a two-lap formation, with the car ahead and the lane. This is the switch that used to be **One pace lap to go** under **Flags**: the row has moved and been renamed, and it keeps the value you had.
- **Car ahead changed** (`calloutEnabledRollingStartLineupChanged`) — the car you form up behind has changed during the formation. Separate from the **Caution** switch of the same name.

Under **Opponent Pits**, two callouts are toggleable, both enabled by default (see [Opponent pit entries (races)](#opponent-pit-entries-races) above for the full behavior):

- **Leader pitting** (`calloutEnabledOpponentPitLeader`) — the race/class leader entering the pits.
- **Nearby competitor pitting** (`calloutEnabledOpponentPitNearby`) — same-lap cars within two positions of you (ahead / behind / numbered), including the "other cars pitting as well" call. A car whose call is switched off isn't counted when several go in together.

Under **Incident Ahead**, one callout is toggleable, enabled by default (see [Incident ahead](#incident-ahead) above for the full behavior):

- **Incident ahead** (`calloutEnabledIncidentAhead`): the warning about a car that has crashed or stopped on the road ahead of you.

Under **Opponent Flags**, four callouts are toggleable, all enabled by default (see [Opponent penalty flags (races)](#opponent-penalty-flags-races) above for the full behavior):

- **Slowdown (furled black flag)** (`calloutEnabledOpponentFlagFurled`) — a slowdown penalty on a car that matters to you.
- **Black flag** (`calloutEnabledOpponentFlagBlack`) — a black flag on a car that matters to you. (The combined "several cars around us have penalty flags" call isn't tied to any one of these toggles — it only ever describes flags you've left enabled.)
- **Meatball (repairs)** (`calloutEnabledOpponentFlagMeatball`) — a meatball (mandatory repair) flag on a car that matters to you.
- **Disqualified** (`calloutEnabledOpponentFlagDisqualify`) — a disqualification on a car that matters to you.

Below the four checkboxes, **Opponent flag range (s)** (`opponentFlagRangeSeconds`, 1 to 10 seconds, default 3) sets how close in the race a car in your class has to be, ahead or behind, before its flag is announced. A change applies to the next call.

Under **Pit Service**, four callouts are toggleable independently:

- **Pit entry readback** — the "We're taking fuel, …" recap that fires as you roll onto pit road (and refires on any toggle while you're still on pit road).
- **Pit exit readback** — the "To confirm: …" recap that plays after a short delay once you've left pit road.
- **Tire wear report** — the tread left on all four tires and where the wear is heaviest, read after a stop you drove into, right behind the exit readback (see [Tire wear report](#tire-wear-report) above). Enabled by default.
- **Pit service requests** — every per-toggle confirmation (fuel on/off, tire-set selection, compound switch, windshield-tearoff on/off, fast-repair on/off). Switching this off silences the engineer on every Stream Deck pit-service press while leaving the readbacks intact.
- **Autofuel changes** (`calloutEnabledPitServiceAutoFuel`) — the four *"Auto fuel is on/off…"* lines spoken when iRacing's autofuel is switched on or off, each naming the fuel request it leaves you with. Switching this off silences all four and keeps your own fuel toggles confirmed.

Disabling any one of the four does not affect the others.

Under **Pit Service Status**, eight callouts are toggleable independently — one per non-idle `PlayerCarPitSvStatus` value, all enabled by default:

- **In progress**, **Complete**
- **Too far left**, **Too far right**, **Too far forward**, **Too far back**
- **Bad angle**, **Can't fix that**

Disabling a status only suppresses future events of that subject; an in-flight callout completes naturally. Disabling all eight silences the in-stop status family while leaving readbacks, flag callouts, and damage heads-ups intact. Each of the four positioning statuses and **Bad angle** also covers its [repeated correction](#repeated-positioning-corrections) — one checkbox governs both the initial call and the follow-ups. **Complete** also covers the release after a stop with nothing to do, since both are the same *"Done. Go."* call.

Under **Damage**, one callout is toggleable, enabled by default:

- **Repair needed** — the spoken heads-up the engineer plays the first time iRacing reports damage that requires repair (rising edge of `EngineWarnings & (MandRepNeeded | OptRepNeeded)`). Disabling this only silences the live damage callout; the pit-service readback's damage-aware fast-repair line is unaffected.

Under **Incidents**, six callouts are toggleable — one per incident category, all enabled by default (see [Incident callouts](#incident-callouts) above for the full behavior):

- **Off track** (`calloutEnabledIncidentOffTrack`), **Out of control** (`calloutEnabledIncidentOutOfControl`)
- **Contact (wall)** (`calloutEnabledIncidentContactWorld`), **Collision (wall)** (`calloutEnabledIncidentCollisionWorld`)
- **Contact (car)** (`calloutEnabledIncidentContactCar`), **Collision (car)** (`calloutEnabledIncidentCollisionCar`)

Under **Session Start**, one callout is toggleable, enabled by default:

- **Session start conditions** — the greeting + situational brief (session type, pit speed limit, track and air temperature, track wetness) the engineer reads when a **practice or qualifying** session starts (a few seconds in, whether or not you leave the garage). Race sessions are covered by **Race → Race start** below — disabling this checkbox does not affect the race readout.

Under **Race Engineer Toggle**, one callout is toggleable, enabled by default:

- **Toggle on/off acknowledgment** — the *"Okay, going silent." / "Roger, resuming communication."* line the engineer plays on every Pit Crew Race Engineer Toggle press. Disabling it keeps the toggle visually silent (only the button's status bar and border indicate the new state).

Under **Telemetry Connect**, one callout is toggleable, enabled by default:

- **Confirm Race Engineer on telemetry connect** — the *"<name>, radio check. Standing by."* line the engineer plays the first time iRacing telemetry starts flowing in a session. Also fires on a real reconnect (iRacing close + relaunch, transient SDK drop) but not on every telemetry tick. Gated on Race Engineer being enabled as well — if the master gate is off, no radio check fires regardless of this opt-in.

Under **Lap Time**, three callouts are toggleable, all enabled by default (see [Lap Time](#lap-time) above for the full behavior, and for which one speaks when more than one applies):

- **New best lap** (`calloutEnabledLapTimeBestLap`) — the post-S/F announcement of your lap time when iRacing takes your lap as a new personal best (or as your first best of the session). With it off, that lap goes to **Every lap** when that is on.
- **Every lap** (`calloutEnabledLapTimeEveryLap`) — every completed lap iRacing counts that no other lap-time call speaks for, in any session, read to the thousandth; out-laps and in-laps stay silent.
- **Fastest lap of the race** (`calloutEnabledFastestLap`) — races only: a new fastest lap of the race in your class, whoever set it, from each car's third lap on. With it off, a fastest lap of the race you set yourself is read out by **New best lap** instead.

Under **Position**, two callouts are toggleable, both enabled by default:

- **Position changed** — the qualifying / race per-lap callout that fires when your effective position changes (improvement, worsening, or first-fix), plus the qualifying-only pole call, hold-position status and *"That lap didn't count."* line. Disabling this silences only the per-change announcement; the every-3-laps race-status callout below stays independent.
- **Places gained or lost in the pits** (`calloutEnabledPositionPitVisit`) — races only: the *"We lost positions during the pit. We're currently pee eight."* call, or the same for places gained, shortly after you rejoin from a stop or a drive-through that changed your place (see [Places gained or lost in the pits](#places-gained-or-lost-in-the-pits-races)). Disabling it silences only this call; the overtake callouts stay quiet through the visit either way.

Under **Qualifying**, one callout is toggleable, enabled by default (see [Qualifying Lap Invalidation](#qualifying-lap-invalidation) above for the full behavior):

- **Lap invalidated** — the *"This lap will be invalidated."* announcement (plus the laps-remaining tail) the engineer plays when you pick up an incident on a counted qualifying lap. Disabling this doesn't change how iRacing scores the lap — it only silences the announcement.

Under **Race**, four callouts are toggleable, all enabled by default:

- **Race start** — the greeting + grid-position + conditions brief the engineer reads a few seconds after the session changes to a race ("Time to race. Niklas, qualifying put us to P seven. …"). Replaces the session-start callout in race sessions, so there's no double-greeting.
- **Start review** (`calloutEnabledRaceStartReview`) — the verdict on your start and your position, about two thirds of the way round the first lap (*"Good start. We've made a bit of ground. We're currently pee seven."*) and, after a poor start, how much race is left to fix it (see [Start Review](#start-review) above). Race sessions only.
- **Position status (every 3 laps)** — the periodic *"We're currently pee five."* status (or *"We're still leading the race. Keep it up."* when you're P1) the engineer reads every 3 laps while your effective position holds. Race sessions only.
- **Final result** — the *"Niklas, we won!"* / *"second place"* / *"podium"* / *"the race is over. The final result for us is pee seven."* line that fires once when you cross the line under the checkered. Race sessions only.

Under **Race Distance**, the [halfway](#halfway-races) call and each mark have their own checkbox (see [Laps to go](#laps-to-go-races) above for the full behavior). **Halfway through the race**, **10** and **5 laps**, **every full hour**, and **30**, **10** and **5 minutes** are enabled by default, the others are off:

- **Halfway through the race** (`calloutEnabledRaceHalfway`) — the middle of the race, with how much is left (see [Halfway](#halfway-races) above).
- **400 … 2 laps to go** (`calloutEnabledRaceLapsLeft400` … `calloutEnabledRaceLapsLeft2`) — the call at that many laps left. Races that end on laps only.
- **Every full hour to go** (`calloutEnabledRaceTimeLeftHourly`) — each full hour left, from 23 down to 1. Races that end on time only (see [Time to go](#time-to-go-races) above).
- **50 … 5 minutes to go** (`calloutEnabledRaceTimeLeft50` … `calloutEnabledRaceTimeLeft5`) — the call at that many minutes left. Races that end on time only.

Under **Overtakes**, four callouts are toggleable, all enabled by default:

- **Gained position** — the *"Nice pass. That puts us to pee five."* line on a sustained mid-race gain, including the dedicated *"Nice pass! We're now leading race."* variant when the pass takes you to P1.
- **Lost position** — the *"Come on... &lt;name&gt;, don't give up positions like that. We're now in pee five."* line on a sustained mid-race loss.
- **Gained on cars in the pits** (`calloutEnabledOvertakePittedCars`) — the *"We gained positions by passing pitted cars. We're currently pee six."* line after a trip past the pits (see [Overtakes](#overtakes-gained--lost-during-a-race) above). With it off, those places are silent; they are never announced as a pass.
- **Car ahead after a pass** (`calloutEnabledOvertakeNextAhead`) — the *"Sam ahead."* line when the next car is less than three seconds ahead (see [The car ahead after a pass](#the-car-ahead-after-a-pass) above).

Each direction is independent — drivers who want the congratulations but not the chastisement (or vice versa) get per-direction control.

Under **Gaps**, five callouts are toggleable, all enabled by default (see [Gap callouts](#gap-callouts-car-ahead--car-behind) and [Sector comparison](#sector-comparison-races) above for the full behavior):

- **Gap trend (gaining/losing)** (`calloutEnabledGapTrend`) — the closing-in projections and breakaway announcements against the class-standings neighbors.
- **Gap under threshold** (`calloutEnabledGapThreshold`) — the once-per-episode alert when a gap first drops under the configurable threshold.
- **Pace against the class leader** (`calloutEnabledSectorComparisonLeader`) — the *"Pace check."* comparison with your class leader: the pace alone now and then, and the sectors too when you are fighting for the lead.
- **Pace against the car ahead** (`calloutEnabledSectorComparisonAhead`) — how your lap pace compares with the car ahead, and within 3 seconds the sector where it is slower than you.
- **Pace against the car behind** (`calloutEnabledSectorComparisonBehind`) — how your lap pace compares with the car behind, and within 3 seconds the sector where it is quicker than you.

The three sliders below apply to the two gap callouts only; the sector calls keep their own spacing.

- **Gap alert threshold (s)** (`gapAlertThresholdSeconds`, 0.5–3, default 1.0) — the crossing point for the threshold alert. Read live.
- **Gap callout cooldown (s)** (`gapCalloutCooldownSeconds`, 1–360, default 30) — minimum quiet time between any two gap callouts. Read live.
- **Gap change to re-announce (s)** (`gapCalloutMinChangeSeconds`, 0–10, default 1.5) — a new call about the same car requires the gap to have moved at least this much in the announced direction, measured from its best/worst point since the previous call. 0 disables. Read live.

Under **Briefing**, two callouts are toggleable, both enabled by default (see [Briefing (races)](#briefing-races) above for the full behavior):

- **Car ahead** (`calloutEnabledBriefingAhead`) — the briefing on the car one place ahead in your class, including when a pass gives you a new one.
- **Car behind** (`calloutEnabledBriefingBehind`) — the same for the car one place behind.
- **Briefing every (laps)** (`raceEngineerBriefingLaps`, 1–20, default 3) — how many laps pass before you hear about the same car again. Read live.

Under **Pit Box**, one callout is toggleable, enabled by default:

- **Count-in to pit box** — the *"five… four… three… two… one… pit now"* distance countdown to your pit box as you drive down pit road. Disabling this silences the whole count-in.

Under **Pit Speeding**, two callouts are toggleable:

- **Pit road speeding** — the repeating tick that sounds while you're over the pit lane speed limit (see [Pit road speeding](#pit-road-speeding) above). It plays at your Radar volume. Enabled by default.
- **Pit exit beep** — the short beep as you cross the pit exit line (see [Pit exit beep](#pit-exit-beep) above). It plays at your Radar volume. Off by default.

Under **Pit Limiter**, six callouts are toggleable. The first five are enabled by default and only ever fire on a car that has a pit limiter (see [Pit limiter reminders](#pit-limiter-reminders) above):

- **Pit limiter reminder** (`calloutEnabledLimiterEntry`) — the limiter is off as you head into the pits.
- **Limiter off on pit road** — the limiter was still off a couple of seconds after you entered the pits, or after you got going from your pit box.
- **Limiter dropped** — the limiter came off again while you are still on pit road.
- **Limiter still on after pit exit** — the limiter was still engaged shortly after you left pit road.
- **Speeding (limiter car)** — the spoken line that follows the tick when you are over the limit.
- **Limiter on beep** — the short beep the moment your pit limiter switches on (see [Limiter on beep](#limiter-on-beep) above). It plays at your Radar volume. Off by default.

Under **No Pit Limiter**, two callouts are toggleable, both enabled by default. These are the mirror group, and only ever fire on a car with no pit limiter:

- **Speeding (no limiter)** — the spoken line that follows the tick, worded for a car that has to lift rather than press a button.
- **Pit entry speed reminder** — the pit lane speed limit, spoken as you enter.

Under **Speak in**, right above Fuel, four checkboxes choose the kinds of session the fuel countdown speaks in, all enabled by default (see [Laps of fuel left](#laps-of-fuel-left) above). They apply to every count below together:

- **Race** (`calloutEnabledFuelCountdownRace`) — races, warmups and heat races included. **Enough fuel to finish** needs this one too.
- **Practice** (`calloutEnabledFuelCountdownPractice`) — practice sessions.
- **Qualifying** (`calloutEnabledFuelCountdownQualifying`) — qualifying sessions, Lone Qualify included.
- **Test** (`calloutEnabledFuelCountdownTest`) — Offline Testing.

Under **Fuel**, each laps-of-fuel-left count has its own checkbox (see [Laps of fuel left](#laps-of-fuel-left) above for the full behavior). **5, 3, 2, 1, Pit this lap (box), and Enough fuel to finish are enabled by default**; 10–6 and 4 ship off so a fresh install hears a short, escalating sequence rather than a count every lap:

- **10 … 1 laps of fuel left** — the per-count mid-lap estimation callouts.
- **Pit this lap (box)** — the *"Box this lap for fuel."* call, *"Pit this lap for fuel."* on ovals, when the tank won't cover another full lap.
- **Enough fuel to finish** (`calloutEnabledFuelLapsLeftRaceCovered`) — the one-time *"We have enough fuel to finish the race. No need to box for fuel."* confirmation (*"No need to pit for fuel."* on ovals), spoken once the race is inside its last 10 laps and the tank covers what's left of it with a lap to spare. It is heard in a race only, and only while **Speak in → Race** is on.
- **Fuel margin (laps)** (`fuelCalloutMarginLaps`, 0–3 in 0.1 steps, default 0) — the safety margin subtracted from the estimate before it is spoken. Higher values make the engineer call you in earlier. Read live, so a change takes effect on the next lap's announcement.

Under **Corner Names and Sectors**, three callouts are toggleable, all enabled by default (see [Corner names (practice & test)](#corner-names-practice--test) and [Sector starts (practice & test)](#sector-starts-practice--test) above for the full behavior):

- **Corner names (practice/test)** (`calloutEnabledCornerNames`) — the per-corner name announcement in practice and test sessions. Disabling silences the whole family. The Pit Crew action's [**Corner Names** mode](#corner-names) flips this same setting from a deck key, on a tap by default.
- **Toggle on/off acknowledgment** (`calloutEnabledToggleCornerNames`) — the spoken confirmation when the Corner Names key switches the corner names, the sector starts or both. Disabling keeps the toggle silent (the status bar still updates).
- **Sector starts (practice/test)** (`calloutEnabledSectorStarts`) — the *"Sector two."*, *"Sector three."* calls at each sector start in practice and test sessions. The Pit Crew action's [**Corner Names** mode](#corner-names) flips this same setting from a deck key, on a long press by default.
- **Corner call lead (seconds)** (`cornerCalloutLeadSeconds`, 0–5 in 0.5 steps, default 1) — how far before the corner or sector line the call is spoken, scaled by your speed. Read live, so a change takes effect on the next corner or sector.

Under **Closing Cars**, four opt-ins are enabled by default (see [Closing cars (races)](#closing-cars-races) above for the full behavior):

- **Safety rating readout** (`calloutEnabledClosingCarReadout`) — the line for a driver with a safety rating of 1.95 or more.
- **Low safety rating warning** (`calloutEnabledClosingCarWarning`) — the line with a warning, for a driver below 1.95.
- **Add the driver's iRating** (`calloutEnabledClosingCarIrating`) — the iRating at the end of either line.
- **Slower or faster class ahead** (`calloutEnabledClosingCarClassAhead`) — whether a car of another class that you are catching is slower or faster, in either line or by itself. Off, such a car is *"Car ahead"* in its rating line, and a driver with no rating, such as an AI driver, is not announced.

Under **Spotter**, two callouts are toggleable, both enabled by default (see [Spotter (side-awareness calls)](#spotter-side-awareness-calls) above for the full behavior):

- **Announce cars around you** (`calloutEnabledSpotterCars`) — every transition call (car / two cars / one car / three wide / clear / combined). Disabling silences the spoken calls while leaving the focus gate and "still there" reminder logic intact.
- **Repeat reminder while alongside** (`calloutEnabledSpotterStillThere`) — the "Still there." reminder loop. Disabling stops the loop without affecting the transition calls.
- **Reminder interval (s)** (`spotterStillThereSeconds`, 1–10, default 3) — how often the "still there" reminder repeats while a car is alongside. Read live.

Under **Traffic**, two callouts are toggleable, both enabled by default, with four sliders below them (see [Faster class approaching](#faster-class-approaching) and [Traffic at the pit exit](#traffic-at-the-pit-exit) above for the full behavior). The sliders are read live, so a change applies to the next call:

- **Faster class approaching** (`calloutEnabledFasterClassApproaching`) — every call about a car of a faster class catching you.
- **Faster class notice (s)** (`fasterClassNoticeSeconds`, 10–30 in steps of 5, default 15) — how long before the car is right behind you the engineer first calls it, as an estimate. A closing car is also called at three seconds behind you, so the notice matters most for a much faster class.
- **Traffic at pit exit** (`calloutEnabledTrafficPitExit`) — the traffic or clear call about three seconds before the end of pit road, and the *"Watch for cars."* merge warning in the exit lane.
- **Pit exit window before you (s)** (`trafficPitExitBeforeSeconds`, 0–10, default 2) — a car reaching the point where the pit exit joins the track up to this long before you counts as traffic; 0 ignores cars that get there first.
- **Pit exit window after you (s)** (`trafficPitExitAfterSeconds`, 0–15, default 4) — a car reaching the point where the pit exit joins the track up to this long after you counts as traffic; 0 ignores cars that get there after you.
- **Pit exit merge warning (s)** (`trafficPitExitMergeWarnSeconds`, 0–5, default 1.5) — in the pit exit lane, the engineer says *"Watch for cars."* once when a car will reach the point where the pit exit joins the track within this long of you; 0 turns it off.

Under **Caution**, twelve callouts are toggleable, all enabled by default (see [Full-course caution](#full-course-caution) above for the full behavior). They only ever fire in a race, while you are live in the car, and only as part of a full-course caution — with one exception: **Pace car off** also plays at an opening rolling start.

- **Who to follow** (`calloutEnabledCautionFollow`) — the car you line up behind, named a couple of seconds after the caution comes out.
- **Pace car out** (`calloutEnabledCautionPaceCarOut`) — the pace car reaching the track.
- **Leader caught the pace car** (`calloutEnabledCautionLeaderCaught`) — the cars ahead are about to slow, once per caution, unless you are at the front.
- **Two to green** (`calloutEnabledCautionFieldCaught`) — the pace car has the field: *"Two to green."* and the car to follow. Ovals only, since no flag marks that moment on a road course.
- **Another caution lap** (`calloutEnabledCautionExtraLap`) — one per extra lap when the caution runs past the two it defaults to.
- **One lap to green** (`calloutEnabledCautionOneToGo`) — the last lap under caution, with the car ahead and (on a double-file oval restart) the lane you form up in.
- **Car ahead changed** (`calloutEnabledCautionLineupChanged`) — the car you line up behind has changed mid-caution.
- **Catch the car ahead** (`calloutEnabledCautionCatchUp`) — you have dropped back from the car you line up behind: the first call to close up.
- **Catch-up reminders** (`calloutEnabledCautionCatchUpReminder`) — the repeats, thirty seconds apart and at most twice, while the gap stays open and you are not closing it. Switch this off to keep the first call without the reminders.
- **Pace car off** (`calloutEnabledCautionPaceCarOff`) — the pace car peeling off to pit road, a few seconds before the green. The same switch covers the pace car's exit at an opening [rolling start](#start-lights).
- **Restart** (`calloutEnabledCautionRestart`) — the green that releases the field. This is the switch for the restart call; **Start lights** above no longer covers it.
- **Position on the last lap** (`calloutEnabledCautionPosition`) — your race position, about a third of the way around the last caution lap.

The caution announcement that opens the sequence is not in this group — it keeps its existing **Caution waving** switch under **Flags**.

## Notes

- "AI Spotter Controls" is a separate action that wraps iRacing's own built-in AI Spotter voice. It uses iRacing SDK commands and a different audio source. Pit Crew's Radar (non-vocal proximity tick) and the Race Engineer's spotter side-awareness calls (iRaceDeck's own voice family) are both iRaceDeck-owned and do not overlap with — or control — iRacing's built-in spotter voice.
