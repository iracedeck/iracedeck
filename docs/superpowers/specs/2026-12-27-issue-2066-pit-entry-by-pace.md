> **Issue:** [#2066](https://github.com/iracedeck/iracedeck/issues/2066) · **Related:** #476, #1112, #1201, #1728, #2034, #2067 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Recognise a real pit entry by how the player drives

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **The model lives in `track-data`,** beside the landmark learner, not in `diff/pit-entry-pace.ts`. That file only reads iRacing's values and hands them over.
2. **Decision 3's table becomes one input,** "don't judge now", with its 3 s kept by the model. Another sim fills it from its own signs.
3. **The memory keeps its place** beside `pitZoneClips`, outside `TranslatorState`, because it has to outlive a session. That is a named exception to #2108's decision 9. The model gives its type and an empty value. The translator empties it on a disconnect, another track or another car.
4. **`getOvertakeTelemetryGate` is fixed here too.** It asks for exactly "on track", so a pass call can be lost where the racing line clips the pit entry. It becomes true in the approach zone as well, until the entry is confirmed, and by the confirmation, never by the early judgement. Off track, in the stall and out of the world still refuse, and each gets a test.

## Sim boundary

**Sim-neutral, in `track-data`:** the stretch, the passes, the usual speed and both judgements (decisions 1, 2, 7 and 8), on a lap position, a speed, a time, the track length, the learned start of the zone, when the car last left pit road, whether the first racing lap is done, and one yes or no: "don't judge now". **iRacing-only, in `sim-events-iracing`:** working out that yes or no from the table in decision 3, and saying when the car is in the approach zone and when an entry is confirmed.

## The problem

Where the racing line runs through the pit approach zone, `pitLane.approaching` waits for its confirmation (#1728): the pit-road line, or 100 m into a longer zone. At Oran Park the zone is 82 m, so the readback starts at the line and its limiter reminder is lost on every stop.

The #1728 spec rejected speed as a tell: "a car slowing for the pit lane and a car lifting through traffic look alike, and nothing measures the difference yet." This spec replaces that one rejection. The traffic case is answered by not judging at all with a car close by, and the difference is measured before the constants are committed. The rest of that spec stands.

Niklas, 2026-12-27: "If the car is slowing down while usually we accelerate through it, or the pace is significantly lower than when pacing through it, we SHOULD assume we're entering the pits."

## Decisions

### 1. The stretch, and the player's usual speed along it

The stretch runs from 150 m before the learned `approachStart` landmark (#1112) to 100 m after it (`PIT_APPROACH_CONFIRM_M`, where the distance confirms anyway), wrap-aware. It is cut into bins of 5 m by lap fraction. With no published landmark or no track length there is no stretch, and nothing is judged. At a clipped track that landmark is learned from the clips too (#1728, *Out of scope*), so it lies where the racing line meets the zone and can move as cars are added. The stretch is therefore fixed when its first pass is recorded, and the passes start over if the landmark moves by more than 5 m.

A **pass** is one drive along the whole stretch without pitting, whether or not the car touched the zone. It counts once the car has been on the racing surface for 5 s after the stretch (#1728's settle time). The 5 s run on the track, never in the zone, since some approaches go on for another 400 m. It keeps the speed in each bin. A pass is thrown away when its approach was confirmed as an entry, when anything in decision 3 held during it, when it began within 20 s of leaving pit road, or when the car was moved rather than driven.

The **usual speed** is the median per bin over the last 5 passes. It is known from 2 passes on. Following the latest laps is what keeps worn tires, rain, damage and steady fuel saving from reading as a pit stop.

### 2. What counts as pitting

Judged on every tick of an open approach episode, at a track whose zone is known to be clipped. One sign counts (amended 2026-12-27):

- **Slowing hard where the player normally speeds up:** over the last 15 m the car lost at least 3 m/s (11 km/h), and over the same bins the usual speed does not fall.

A slow exit from the last corner is far below the usual speed, but that car is speeding up. On a cool-down lap, and on a lift to save fuel, the car loses speed far more gently than for a stop.

This narrows Niklas's rule, which also named a pace significantly lower than usual. That was a second sign here until it was replayed against the practice recording (decision 6): it recognised no stop that hard slowing missed, and it made the only false call. Niklas chose hard slowing alone.

The run-up is part of the stretch so that a car that is braking as it reaches the zone is recognised on its first tick in it. Nothing is ever called before the zone.

### 3. When he doesn't judge

If any of these is true now, or was within the last 3 s, the call waits for the confirmation as today:

| Held by | Read from |
| --- | --- |
| A car alongside, or one ahead within 30 m | `CarLeftRight`, `CarDistAhead` |
| Blue flag, any yellow or caution, the checkered flag | `SessionFlags` |
| Before the green, and after the finish | `SessionState` |
| Off track, or a new incident | `PlayerTrackSurface`, `PlayerCarMyIncidentCount` |
| A value above that is missing | |

A clear road is a value, not a missing one: `CarLeftRight` reads `Off` (0), and `CarDistAhead` 500000 with no car ahead (Niklas's recordings of 2026-12-27).

`CarDistAhead` is the nearest car in any lane, so following another car into the pits also waits. That costs an early reminder, never a false call, and every doubtful case is settled that way.

### 4. Only the call is early

The judgement feeds the same path as the call at the zone's edge (`calledAtZone` in `diff/pit-approach.ts`): one call per entry, the same 10 s cooldown, no second call at the line. The 20 s wait after leaving pit road stays. Everything else that depends on the entry, and every other car's, still waits for the confirmation. `pitLane.approaching` keeps its name and payload.

If the guess was wrong, the driver hears one mistaken readback. #2034 cuts it short once it ships, and needs no change for this.

### 5. Where the code goes

- `diff/pit-entry-pace.ts` in `sim-events-iracing`: the bins, the passes, the usual speed and the judgement, as pure functions over a memory object. It hands `diffPitApproach` one same-tick boolean, and runs directly before it.
- The memory lives on the translator beside `pitZoneClips`, not in `TranslatorState`, so a session change and a replay glance keep it: a practice teaches the race that follows on the same connection. Another track, another car or a disconnect empties it.
- It records at every track, not only at clipped ones, so that the usual speed is there when the track turns out to be clipped. It judges only at clipped ones. Decision 7 needs no recording and holds at every track.

### 6. The numbers come from recordings

The slowing in decision 2 is set from two of Niklas's recordings at Oran Park, where the pit-road line is 82 m into the zone: a race on 25 December 2026 (four stops) and a practice on 27 December (six stops, a lift-and-coast lap, a slow lap and two messy exits from the last corner).

| Most speed lost over 15 m | m/s |
| --- | --- |
| The ten stops, in the zone | 6.2 to 11.6 |
| The lift-and-coast lap, anywhere in the stretch | 1.0 |

At 3 m/s every stop is called 2.1 to 3.7 s before the line, and no lap without a stop is called in either recording. That is three times the lift and half the gentlest stop. A lower one gains little: 1.5 m/s calls the practice stops at most 0.1 s earlier.

30 m and 3 s in decision 3 are still starting values: the practice had no other cars, and the race recording lacks `CarDistAhead`. They are replayed against a recording with laps close behind another car before they are committed. They hold when no lap without a stop is called and every stop made with a clear road is called at least 1 s before the pit-road line. If no values meet both, the first wins and the second is reported to Niklas.

### 7. No early call before the first racing lap is done (added 2026-12-27)

In a race, until the player has completed the first racing lap, the call waits for the confirmation at every track, as it does at a clipped one.

At Paul Ricard East on 27 December 2026 the player ran wide while braking on lap 1, touched the pit entry zone for 1.0 s and 15 m, and heard the readback. The zone is not on the racing line there: none of the other 29 passes in that day's two races touched it. Lap 1 is where cars are pushed wide, and hardly anyone pits at the end of it. The cost: whoever does gets no early limiter reminder.

### 8. A clip at a clearly slower pace is a mistake, not the racing line (added 2026-12-27)

When the usual speed is known and the player entered the zone at least 10 % below it, the clip does not settle the session as clipped (`recordPitZoneClips`), and neither does any car's clip before the player has completed the first racing lap. Without this, one mistake at an ordinary track takes the limiter reminder away for the rest of the session. While the usual speed is not known, one clip settles it as #1728 decided.

## Rejected

- **Pedals.** A driver lifts and brakes for traffic and mistakes too, and the sign above already shows it in speed, without a rule per car.
- **A pace clearly below usual as a second sign.** It added no stop and made the only false call (decisions 2 and 6).
- **Saving the usual speed per car and track.** It is known after two laps, and a saved one from another setup, weather or fuel load would mislead on exactly those two.
- **The best or the average lap as the usual speed.** The best makes every worn-tire lap look slow, and one bad lap moves an average of five.
- **Judging at every track.** Elsewhere the zone's edge already calls earlier than any judgement could.
- **Judging other cars.** iRacing gives no speed for them, and their calls lose nothing at the line.

## Accepted gaps

- Hard braking in the zone on a clear road, for whatever reason, is called as a pit entry. A lift is not.
- A driver who coasts into the pits, without braking before the line, is called at the line.
- A stop in the first two laps, close behind another car or under caution is called at the line, as today.
- A driver who enters the pits flat out until the line is called at the line.
- A driver who runs wide into the zone while slowing, on a clear road and after lap 1, is called as pitting. At an ordinary track the zone's edge calls it, at a clipped one hard slowing does: at Paul Ricard the speed fell from the usual 160 km/h to 24 % below the usual speed within the stretch, just as it does for a stop. There, only the car 27 m ahead and the missing usual speed would have held the call. #2034 cuts such a readback short.

## Out of scope

- Remembering which tracks are clipped (#2067), which ships with or after this.
- Dirt ovals, where the car never reads the zone.
- The readback's wording and length. No new clip, setting or event.

## Testing

- **Unit:** the sign at its limit, and where the usual speed falls too; a slow exit that speeds up; a cool-down lap; a lift and coast; every row of the table in decision 3, its 3 s included; one pass is not enough, two are; a discarded pass; a long approach entered and never counted as a pass; a landmark that moves; the median following a slower pace; a stretch across the start/finish line; no landmark, no track length, no speed; a tow; a replay glance; a changed car, track and connection; one call per entry; an ordinary track unchanged.
- **Recordings:** both Oran Park recordings cut into fixtures and replayed as in decision 6, and one with laps close behind another car.
- **The Paul Ricard pass** as a fixture: silent on lap 1, and it does not settle the session. The same pass on a later lap at an ordinary track is called, and still does not settle the session once the usual speed is known. A stop at the end of lap 1 is called at the pit-road line.
- **Scenario harness:** four buttons at a clipped track: a pit entry (the readback opens with the limiter reminder), a normal lap, a lap behind traffic and a slow corner exit (all three silent). Each drives the usual laps first.
- **By hand (Niklas):** at Oran Park, two normal laps, a stop with the limiter reminder in time, then laps in traffic with no call.
