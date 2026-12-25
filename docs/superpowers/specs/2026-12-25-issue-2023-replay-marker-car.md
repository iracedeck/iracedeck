# Replay markers remember the viewed car

> **Issue:** [#2023](https://github.com/iracedeck/iracedeck/issues/2023) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Builds on Replay Markers (#1162), automatic incident markers (#1854), the car picks that carry Auto Group's camera group (#1989) and the Replay card on the General tab (#2021). All of them merge first.

## The problem

A marker stores a moment and not whose moment it was. A jump lands at the right time with the camera on whatever car was viewed last. Niklas, 2026-12-25: "remember the car being viewed (a setting in Settings) as well for the marker. This way we could jump to specific situations with specific cars with the markers."

## Decisions

### 1. Every marker stores its car; the setting decides only the jump

A new marker always stores its car. The setting decides whether a jump also switches the camera to it. Someone who turns the setting on later then gets the car for the markers they already have.

Rejected: storing the car only while the setting is on. It saves two numbers per marker and leaves markers that can never be repaired, since the car on camera at the press is known only then.

### 2. The setting

`replayMarkerCarSwitch` in `GlobalSettingsSchema`: a boolean, default `false`, read the way the other stored booleans are (`true` or `"true"`). A value it cannot read is the default and never fails the settings parse. The usage-data type rule reports it as any boolean, with no change there.

The Replay card gets a checkbox, **Switch to marker's car**, after Incident markers. Its text says that Previous / Next Marker and the marker dial also move the camera to the car the marker was added on, that the camera group stays, and that markers from older versions have no car.

It is off by default because a jump leaves the camera alone today, and someone following one car through the markers would lose it.

Rejected: a setting per key or dial. The request is for one setting, and two keys that jump to the same marker and show different cars would be hard to explain.

### 3. What is stored

Two optional fields on the marker, `carIdx` and `carNumberRaw`, the pair the lap and incident records use. They ride the marker's index signature, so an older version keeps them through its own writes and the file's version does not change. A marker where either is missing or not a finite number has no car; it is still a marker.

The car is read at the press, not at the marked frame, which **Seconds back** puts earlier:

| Where Add is pressed | The car |
| --- | --- |
| Driving: no replay on screen (the debounced replay state) and `IsOnTrack` | The player's car, `DriverCarIdx` in the session info |
| Anywhere else: a replay, the garage, spectating | The camera's car, `CamCarIdx` |

The driving row does not rely on what `CamCarIdx` reads from the cockpit. The number comes from the session's car list. With no car on camera (`NO_CAR_IDX`), a car the list does not have, the pace car or a spectator, the marker is stored without a car.

An automatic incident marker copies `carIdx` and `carNumberRaw` from the recorded incident, which is always the driver's own car.

### 4. Which car a jump goes to

With the setting on, the car is resolved when the jump lands:

1. The marker has no car: the camera stays.
2. The session's car list has another number at `carIdx`, or no car there: the camera stays, with a debug line saying why. iRacing can hand an index to another car, so the number is checked, as the lap record does. The number alone is not enough either, since it can move to another entry.
3. The landing's telemetry shows that car on camera already: nothing is sent.
4. Otherwise the camera goes to `carNumberRaw`.

A car that has left the session is still in the list, and iRacing accepts the switch (#1281), so there is no check that the car is on track.

### 5. The switch is part of the jump

The switch is the jump's own step after the landing: `afterLanding`, handed to both `beginReplayJump` and `runReplayJump`, as Jump to Fastest Lap does. That gives, with no new rule:

- **Order.** iRacing drops a camera change sent during a jump (#1430), so it goes out once the frame has read back, and before the playback step. The replay starts moving on the right car.
- **Fast turns and repeated presses.** A jump that takes over replaces the target and its step, so only the last marker's car is switched to. If that marker has no car, no earlier marker's switch is left over.
- **A speed or pause pressed during the jump** leaves the step in place; the gate runs it at the landing.
- **A car the user picks during the jump** waits for the jump's sequence and follows its switch, so the user's pick wins.
- **A jump that never lands** sends no switch.

A switch the SDK refuses is logged as a warning and the step still returns `true`. The user asked for the moment first, so a refused camera must not also leave the replay paused.

Rejected: asking the camera-switch waiter at the press. It would send the switch after playback has started, so the old car shows first, and a waiting switch would survive a further jump to a marker with no car.

### 6. A car pick from before the press is dropped

A car pick can be waiting behind an earlier jump when a marker is pressed. It would go out after the marker's own switch and win, although the marker is the newer press. So when a jump that will switch cars starts, a waiting user switch of the car is dropped, as a lap press already does (#1428). A waiting switch of only the camera's angle stays, and so does Auto Group's own, which yields by its own rules.

The replay engine gets one function for this, beside `requestCameraSwitch`. A jump that will not switch cars (setting off, or a marker with no car) drops nothing, so today's behaviour holds exactly.

### 7. The send goes through the shared car pick

The step calls `sendCarNumber` in `shared/car-picks.ts`: group and camera kept, or Auto Group's next group in the same message while Auto Group is on (#1989). A marker jump is then one cut, and Auto Group does not answer it a second time.

The scan that holds every camera send in `iracing-actions` to the waiter (`camera-switch-waiter.single-policy.test.ts`) gets one named exception, for this step, with its reason: it runs inside the jump that the waiter itself waits for. The scan must still fail on any other send outside the waiter.

### 8. One place for keys and dial

Storing the car goes in `buildMarker` and jumping in `jumpToMarkerFrame`, both in `replay-markers-ops.ts` and shared by the keys and the dial. `jumpToMarkerFrame` takes the marker rather than its frame.

### 9. One marker per moment stays

An Add within a second of an existing marker is refused as before, also when another car is on camera, and the existing marker keeps its car. To change it, delete the marker and add it again.

Rejected: a marker per car at one moment. Next and Previous skip a marker less than a second away, so the second one could not be reached.

## Out of scope

- The camera group, the angle and the playback speed on a marker.
- Showing the marker's car on a key or the dial.
- Stepping only through markers of one car.
- Filling in a car for markers stored before this.
- Other replay jumps: laps, sessions, incidents (#1641) and Jump to Race Start.

## Testing

Unit:

- **Store:** the two fields survive a write and a reload; a marker without them, or with an unreadable one, still loads and has no car.
- **Adding:** the player's car while driving, the camera's car in a replay, in the garage and while spectating, and in the moment after a seek when the replay reads as live; no car on camera, the pace car, a car missing from the list; an incident marker carries the incident's car.
- **Setting:** the default, `"true"` and an unreadable value.
- **Jumping, by key and by dial:** the setting off sends no camera command; each of decision 4's four outcomes; the switch goes out after the landing and before the playback step; a fast turn switches once, to the last marker's car; the last marker having no car leaves the camera alone; a refused switch still applies the playback setting; a jump that gives up switches nothing.
- **Picks around the jump:** a car picked during it wins; a car pick from before it is dropped; a waiting angle change is kept.
- **Auto Group on:** one message with car and group, and no second switch.
- **The camera-send scan:** passes with the exception, and fails on a planted send beside it.

By hand, on the sim, by Niklas:

1. Add markers from the car, and in the session's replay on two other cars. With the setting on, step through them with keys and with a dial, with the replay paused and playing.
2. Do the same in the saved replay of that session.
3. Jump to a marker on a car that has left the session.
4. Pick a car while a long jump is landing: the picked car stays.
5. Step with Auto Group on: one cut per marker.
6. Turn the setting off: the camera stays on its car.
