# Pace against the cars around you, and the leader now and then

> **Issue:** [#2251](https://github.com/iracedeck/iracedeck/issues/2251) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Measured at `9b530367d`. It changes decisions 6, 7 and 9 of the sector comparison spec (`2026-11-01-issue-1572-sector-comparison.md`); everything else there still holds, above all clean laps, the median of three as the reference, and the lap-time line speaking first.

## The problem

At the line, the engineer compares your pace with three cars of your class: the leader, the car ahead and the car behind. The two neighbours count only within 3 seconds. The leader counts from anywhere, so when nobody is close the leader is all that is left.

Two recorded races of 2026-12-27 show it. Every sector comparison in them was about the leader, and most said the same thing:

| Race | Class position | Calls | Pace against the leader, s a lap | Ended in "We're slower in every sector." |
| --- | --- | --- | --- | --- |
| Morning | P4 | 4 | 4.2, 3.1, 2.4, 1.8 | all 4 |
| 15:22 UTC | P3 | 3 | 0.2, 1.7, 2.1 | 2 of 3 |

The calls came three to four minutes apart because the pace gap moved by more than 0.3 s each time, which makes the leader due again.

## Decisions

### 1. The neighbours get a pace comparison at any distance

A new line about the car ahead or behind: the pace difference per lap, and the sector where most of it is. It needs no gap. Half a second a lap matters on a car 20 seconds ahead, and a gap that can't be read doesn't make the pace less true.

- **Level** under 0.2 s a lap (`PACE_LEVEL_S`): nothing is said.
- **Too far apart** above 5 s a lap (`PACE_GAP_MAX_S`): nothing is said. That car is damaged, or not racing.
- **The sector** is the one that contributes most in the direction of the line, from 0.1 s (`SECTOR_DELTA_MIN_S`). It is "most of it" with at least half of the total in that direction, otherwise "the most". With no such sector the line is the pace alone. The line names one sector and no exception to it.

Within 3 seconds, the present sector call goes first when it has something to say, and now also says what the sector is worth. When it has nothing new, the pace line may speak about that car.

### 2. Pace lines are not said against what the driver has just heard

Two checks in the `speakGate`, both refusing without a claim so that the line stays due:

- **The gap trend disagrees.** The briefing (#1117) and the gap calls (#933) say which way the gap moves, from the last lap. The pace is a median of three laps, so the two can differ for a while. "We're catching" followed by "is quicker than us" is worse than silence. The trend and whether the car is racing come from `getRacingClassNeighbors()`, which the briefing already reads. A trend that is steady or unknown doesn't disagree.
- **The car's gap was told within 30 seconds**, by any line, as `lastSaid(carIdx, "gap")` records it. One line about a car at a time.

A neighbour that is not racing, in the pits for example, gets no pace line. Where nobody can say (`undefined`, the scenario harness) both reads allow the line.

### 3. The leader: compared in full only in the fight for the lead

| You are | You hear about the leader |
| --- | --- |
| P1 | nothing |
| P2, with the car ahead call available | nothing extra: the leader is the car ahead |
| P2 without it, or P3, and within 1.0 s a lap (`LEADER_FIGHT_PACE_S`) | the pace, the sector you lose the most in and the one you gain in |
| P2 or P3 but further apart in pace, and P4 or lower | **the short line**: the pace alone |

"Available" means that its switch is on and the voice scripts it. Today a P2 driver with the car ahead calls switched off never hears about the leader.

The short line comes at most every 15 minutes (`LEADER_CONTEXT_MS`), counted from the last leader line of either kind. So it isn't due again because the pace moved, because someone else took the lead, or because you went from P3 to P4. It says either direction: being quicker than the leader from P8 is worth knowing.

**The 1.0 s limit is an addition to the issue**, which had P2 and P3 only. In the 15:22 race Niklas was P3 and 2.1 s a lap slower than the leader. By position alone, all three calls would have stayed.

### 4. "We're slower in every sector" is dropped

It tells a driver nothing to act on. When every sector is slower, the full comparison names the worst one by the ordinary rule. The key `every` stays declared in `sectorComparison.lossShape`, because voice packs script it and removing it would break them; its description says it is no longer produced.

### 5. When a pace line is due

A pace line, and the full leader comparison, is due when:

- it is about another car than the last one of its kind,
- it changes direction, or
- the pace has moved since by at least 0.3 s a lap and by at least a third of what was said last (`PACE_DRIFT_SHARE`).

The third is what stops a series like 4.2, 3.1, 2.4: the first change worth a line there is 2.4. A different sector alone doesn't make a line due, because the largest of several similar sectors changes with every lap. The full leader comparison no longer repeats itself after 8 laps.

The sector call within 3 seconds keeps its own rule and its own memory: another car or another sector. Separate memories mean that a gap hovering around 3 seconds doesn't make either line new again.

### 6. Order and amount

At most one comparison every other lap, as today, in this order: car ahead, car behind, leader. For one neighbour, the sector call comes before the pace line. A leader line that has to give way stays due for a later lap.

To size it, a simulated race was run through today's selection and through these rules: 24 cars in one class, 90-second laps, each car 0.1 s a lap slower than the one before it. It is a model, not a recording; the recorded Oran Park race has too few clean laps to use, 67 of 401, because its AI cars pit all the time. Decision 2 is not in the model and only removes calls. Average per driver from P4 down:

| Race | | About the leader | About the cars around you | Total |
| --- | --- | --- | --- | --- |
| 15 laps, 22 minutes | today | 2.8 | 2.8 | 5.6 |
| | new | 1.0 | 4.5 | 5.6 |
| 40 laps, an hour | today | 5.7 | 6.5 | 12.2 |
| | new | 3.0 | 11.6 | 14.6 |

So a long race has about two more comparisons an hour, all of them about the cars around you. Making the same car wait 5 or 8 laps before another pace line changed almost nothing (14.4), because most lines are about a car that has just become the neighbour. So there is no such rule.

In the two recorded races the first leader line would have come at the same time as it did, and a second one at the earliest 15 minutes later, two laps before the finish: at most two leader lines instead of four and three.

### 7. The wording: draft, for Niklas's approval before any clip is made

The subject is the driver's first name, the car number or neither, exactly as #2230 settles it for this family, so this is built after #2230. "Car twelve" stands for all three below.

| Line | Shawn | Shawn (Short callouts) |
| --- | --- | --- |
| Ahead, slower than us | "Car twelve ahead is slower than us over a lap by zero point three seconds. Most of it is in sector two." | "Car twelve ahead, slower over a lap by zero point three seconds. Most in sector two." |
| Ahead, quicker | "Car twelve ahead is quicker than us over a lap by …" | "Car twelve ahead, quicker over a lap by …" |
| Behind, quicker than us | "Car seven behind is quicker than us over a lap by …" | "Car seven behind, quicker over a lap by …" |
| Behind, slower | "Car seven behind is slower than us over a lap by …" | "Car seven behind, slower over a lap by …" |
| No sector holds half, we gain | "We gain the most in sector two." | "Biggest gain in sector two." |
| No sector holds half, we lose | "We lose the most in sector two." (exists) | "Biggest loss in sector two." (exists) |
| Within 3 seconds | "Car twelve ahead is slower than us in sector two. That's worth zero point two seconds." | "Car twelve ahead, slower in sector two. Zero point two seconds." |
| Leader, short line | "Pace check. The leader is quicker by zero point eight seconds." (exists) | "Leader's quicker by zero point eight seconds." (exists) |

The numbers, sectors, "Most of it is in" and the leader's line are recorded already. New are the four pace tails and "We gain the most in" in both voices, and "That's worth" in one.

### 8. New contracts, so that existing voice packs stay right

`pit-crew.pace-comparison-ahead` and `pit-crew.pace-comparison-behind` carry the pace lines. Reusing `sector-comparison-ahead` would make a pack written for 3.13 say "is slower than us in sector two" about a car that is quicker. A pack without the new contracts keeps today's neighbour calls, since a target is chosen only when the voice scripts its line.

The leader keeps its one contract. Its script already leaves out the sectors when there are none, so **the leader part works in every voice pack without a new clip**.

New vocabulary: `sectorComparison.paceSeconds` and `paceDecimal` also serve the neighbours' pace, `paceShape` gets values for them, and `sectorComparison.sectorSeconds` and `sectorDecimal` give what the sector is worth. All five contracts ask the one selection function, and the claims stay in the `speakGate`.

### 9. Settings: the same three switches

One switch per car, all on by default, with the same keys, so a driver's choice carries over. Each neighbour's switch covers both of its lines. The labels become:

- **Pace against the class leader**
- **Pace against the car ahead**
- **Pace against the car behind**

## Sim boundary

- **Sim-neutral, `@iracedeck/audio-scenarios`:** all of the policy above, in `catalog/pit-crew/sector-comparison.ts`. `@iracedeck/callout-settings`: the labels.
- **iRacing's side, `@iracedeck/sim-events-iracing`:** one more fact in `getSectorComparison()`, the player's class position, 1 for the leader and `null` when unknown, by `classPositionFromOrder` on the canonical order that already gives the neighbours. It decides nothing. `@iracedeck/race-engineer-wiring` passes it on.
- With an unknown class position the leader gets the short line at most, never the full comparison.
- No iRacing name or enum crosses over, and another sim supplies the same fact.

## Approaches weighed and rejected

- **A gap limit of 10 seconds** for the neighbours and the leader, in the first draft. Niklas: there are many situations where the difference is useful further away.
- **No leader line from P4 down.** Niklas: it can be fun now and then, for context.
- **The short leader line every 5 minutes.** In the simulated hour it gives 5.0 leader lines instead of 3.0.
- **Counting the leader's spacing in laps.** Ten laps are three minutes on a short oval and over half an hour at the Nordschleife.
- **Putting the pace into the briefing.** The briefing speaks mid-lap about the gap, and the pace is news only at the line. It would also tie one switch to two subjects.
- **Dropping the 3 second sector call** for the pace line. In a fight, the one sector where you can attack is the more useful fact.
- **A setting for the limits.** Three switches cover what Peter asked for. A number nobody has asked for is one more thing to explain.

## Out of scope

- Practice and qualifying: the sector comparison is for races.
- The cars nearest on track when they are not the neighbours in class (#1973, #2064).
- Names in these calls (#2230), which comes first.
- Your own best sectors (#1810).
- A lap time or sector value on a key.

## Testing

**Unit tests** in `sector-comparison.test.ts`, each limit on both sides:

- P1, P2 with and without the car ahead call, P3, P4, and an unknown class position; pace at 1.0 s and just above
- the short line: 15 minutes, a new leader, P3 to P4 and back, quicker than the leader
- a pace line with a neighbour 20 s ahead, and with an unknown gap
- the drift rule on the series 4.2, 3.1, 2.4, 1.8: said at 4.2 and 2.4
- every sector slower: the worst one is named, `every` never comes
- a gap moving back and forth over 3 seconds: neither line repeats
- the gate: a trend that disagrees, a gap told 29 and 31 seconds ago, a neighbour in the pits, and after each refusal the line still due
- a voice without the new contracts keeps today's neighbour calls, and its other targets are not starved

**Other suites:** the class position in the translator's snapshot, one class and two; the callout script coverage for both voices; the generated pack reference.

**Scenario harness:** shortcuts for P2, P3 and P8 with a neighbour 20 s away, and for each new line in both voices.

**By hand, Niklas:** the clip texts, then a listening page, then one race of 20 minutes or more from midfield. Expected: at most one leader line in the first 15 minutes, without sectors, and pace lines about the cars around you.
