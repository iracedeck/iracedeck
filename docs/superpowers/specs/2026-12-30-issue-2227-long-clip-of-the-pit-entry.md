> **Issue:** [#2227](https://github.com/iracedeck/iracedeck/issues/2227) · **Related:** #1112, #1728, #2034, #2066, #2067, #2079 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# A long drive through the pit entry zone is not a pit stop

## The problem

A car that drives 100 m into the pit approach zone counts as pitting (#1728, decision 4). The number rests on one recorded track, Oran Park GP, whose zone is 82 m long, so that no clip can reach it. That spec said a longer clip would call for another rule.

Oran Park South has one. Niklas raced there on 30 December 2026 and heard five false pit calls. The track file and the log of that race give:

| Laps | Where the car entered the zone, in meters before the pit-road line |
| --- | --- |
| 1 to 3 (100 m can't be reached, so no call from this rule) | 82 |
| 4, 5, 6, 8 and 9 (all five called) | 136 to 144 |
| 7 (the real stop) | 110 |

On laps 4 to 6 the car was back on the track 0.7 to 0.85 s after the 100 m, so the racing line stays in the zone until close to the pit-road line. No distance tells a clip from a stop there.

It has two more effects:

- **The track is not learned from the player.** A drive that passed 100 m counts as an entry, so it is no clip, and no lap for the usual speed (#2066) either.
- **#2066 cannot be relied on there.** The learned start of the zone jumps by up to 60 m depending on the line through the corner. Its laps start over whenever that start moves by more than 5 m, and it stops judging 100 m into the zone, up to 44 m before the line.

This spec replaces #1728's decision 4 and the two numbers of #2066's decision 1 named below. The rest of both stands.

## Sim boundary

**Sim-neutral, in `track-data`:** whether distance counts as a sign of an entry, the 100 m, and the stretch the usual speed is kept over. **iRacing-only, in `sim-events-iracing`:** reading how far a car has driven in the zone, and that it is back on the track without having reached pit road.

## Decisions

### 1. Distance does not count where the racing line runs through the zone

At a track known to be clipped, in this session or from its file (#1728, #2067), 100 m in the zone no longer confirms an entry, for the player or for any other car. There the entry is confirmed at the pit-road line, or by the stall for a car that blinked out across it. The player's call can still come earlier, when they brake where they usually speed up (#2066).

At every other track the 100 m stays. It gives the early confirmation on long approaches (Silverstone 177 m, Bathurst 443 m, Misano 502 m), where no clip is known.

`track-data` answers it for both readers, as a distance or none.

### 2. A drive of over 100 m that ends back on the track is a clip

If an entry was confirmed by distance alone, and the car then comes back onto the track without having reached pit road or its stall, that was a clip after all. From there #1728's rules for a clip apply unchanged: 5 s out of the pits, not within 20 s of leaving them, driven rather than moved, and not before the first racing lap is done. So do #2067's for saving it.

Two cases of it say nothing of the racing line at the entry:

- **Past the pit entry.** iRacing paints the zone past some pit exits too, and one car in a recording from Spa drove 500 m through it there. A car that leaves the zone more than 150 m past the pit-road line is no clip.
- **Before the pit-road line is known** the two can't be told apart. The clip then counts for the time being, so the false call is not repeated. It is saved only once the line is known, and forgotten if it was past the entry.

Such a car was never in the pits, so its return does not start the 20 s in which a clip is ignored.

What was already said is not taken back: one false call for the player, and one for each of up to two other cars, before the track is known. #2034 will cut the player's short.

### 3. The usual speed covers the zone up to the pit-road line, and survives a start that moves

- **The stretch ends 200 m after the learned start of the zone,** not 100 m. At Oran Park South the line is up to 147 m after it. Where the learned line is further on, it ends 20 m past the line, for approaches up to 600 m. A line learned later makes the stretch longer and keeps the laps. The run-up stays 150 m.
- **The laps start over when the learned start moves by more than 100 m,** not 5 m. The speeds are kept by position on the lap, so a start that moves makes none of them wrong. It only matters that the stretch still covers the zone, and with 150 m before and 200 m after, it does.
- **While no start is published, the last one stands.** Entries spread over 60 m can leave the learner without two that agree, and the laps would then not be judged at all.

What counts as slowing for the pits, and when he doesn't judge, stay as they are.

### 4. What waits for a confirmation waits longer there

Two other rules wait for an entry to be confirmed, for 10 s: a place gained from a car that may be pitting is not judged until then, and a car you just passed is not called as pitting. At a clipped track the confirmation comes at the pit-road line, some 20 s after the zone's edge on the longest approach, so there both wait up to 25 s. Elsewhere it stays 10 s.

## Rejected

- **A longer distance.** #1728's own rule, twice the longest clip, gives about 280 m. That is later than the line on all but the longest approaches, and the next track could have a longer clip.
- **Dropping the distance everywhere.** It would move the opponent calls and the confirmed entry 340 to 400 m later at Bathurst and Misano, for tracks with no clip.
- **Distance that counts only from the late edge of the zone.** Where a car enters depends on its line through the corner, and the stop on lap 7 entered between the two groups.
- **Waiting for a telemetry recording first.** The track file has every entry position and the log every confirmation and return, which is what the decision rests on. A recording is used to check it when there is one.

## Accepted gaps

- The first visit to such a track can still have a false call: at the zone's edge, as before, until it is known to be clipped.
- Before the pit-road line is known, a car driving through a zone painted past the pit exit can make the track count as clipped until the line is learned.
- At a clipped track, a stop in traffic or in the first two laps is called at the pit-road line. So is every other car's.
- A driver who calls off a stop after more than 100 m in the zone at an ordinary track now marks it for the session, as one who does so earlier already does. The player then loses the call at the zone's edge there until the next connection.

## Out of scope

- Which start of the zone the landmark learner publishes where it varies (#1112).
- Cutting a readback short when the driver doesn't pit (#2034).
- Any new event, setting, clip or stored field.

## Testing

- **`track-data`:** the distance at a clipped track and at another; slowing recognised between 100 and 200 m into the zone; the laps kept when the start moves by 60 m, and started over beyond 100 m.
- **`sim-events-iracing`:** a clip of 140 m at a known track is silent, lap after lap, and no other reader of the pit lane sees an entry; the same at an unknown track is called once, and the next lap is silent; a real stop at both; other cars doing each of these; a car confirmed by distance that then reaches pit road is no clip; one just out of the pits is no clip; a track that becomes known while a car is in the zone.
- **The five laps from Niklas's race,** rebuilt from the positions in the track file, silent once the track is known.
- **The recordings from Oran Park GP and Paul Ricard** replayed as in #2066 with the longer stretch: every stop seen before the line, no other lap called.
- **Scenario harness:** a button that drives a 140 m clip at a known track, silent.
- **By hand (Niklas), at Oran Park South:** three laps on the racing line without a call, then a real stop, called while braking or at the line at the latest.
