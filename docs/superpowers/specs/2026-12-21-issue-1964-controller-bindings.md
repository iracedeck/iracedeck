> **Issue:** [#1964](https://github.com/iracedeck/iracedeck/issues/1964) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Wheel and button box buttons run iRaceDeck commands (epic)

## Goal

A driver presses a button on any game controller Windows sees, and iRaceDeck runs a command. It works whatever page or profile the deck shows, while iRacing has focus.

**What users get.** iRaceDeck's own functions (replay markers, Race Engineer controls, chat macros) without taking a hand off the wheel, and without seeing the deck in VR. SimHub users keep their mapping: SimHub feeds a vJoy device, and iRaceDeck reads that device like any other controller.

**What we get.** One command registry that voice (#1269) shares, and the inbound path #1164 wanted without a SimHub plugin, a local server, a discovery file or a request guard.

This spec keeps two earlier decisions: a trigger names a **command**, never a deck key or a virtual key (`2026-09-13-issue-1164-simhub-commands.md`), and there is **one registry** for every trigger (`2026-09-27-issue-1269-voice-commands.md`, *Command model*). It departs from them in three places:

- **The registry's home** is its own package, not `deck-core` (decision 2).
- **A wheel button needs no machine-wide claim** (decision 3). iRacing's radio push-to-talk and any later network transport still do, since every running plugin sees those.
- **A command may offer a toggle.** #1269 rules toggles out because an unseen misheard phrase could turn off what the driver wanted on. A button press is deliberate, and one button for on and off is what a wheel has room for. Voice phrases still name only the desired state.

## Work Items

| Work Item | Kind | Concern | Changelog fragment |
| --- | --- | --- | --- |
| **WI 1: controller listener** | groundwork | the native addon that lists controllers and reports button edges | none |
| **WI 2: command registry and first commands** | groundwork | the registry, press and hold commands, the first command ids | none |
| **WI 3: bindings and their runner** | groundwork | the stored contract, device matching, the hold lifecycle | none |
| **WI 4: the bindings list in Settings** | complete slice | press-to-bind, live state, the list; makes the feature visible | its own, `Features` |
| **WI 5: forwarding** | complete slice | a key combination or a SimHub role as a command, and the loop breaker | its own |
| **WI 6: usage data** | complete slice | a new install-report version, the endpoint and the Privacy page | its own |
| **WI 7: more commands** | complete slice | chosen from what users ask for | its own |

**No flag.** WI 1 to WI 3 change nothing a user can see, and WI 4 is useful alone.

**Order.** WI 1 and WI 2 run in parallel, against the types this spec fixes; WI 3 needs both; WI 4 needs WI 3; WI 5, 6 and 7 follow WI 4 in any order. WI 1 starts with the go/no-go test (*Testing*), and a no-go stops the epic before WI 3.

The epic was filed with a Work Item "one plugin responds when several are running". Decision 3 removes the need for it.

## Decision 1: Raw Input, read in the background

The listener registers for Raw Input with `RIDEV_INPUTSINK` and `RIDEV_DEVNOTIFY` on a message-only window owned by its own native thread, for the generic-desktop usages Joystick, Gamepad and Multi-axis Controller.

- **Background and shared.** Microsoft documents that `RIDEV_INPUTSINK` delivers input while another application is in the foreground, and Raw Input opens no device, so a sim holding the wheel exclusively for force feedback has nothing to deny.
- **Only edges reach JavaScript.** A wheel base can report a thousand times a second, mostly axis movement. The native thread parses each report's button usages, compares them with the device's last state and calls back only when a button changes. Axes are never read.
- **Off until used.** The window and its thread exist only while the plugin has at least one enabled binding or the bind screen is open.
- **Never the keyboard or mouse.** The usages above are the whole registration. Listening to all key presses is what a keylogger does, and is what antivirus software would see.

DirectInput in background, non-exclusive mode is the fallback if the go/no-go test finds a device Raw Input misses. It sits behind the same interface, so nothing above it changes.

## Decision 2: a sim-neutral addon and two sim-neutral packages

- **`@iracedeck/controller-native`** is a new native leaf package, a sibling of `audio-native`, with a mock off Windows. It is not part of `iracing-native`: a controller belongs to no sim, and a second sim's plugin needs it unchanged. It reports its load status as the other addons do (#1373, #1694), so a Smart App Control block shows a banner, and its binary is signed by #1886.
- **`@iracedeck/commands`** holds the registry. #1164 and #1269 placed it in `deck-core`, but a command runs with no deck context, and its callers (a controller, voice) are not decks. Nothing in `deck-core` needs it, so `deck-core` never imports it. It depends on `zod` only. The model is unchanged; only its home is.
- **`@iracedeck/controller-bindings`** matches edges to bindings, runs commands, owns the hold lifecycle and the loop breaker. It imports the listener's types and the registry, and takes the listener, the settings reader, the cue player and the window focus as injected dependencies.

`plugin-runtime` composes the three in a startup phase and registers every command, from handlers the owning packages export. All three packages join `SIM_NEUTRAL_PACKAGES`.

```typescript
interface ControllerDevice {
  key: string; // this connection's handle, never stored
  path: string; // the device interface path
  vendorId: number;
  productId: number;
  name: string;
  buttonCount: number;
}

interface ControllerListener {
  devices(): readonly ControllerDevice[];
  onDevicesChanged(cb: (devices: readonly ControllerDevice[]) => void): () => void;
  onButton(cb: (edge: { deviceKey: string; button: number; pressed: boolean }) => void): () => void;
  /** The listener ended without `stop()`: every hold ends and the list says so. */
  onStopped(cb: (reason: string) => void): () => void;
  start(): void;
  stop(): void;
}
```

`button` is the HID button number, 1-based, as games and Windows show it.

## Decision 3: bindings belong to one plugin, so one plugin responds

Bindings are stored in the plugin-owned global settings, one file per deck ecosystem. A button bound in the Stream Deck plugin is unknown to the Mirabox plugin, so exactly one plugin responds, and no machine-wide claim is needed. This is the ownership #1269 relies on for deck keys, extended to controller buttons: the plugin whose binding was pressed opens the microphone.

A user who binds the same button in two plugins has asked for both, and both run. The Settings docs say so.

**Rejected: one shared bindings file with a single-listener claim.** The plugin holding the claim would run a command with its own key bindings and SimHub address, which can differ from those of the plugin the user configured, and which plugin holds it would depend on start order.

## Decision 4: how a device is recognised

A binding stores the device's `path`, `vendorId`, `productId` and `name`.

1. A connected device with the same `path` matches.
2. Otherwise, if exactly one connected device has the same vendor, product and name, and no binding matches that device by path, it matches. This covers a wheel moved to another USB port.
3. Otherwise the binding is **not connected** and does nothing.

Two identical devices whose paths both changed are never guessed between: a wrong guess would run the wrong command. The list shows the binding as not connected, and binding it again fixes it. A match by rule 2 does not rewrite the stored path.

Several vJoy devices share one vendor and product id, so only the path tells them apart. The go/no-go test records the paths of two vJoy devices across a reboot, which confirms rule 1 for them.

## Decision 5: press-to-bind lists what it heard

The bind screen shows "Press the button on your controller". The first press opens a 500 ms window, and every button pressed on any device in it becomes a candidate. One candidate is bound directly. With more than one, as when a wheel press also arrives through vJoy, the screen lists them by device name and button and the user picks. Nothing is preselected or hidden: which one is right depends on whether the user wants SimHub's mapping in between.

While the bind screen listens, no binding runs. The mode ends on a pick, on Cancel, when the window closes, or after 30 seconds.

A button that is already bound can be bound again, and the list shows the clash. Both commands then run.

## Decision 6: press and hold commands

```typescript
type CommandDefinition<P> = PressCommand<P> | HoldCommand<P>;

interface CommandBase<P> {
  id: string; // published contract, e.g. "replay-markers.add"
  params: z.ZodType<P>;
  ownSound?: boolean; // the command makes its own sound, so the runner plays none
}

interface PressCommand<P> extends CommandBase<P> {
  kind: "press";
  run(params: P): CommandOutcome | Promise<CommandOutcome>;
}

interface HoldCommand<P> extends CommandBase<P> {
  kind: "hold";
  begin(params: P): { outcome: Promise<CommandOutcome>; end(): void };
}
```

`CommandOutcome` has #1269's five statuses, with `reason` a slug each command declares: the registry is sim-neutral, so pit-service reasons stay with the pit commands. Reasons this epic needs include `simhub-unreachable`, `send-failed` and `already-marked`.

A press command runs on the press; its release does nothing. A hold command begins on the press, and `end` may be called before its outcome settles, because a SimHub role start is an HTTP request and a quick tap releases first. `end` is called exactly once, on the first of:

- the button's release
- the device disconnecting
- the listener stopping or failing
- the binding being changed, disabled or deleted
- the plugin shutting down

`end` never throws to its caller. A process that is killed cannot run it, the limit a held deck key has today.

**First commands** (WI 2). Each shares the service its action uses, and neither calls the other (#1164):

| Command | Shared service |
| --- | --- |
| `replay-markers.add { secondsBack }` | the Replay Markers operations, which need no action already |
| `chat.macro { number }` | the SDK macro call |
| `race-engineer.enabled { set: "on" \| "off" \| "toggle" }` | a new `setRaceEngineerFeature(on)`, which today's `toggleRaceEngineerFeature` then calls |
| `race-engineer.volume { step }` | the volume step, which plays its own tick (`ownSound`) |

`race-engineer.talk` comes with #1269. No shipped command is a hold until WI 5, so WI 3 proves the lifecycle with a fake asynchronous one.

A command id and its parameters are a published contract: they are stored in users' settings. An id is never renamed or reused.

## Decision 7: how a press is confirmed

- **`done` plays the tap sound,** when the user has press sounds on (#269) and unless the command declares `ownSound`. `deck-core` exports one function that applies the press-sound mode and connection gate its action wrapper applies today, and `plugin-runtime` injects it as the cue.
- **Any other outcome plays nothing,** and the bindings list shows the last result in words, such as "iRacing isn't running". This is stricter than a deck key, which bleeps whatever the result: a deck key can show a failure on itself, a wheel cannot.
- **Spoken outcomes** come with #1269's `command.answered`, which any caller of the registry may ask for. This epic adds no voice line.

A driver therefore hears the difference between "it ran" and "it did not", and with press sounds off can still find out why in Settings.

## Decision 8: forwarding, and the loop it can make

WI 5 adds `keyboard.send { binding }`, a press command, and `simhub.role { role }`, a hold command: the role starts on press and stops on release, as a deck key holds it. Both are registered from `plugin-runtime`.

The binding dispatcher takes only the names of global settings today, so WI 5 starts by giving it `tapBinding(value)` and `holdBinding(ownerId, value)`. The methods that take a setting name resolve it and call these, so the per-role queue, the pending release (#1693) and the scan-code check stay in one place. Nothing calls the SimHub service directly.

The runner focuses iRacing before any command, as the action wrapper does for a deck key, so the **Always** window-focus mode means the same on both.

A forwarded role can make SimHub press a vJoy button that iRaceDeck also listens to, and a forwarded key can do the same through any mapper. **A binding that forwards is paused when it fires continuously for 5 seconds with no gap of 500 ms or more,** shown in the list with a Resume button and logged once as a warning.

- Every such loop passes through a forwarding binding, so only those are watched.
- The rule reads time, not causes, so it holds whatever software closes the loop and however many bindings it passes through.
- A rotary encoder on a wheel sends fast bursts, which end. A count limit would pause those.

**Rejected: ignoring input for a moment after forwarding.** It would drop real presses, and the right length depends on the mapper's delay.

## Settings

**The stored contract.** Bindings are one global setting, `controllerBindings`: an array of `{ id, enabled, device, button, command: { id, params } }`. Its schema lives in `@iracedeck/settings` and imports nothing from the native package.

- **The field never fails to parse.** The settings loader drops a whole top-level key that does, and every start saves the file again, so one bad entry would delete every binding for good.
- **Entries are loose objects.** Fields a newer version wrote survive. An entry this build cannot read, or whose command it does not know, is kept as stored, shown as unavailable and never run, so a downgrade loses nothing. Only a value that is not an object is dropped.
- **Parameters are stored as written** and validated by the command when it runs, so the schema does not depend on which commands exist.

**The plugin is the only writer.** The settings page saves its whole snapshot, so a stale page could replace the array. The page therefore sends validated commands (start or cancel listening, pick a candidate, change, enable, delete, resume), the plugin makes the change, and the server ignores `controllerBindings` in a page's settings write. A pick names a candidate's id, never a device path.

**Live state is not a setting.** Connected devices, bind candidates, last results, paused bindings and whether the listener runs are facts about this run. They reach the page as one run-scoped key, enrolled in `RUN_SCOPED_SETTING_KEYS`, with updates coalesced so an encoder burst does not send one per press.

**The Telemetry Snapshot** copies settings into a file users share, so it leaves out device paths and names, key combinations and role names, and keeps the number of bindings and their command ids.

## Usage data

WI 6 reports the number of bindings as a bucket and the command ids in use. Device names, paths and ids, key combinations and role names are never reported.

- The install report is a strict schema and its settings rule reports no arrays, so this is a new report version. Command ids are slugs checked against the registry, so a new command needs no further version.
- It is a new kind of fact, so `USAGE_DATA_SCOPE` rises and consent is asked again (`usage-data.md`).
- The endpoint is deployed before a plugin that sends the new version, and the Privacy page changes in the same PR.

The addon's load status needs no new version: the addon's name is already a slug.

## Out of scope

- Keyboards and mice as triggers.
- Axes: pedals, paddles read as axes, and hats read as angles.
- Long press, double press and button combinations.
- Hiding a button from the sim. It needs a filter driver, and a button bound only in iRaceDeck does nothing in the sim.
- Pressing a deck key, or running an action without one.
- A SimHub plugin, and any network way into the registry.
- iRacing's radio push-to-talk as a trigger (#1269).

## Testing

**Go/no-go, first task of WI 1.** A throwaway listener outside the shipped packages, run on Niklas's rig with iRacing focused, in the car, with force feedback on:

- every press and release arrives, from the wheel, a button box and a vJoy button fed by SimHub, over at least 100 presses each
- the same with iRacing run as administrator while the deck software is not, the case Windows' privilege isolation could block
- the device paths of the wheel and of two vJoy devices, before and after a reboot and after moving the wheel to another USB port
- the listener's CPU use while driving

It is a go when no press is lost in the first case. A loss only in the administrator case is documented, not a no-go.

**Unit.** The matching rules, including two identical devices; the bind window with one and several candidates; a hold's `end` called exactly once for each ending, and before its outcome settles; the loop breaker on a fake clock, with an encoder burst that must not trip it and a two-binding loop that must; an unknown command and a malformed entry surviving a load and a save. The listener is faked through its interface, and no test loads the addon.

**Agents.** WI 1 to WI 3 are groundwork: `qa` runs the built addon against a vJoy device, and WI 3's runner over it, and checks the edges and outcomes.

**By hand (Niklas).** WI 4: bind a wheel button and a vJoy button from the Settings window, run each first command while driving, unplug the wheel and plug it back in. WI 5: a key combination, a SimHub role held and released, and a loop built on purpose that pauses itself.
