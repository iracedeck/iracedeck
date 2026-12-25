> **Issue:** [#1989](https://github.com/iracedeck/iracedeck/issues/1989) · **Supersedes:** the 250 ms wait in decisions 3 and 4 of `2026-11-08-issue-1656-auto-camera-group-on-car-change.md` · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Auto Group: change the camera group without a wait

## The problem

Auto Group on Car Change (#1656) sends its group switch once the camera has stayed on the new car for a fixed 250 ms, so that a burst of car changes ends in one switch. For someone picking one car at a time, that shows as the old angle on the new car followed by a second cut. A broadcaster called it a noticeable delay and asked whether it is adjustable (Discord development channel, 2026-12-01).

The first version of this spec answered with a Switch Speed setting: Normal, Fast and Instant. Niklas tried it on the sim on 2026-12-25 and kept only Instant: "I don't want the slower options, as instant works beautifully."

## Decisions

### 1. No wait, and no setting

The group switch is asked for on the reading that shows the new car. This holds for every key and dial, those set up before this change included.

**The cost, accepted knowingly:** a dial spun through the field, or a key held to repeat, changes the group on every car the camera shows on the way, where it used to change once at the end. In order moves on by one group each time.

Rejected: a choice of speeds, and a wait only for bursts. The first is a setting for behaviour nobody who tried both wanted; the second brings the late cut back whenever two picks come close together.

### 2. A car pick carries the group

iRacing's camera broadcast names the car and the group in one message. So when one of our keys or dials picks a car while Auto Group is on, the pick is sent with the next group: one switch, one cut.

- **Which picks:** every pick that names a car. That is Jump to My Car, Next / Previous Car (Number Order), Switch by Car Number, Switch by Position, the dial's Cars by Number and Cars by Position, the Car Selector, and the old Camera Controls keys and dials for the same modes.
- **Which do not:** Next Car, Previous Car and the Track Order dial, since they press iRacing's own keys; Focus on Leader, Incident and Most Exciting, since iRacing chooses the car and it may be the one already on camera; and changes made in iRacing or by its director. For those the group follows as in decision 1.
- **A pick of the car already on camera** carries no group, as it is no car change. Switch by Position looks the car up in iRacing's official order; a position with no known car is sent as before, and the group follows. So is one in a live session's replay away from its live edge, since the order telemetry gives there is the live race's.
- **A car the session does not have** takes no group, and In order keeps its place.
- **The same pick again** before its car shows sends the same group again.
- **With no other group to go to,** the pick is sent as before.
- **In order** moves on only when the switch went out.

The picks share one module, `shared/car-picks.ts`. It asks a small seam, `shared/car-pick-group.ts`, which group to send; Auto Group answers while it is on, and nothing does otherwise.

### 3. A switch still on its way is never answered

A switch takes a moment to reach the camera, and with no wait the next car change can be seen first. Three rules keep that from pulling the camera about:

- **A pick's own car change starts nothing.** That is the first change to its car within a second of the pick; once the car has shown, the pick is done with, and a later return to that car is a change like any other. Every recent pick counts, not only the last, since in a fast spin car A can show after the pick of car B went out.
- **Any other car change starts nothing while a pick is on its way.** A group switch names the car it was seen on, so it would land after the pick and take the camera off the car the user picked.
- **A change back to a car our own group switch named in the last half second, and that was not yet seen to land, is that switch landing late.** Otherwise two quick cuts would answer each other for ever.

The next group is chosen away from the one last sent, until telemetry shows it, so two quick car changes never get the same group.

One case stays open: a Next Car press that reaches iRacing in the few hundredths of a second our group switch is on its way can be undone by it, since that switch names the car before. The old wait met this only after the last press of a burst; now every press opens that moment. It takes presses a few hundredths of a second apart, so a held key more than a tapped one.

### 4. Every other guard of #1656 stays

The switch still yields to a user's own camera switch, is dropped when a user's switch went out since the car change, names the director's focus instead of the car while one is in charge, treats that switch's echo as no trigger, and is dropped when the camera is already on another car as it goes out.

A switch held because a replay may just have been left is tried again every 250 ms (`AUTO_GROUP_HOLD_RETRY_MS`). That is the only wait left; without it the retry would loop.

### 5. A paused replay is up to 200 ms late

There a car change is noticed by a fresh read every 200 ms, so a group that follows the car can take that long. The interval stays: reading faster costs native reads all the time, for a case where the picture stands still. A pick that carries its group is not affected.

## Out of scope

- Holding the old group until the camera the car is on would have changed by itself, which was also suggested. The suggestion itself concludes that changing at once is the better default.
- A group carried by the Next / Previous Car keys: a key press holds no group.
- The paused-replay read interval.

## Testing

Unit, in `auto-group.test.ts`:
- one car change sends one switch, on the reading that shows it; a burst sends one per car seen, and never two for one car;
- a user's angle pick around the car change wins; a director focus is named, and its echo triggers nothing;
- the replay-exit hold retries at its own interval, stops with the run, and gives way to a newer car change or a pick;
- each kind of pick sends car and group in one switch and no second one; a pick of the car on camera; two picks before either shows; a pick whose car never shows; a failed pick; one candidate group only;
- the three rules of decision 3, a repeated pick, a car the session lacks, and Switch by Position in each kind of replay.

By hand, on the sim: single picks, a fast Cars by Number spin that must end on the car the dial shows, Next / Previous Car, and Focus on Most Exciting, live and in a playing and a paused replay. Niklas passed the trial at Instant on 2026-12-25; the simplified version gets a quick recheck.
