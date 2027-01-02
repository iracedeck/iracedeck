# Replay markers remember the viewed car and camera

> **Issue:** [#2023](https://github.com/iracedeck/iracedeck/issues/2023) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Builds on Replay Markers (#1162), automatic incident markers (#1854), the car picks that carry Auto Group's camera group (#1989) and the Replay card on the General tab (#2021). All of them merge first.

## Amended 2027-01-02, after #714

Where this section and the text below differ, this one holds. What a user sees is unchanged; Replay Markers has moved to the neutral contract, so the parts below sit elsewhere.

1. **Storing and jumping are the engine's.** Decision 8's one place is `replay-markers.ts` and `replay-marker-presses.ts` in `packages/replay-engine`. The keys and the dial ask for `replay.addMarker`, `replay.nextMarker` and `replay.previousMarker`, which don't change, so the action needs no change of its own.
2. **The engine is handed what it can't reach.** It may not import `deck-iracing`, so its environment gets the session's camera groups and the send of a car with or without a group, both from `deck-iracing`, and the setting, as it gets Replay jump playback. `plugin-runtime` wires them.
3. **A group is matched with `matchCameraGroup`** from `sim-contract`, which replaced `matchSessionGroup`, and by the engine, not by the action.
4. **Whether the jump will switch is asked twice** with the same rule, `resolveMarkerView`: at the press, to drop a waiting switch (decision 6), and at the landing, to send. The press counts as a camera move of the user's, as a lap press does, so an older Track Order turn still stepping ends.
5. **A switch goes out although the landing shows the marker's car** while the plugin's last camera choice was Focus on Leader, Incident or Most Exciting. iRacing's director would move on from that car otherwise. Decision 4 doesn't mention it.
6. **The garage counts as live,** as decision 3's table has it, although iRacing reports a replay there: it sits at the live end of the recording, and a marker added there stores no camera.
7. **The scan's exception** names the function in `deck-iracing` that the engine is handed, not a step in `iracing-actions`.

**Sim boundary, replacing the section below.** Neutral: what a marker stores, the setting and the rule for what a jump shows (`replay-store`, `settings`, `app-constants`). iRacing only: reading the car and the camera, the engine's jump, and the send.

## Amended 2026-12-31, before the work starts

Where this section and the text below differ, this one holds.

1. **What has shipped since.** #1854, #1989 and #2021 are on master. #2141 moved the shared car picks to `packages/deck-iracing/src/car-picks`, and #1467 moved the camera-switch waiter and its scan to `packages/replay-engine`. Decision 7 means those files.
2. **The send with a group** is a new function beside `sendCarNumber` in `car-picks.ts`, which takes the car's number and the group. It tells Auto Group about the pick through `car-pick-group.ts`, so Auto Group does not answer it with a switch of its own.
3. **The scan's exception** names the marker jump's step in `iracing-actions`. The scan reads `iracing-actions` and `deck-iracing`, and must still fail on any other send in either.
4. **`jumpToMarkerFrame`** has an `origin` parameter by now, which stays. It takes the marker instead of the frame, plus what the step needs to read the session.
5. **What a jump switches to is a pure function,** `resolveMarkerView`, in `replay-store` beside the marker. It gets the marker, the setting, the number of the car now at that index, what the lookup of the marker's group gave (found with its number, absent or ambiguous) and what is on camera, and answers with the car and the group to switch to, or with nothing and the reason. Decision 4 is its rule. The action does the lookup with `matchSessionGroup`, since how iRacing spells its groups is iRacing's. If `replay-store` takes the setting's type from `app-constants`, that new dependency goes in the Architecture page's import table.

## Sim boundary

Neutral: what a marker stores, the setting, and the rule for what a jump shows (`replay-store`, `settings`, `app-constants`). A marker names its car by the same two fields as the lap and incident records in the same file, and its camera by the name the sim shows.

iRacing only: reading the car and the camera at the press, and sending the switch. Camera groups are iRacing's, and Replay Markers has not moved to the neutral contract (#714), so the switch goes through `deck-iracing`'s car picks and not through an intent. When the action moves, "show this car in this group" becomes one.

## The problem

A marker stores a moment and not whose moment it was. A jump lands at the right time with the camera on whatever car was viewed last. Niklas, 2026-12-25: "remember the car being viewed (a setting in Settings) as well for the marker. This way we could jump to specific situations with specific cars with the markers." And, on reading the first version of this spec: "It could even remember the camera, btw."

## Decisions

### 1. Every marker stores its view; the setting decides only the jump

A new marker always stores the car and, when it is added in a replay, the camera group. The setting decides whether a jump uses them. Someone who changes the setting later then gets the view for the markers they already have.

Rejected: storing the view only while the setting is on. It saves three small fields per marker and leaves markers that can never be repaired, since what was on camera at the press is known only then.

### 2. The setting

`replayMarkerView` in `GlobalSettingsSchema`: `keep` | `car` | `car-camera`, default `keep`, with `.catch` to the default so an unknown value never fails the settings parse. The values and the default live in `@iracedeck/app-constants`, beside `REPLAY_JUMP_PLAYBACK_MODES`. As a closed enum it is reportable usage data by the type rule, with no change there.

The Replay card gets a dropdown, **Marker jump camera**, after Incident markers:

| Option | A jump to a marker |
| --- | --- |
| **Keep current** (default) | Leaves the camera alone, as today |
| **Marker's car** | Shows the marker's car, in the camera on screen |
| **Marker's car and camera** | Shows the marker's car in the camera group the marker was added in |

Its text says that a camera is remembered only for markers added in a replay, and that markers from older versions remember neither.

The default keeps today's behaviour: someone following one car through the markers would lose it otherwise. The middle option stays beside the last because many people review in one favourite angle.

Rejected: a setting per key or dial. The request is for one setting, and two keys that jump to the same marker and show different things would be hard to explain. Rejected too: two checkboxes, since a camera without its car is a combination nobody asked for.

### 3. What is stored

**The car:** two optional fields, `carIdx` and `carNumberRaw`, the pair the lap and incident records use. **The camera:** one optional field, `cameraGroup`, the group's name from the session's camera list. All three ride the marker's index signature, so an older version keeps them through its own writes and the file's version does not change. A marker where either number is missing or not finite has no car; it is still a marker. A missing, empty or non-text `cameraGroup` means no camera.

The car is read at the press, not at the marked frame, which **Seconds back** puts earlier:

| Where Add is pressed | The car |
| --- | --- |
| Driving: no replay on screen (the debounced replay state) and `IsOnTrack` | The player's car, `DriverCarIdx` in the session info |
| Anywhere else: a replay, the garage, spectating | The camera's car, `CamCarIdx` |

The driving row does not rely on what `CamCarIdx` reads from the cockpit. The number comes from the session's car list. With no car on camera (`NO_CAR_IDX`), a car the list does not have, the pace car or a spectator, the marker is stored without a car.

The camera group is stored only when a replay is on screen (the same debounced replay state). A marker added while driving, or anywhere else live, stores its car and no camera, so a jump to it keeps the group on screen, also under **Marker's car and camera**. While you drive, the camera is the cockpit and not something you chose (Niklas, 2026-12-25: "Camera is only stored for replay-time additions").

The group is stored by name because iRacing numbers its groups differently from one content to another, which is why Camera Controls also works by name. The camera inside a group (the "sub-camera") is not stored: iRacing's camera command ignores that argument (#852), so nothing could restore it.

An automatic incident marker copies `carIdx` and `carNumberRaw` from the recorded incident, which is always the driver's own car, and stores no camera.

### 4. What a jump switches to

With **Marker's car** or **Marker's car and camera**, the view is resolved when the jump lands:

1. The marker has no car: the camera stays as it is.
2. The session's car list has another number at `carIdx`, or no car there: the camera stays, with a debug line saying why. iRacing can hand an index to another car, so the number is checked, as the lap record does. The number alone is not enough either, since it can move to another entry.
3. Otherwise the target is that car. With **Marker's car and camera**, the target group is `cameraGroup` looked up in the session by Camera Controls' shared name lookup. No stored group, or one the session does not have or cannot tell apart, leaves the group as it is; the car still switches.
4. When the landing's telemetry already shows the target car, and the target group if there is one, nothing is sent. Otherwise one switch goes out with the car and the group together.

A car that has left the session is still in the list, and iRacing accepts the switch (#1281), so there is no check that the car is on track.

### 5. The switch is part of the jump

The switch is the jump's own step after the landing: `afterLanding`, handed to both `beginReplayJump` and `runReplayJump`, as Jump to Fastest Lap does. That gives, with no new rule:

- **Order.** iRacing drops a camera change sent during a jump (#1430), so it goes out once the frame has read back, and before the playback step. The replay starts moving on the right car.
- **Fast turns and repeated presses.** A jump that takes over replaces the target and its step, so only the last marker's view is switched to. If that marker has no car, no earlier marker's switch is left over.
- **A speed or pause pressed during the jump** leaves the step in place; the gate runs it at the landing.
- **A car or camera the user picks during the jump** waits for the jump's sequence and follows its switch, so the user's pick wins.
- **A jump that never lands** sends no switch.

A switch the SDK refuses is logged as a warning and the step still returns `true`. The user asked for the moment first, so a refused camera must not also leave the replay paused.

Rejected: asking the camera-switch waiter at the press. It would send the switch after playback has started, so the old car shows first, and a waiting switch would survive a further jump to a marker with no car.

### 6. A camera pick from before the press is dropped

A camera pick can be waiting behind an earlier jump when a marker is pressed. It would go out after the marker's own switch and win, although the marker is the newer press. So when a jump that will switch the camera starts, a waiting switch is dropped if the marker replaces what it would change, as a lap press already does (#1428):

| Waiting switch | The marker brings its car | The marker brings its car and camera |
| --- | --- | --- |
| A user's switch of the car | dropped | dropped |
| A user's switch of the angle only | kept | dropped |
| Auto Group's | kept, and yields by its own rules | dropped |

The replay engine gets one function for this, beside `requestCameraSwitch`. A jump that will not switch the camera (**Keep current**, or a marker with no car) drops nothing, so today's behaviour holds exactly.

### 7. The send goes through the shared car pick, and the marker's camera beats Auto Group

The step sends through `shared/car-picks.ts`, so a jump is always one cut:

- **Marker's car**, or a marker with no usable group: `sendCarNumber`, which keeps the group on screen, or takes Auto Group's next group along while Auto Group is on (#1989).
- **Marker's car and camera** with a group: a send with that group. The marker's camera wins over Auto Group, since asking for the marker's camera is the more specific choice. `shared/car-pick-group.ts` lets such a pick name its own group, so Auto Group counts the car change as the pick's own and does not answer it with a second switch. In order does not move on.

The scan that holds every camera send in `iracing-actions` to the waiter (`camera-switch-waiter.single-policy.test.ts`) gets one named exception, for this step, with its reason: it runs inside the jump that the waiter itself waits for. The scan must still fail on any other send outside the waiter.

### 8. One place for keys and dial

Storing the view goes in `buildMarker` and jumping in `jumpToMarkerFrame`, both in `replay-markers-ops.ts` and shared by the keys and the dial. `jumpToMarkerFrame` takes the marker rather than its frame.

### 9. One marker per moment stays

An Add within a second of an existing marker is refused as before, also when another car is on camera, and the existing marker keeps its car and camera. To change it, delete the marker and add it again.

Rejected: a marker per car at one moment. Next and Previous skip a marker less than a second away, so the second one could not be reached.

## Out of scope

- The camera inside a group, which iRacing gives no command for, and the playback speed.
- Showing the marker's car or camera on a key or the dial.
- Stepping only through markers of one car.
- Filling in a car or camera for markers stored before this.
- Other replay jumps: laps, sessions, incidents (#1641) and Jump to Race Start.

## Testing

Unit:

- **Store:** the three fields survive a write and a reload; a marker without them, or with an unreadable one, still loads and has no car or camera.
- **Adding:** the player's car while driving, the camera's car in a replay, in the garage and while spectating, and in the moment after a seek when the replay reads as live; no car on camera, the pace car, a car missing from the list; the group's name in a replay, and none while driving, in the garage or while spectating live; an incident marker carries the incident's car and no camera.
- **Setting:** the default and an unknown value; the dropdown's values match the constants.
- **Jumping, by key and by dial:** **Keep current** sends no camera command; each outcome of decision 4 under both other options, with the same car in another group and a group the session lacks; the switch goes out after the landing and before the playback step; a fast turn switches once, to the last marker's view; the last marker having no car leaves the camera alone; a refused switch still applies the playback setting; a jump that gives up switches nothing.
- **Picks around the jump:** a car or camera picked during it wins; every cell of decision 6's table.
- **Auto Group on:** one message with car and group, and no second switch, with Auto Group's group under **Marker's car** and the marker's own under **Marker's car and camera**.
- **The camera-send scan:** passes with the exception, and fails on a planted send beside it.

By hand, on the sim, by Niklas:

1. Add markers from the car, and in the session's replay on two other cars in different cameras. With **Marker's car and camera**, step through them with keys and with a dial, with the replay paused and playing. The markers added from the car show your car in the camera on screen, never the cockpit because of the marker.
2. Do the same in the saved replay of that session.
3. Switch to **Marker's car**: the car changes and the camera stays.
4. Jump to a marker on a car that has left the session.
5. Pick a car, and then a camera, while a long jump is landing: your pick stays.
6. Step with Auto Group on, under both options: one cut per marker.
7. Switch to **Keep current**: car and camera stay.
