> **Issue:** [#1989](https://github.com/iracedeck/iracedeck/issues/1989) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Auto Group: choose how soon the camera group changes

## The problem

Auto Group on Car Change (#1656) sends its group switch once the camera has stayed on the new car for a fixed 250 ms, so that a burst of car changes ends in one switch (its decision 3). For someone picking one car at a time, that shows as the old angle on the new car followed by a second cut. A broadcaster called it a noticeable delay and asked whether it is adjustable (Discord development channel, 2026-12-01).

## Decisions

### 1. A setting beside Pick, with three named speeds

**Switch Speed** on the Auto Group key (`autoGroupSpeed`) and on the dial's Auto Group section (`dial.autoGroupSpeed`):

| Option | Value | Settle time |
| --- | --- | --- |
| Normal (default) | `normal` | 250 ms, as today |
| Fast | `fast` | 100 ms |
| Instant | `instant` | none: sent on the reading that shows the new car |

A `z.enum` ending in `.catch("normal")`, like the fields around it, so an existing key and an unknown stored value behave as today. The labels carry no milliseconds; the help text says that a shorter wait can change the group more than once when several cars go by quickly. The setting belongs to the key or dial, as its list and Pick do.

Rejected:
- **A number field.** It invites values that cannot be kept: iRacing's telemetry arrives 60 times a second, and a paused replay is read five times a second.
- **Switching at once and again at the end of a burst,** with no setting. It turns every spin into two group changes for everyone, and an In order list then skips a group each time.
- **Making the default shorter.** A dial spin at a normal pace has gaps longer than 100 ms between cars, so today's users would start seeing a group change per car.
- **A shared delay on the Settings window's Delays tab.** Two keys can hold two styles, and the pace is part of the style.

### 2. The running automation takes its owner's speed

The run carries the speed with its list and Pick. An edit to the running owner's setting applies at once, as #1656 decided for the other two: a timer already running keeps the time it was started with, and the next car change uses the new one. An edit elsewhere waits for that key's press.

### 3. Instant still goes through the timer's path

Instant calls the same `settle` step directly, in the same turn, and does not send from the telemetry callback by another route. Every guard therefore holds unchanged: the switch yields to a user's own camera switch, is dropped when a user's switch went out since the car change, names the director's focus instead of the car while one is in charge, treats its own focus switch's echo as no trigger, and is dropped when the camera is already on another car as it goes out.

### 4. The replay-exit hold keeps its own time

A switch held because a replay may just have been left re-arms the timer today, with the settle time as its retry interval. With Instant that would loop without a pause. The hold gets its own constant, `AUTO_GROUP_HOLD_RETRY_MS = 250`, independent of the speed.

### 5. What Instant cannot promise

A car change in a paused replay is noticed by the fresh read every 200 ms, so there Instant can take up to that long. The interval stays: reading faster costs native reads all the time for a case where the picture stands still.

## Out of scope

- Holding the old group until the camera the car is on would have changed by itself, which was also suggested. The suggestion itself concludes that changing at once is the better default.
- Timing for camera and car keys that Auto Group does not send.
- The paused-replay read interval.

## Testing

Unit, with the fake feed and clock of `auto-group.test.ts`, at each speed:
- one car change sends one switch, after the speed's time, for the car on camera then;
- a burst sends one switch at Normal; at Instant, one per car seen, and never two for one car;
- a user's switch just before or just after the car change wins;
- a director focus is named, and its echo triggers nothing;
- the replay-exit hold retries at its own interval at every speed, and stops when the run stops;
- an edited owner changes the next wait and not the running one; an unknown stored value reads as Normal, on key and dial.

By hand, on the sim with a custom camera file: single picks with a key and a dial spin through the field at each speed, live and in a playing and a paused replay, and one round with Focus on Most Exciting at Instant, where the director must go on choosing the cars. If iRacing drops a group switch sent this soon after a car change, Fast stays and Instant is changed to the shortest wait that holds; the capture is a telemetry-watch of `CamCarIdx` and `CamGroupNumber` over 20 single picks.
