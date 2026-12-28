# No pit call for a car right in front of you

> **Issue:** [#1994](https://github.com/iracedeck/iracedeck/issues/1994) · **Related:** #622, #933, #1515, #1728, #1995 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **It is written in `race-model`,** in the decision half of `opponent-pit` that #2108's Work Item 4 moves there, and starts after that. `readGapAt` and the type of the traces are in the same package by then. The traces themselves are recorded by the translator and arrive as input.
2. **Time is session time**, for the gap and for the 30 s cooldown.

## Sim boundary

**Sim-neutral, in `race-model`:** the whole decision, on lap positions and the recorded traces it is given. **iRacing-only, in `sim-events-iracing`:** reading where each car is and when a pit entry is confirmed.

## Context

`diffOpponentPit` calls the (class) leader and same-lap cars within two places when they enter the pits. It looks at places only, so it also calls a car the driver is following and can see turning in. Niklas asked for silence there, within about 3 seconds.

## Decisions

1. **The test is about the road, not the standings.** What matters is whether the driver can see the car. The car is in front on the road when its forward lap fraction from the player is less than half a lap. That covers a leader who is lapping the player and has just gone by, as well as the car one place ahead.
2. **The gap is the crossing time:** how long ago the pitting car passed the place where the player is now, read through the shared `readGapAt` from the traces the race gaps already keep for every car. The lookup point is the player's place on the pitting car's own trace: that car's progress minus the forward lap fraction between the two, so a car on another lap reads right. `CarIdxEstTime` is not used, since it is measured per class and is seconds off between classes (the #1973 spec).
3. **The limit is 3 seconds, a constant** (`OPPONENT_PIT_VISIBLE_AHEAD_S`). At 3.0 s or less the car is left out. No setting: nobody has asked to tune it.
4. **It applies to every pit-entry line**, the leader's included.
5. **It is read on the tick the entry is announced**, which after #1728 is the confirm tick. The pitting car is braking by then, so the gap is shorter than on the straight before. That errs toward silence for a car the driver is looking at.
6. **A car left out is left out entirely.** It is not counted toward the "other cars" summary, but its 30 s cooldown is stamped, so the same stop is not called later when the gap has changed.
7. **No reading, no silence.** Without a gap (a trace too short just after the start, a car that blinked out), the call is made as today.
8. **It is decided in the diff, not in a `where:`.** The summary is counted there, and the payload of `opponentPit.entered` stays as it is.

## Rejected

- **Only the car directly ahead in the standings.** The leader or a car two places up, right in front on the road, is just as visible.
- **A distance in meters.** The same distance is a glance away in a hairpin and a second on a straight.
- **Waiting for #1981's reader of the cars around you.** It covers the nearest car on each side and faster classes behind, not any car in front within 3 seconds. Both rest on `readGapAt`, so they agree.

## Out of scope

- Cars pitting behind the player, however close: the driver cannot see them, and it changes his strategy.
- The gap and position calls that follow when such a car pits.
- How several calls in a row are spoken (#1995).

## Testing

- Unit, `diffOpponentPit`: 2.9 s, 3.0 s and 3.1 s ahead; the same gap behind; across start/finish; a leader one lap up right in front, and one half a lap away; no trace; a car left out does not count toward the summary and is not called later in the same stop.
- Scenario harness: a telemetry-sequence shortcut with a car ahead pitting 2 s in front (silent) and 6 s in front (called).
- By hand (Niklas): a race, following a car into its pit entry with no call, and a car further up the road called as before.
