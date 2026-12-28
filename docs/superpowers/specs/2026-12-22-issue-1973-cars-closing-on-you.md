# Epic: cars closing on you

> **Issue:** [#1973](https://github.com/iracedeck/iracedeck/issues/1973), [#1981](https://github.com/iracedeck/iracedeck/issues/1981), [#1119](https://github.com/iracedeck/iracedeck/issues/1119), [#1199](https://github.com/iracedeck/iracedeck/issues/1199) · **Supersedes:** where they differ, `2026-09-04-issue-1119-faster-class-approaching.md` and `2026-09-21-issue-1199-closing-car-safety-rating.md` · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.
>
> **Amended on 2026-12-28 (#2164):** an approach ends 30 s away, not 10 s, and the closing car call comes at 4 s, not 2 s: the last section of `2026-09-21-issue-1199-closing-car-safety-rating.md`.

## Goal

As a car arrives, the driver hears what matters about it once: that a faster class is coming (#1119), and the licence and safety rating of a car about to be alongside (#1199). Both rest on one measurement and one rule for who speaks. Their own specs stand for everything not named here.

## Work Items

| Work Item | Kind | Changelog fragment | Hand test |
| --- | --- | --- | --- |
| #1981, the cars around you on the road | Groundwork | None | None: agents verify it |
| #1119, faster class approaching | Complete slice | Its own | Niklas, once |
| #1199, licence and safety rating | Complete slice | Its own | Niklas, once |

#1981 merges first; the two calls then run in parallel. The epic lead settles the reader's shape before #1981 starts, and amends this spec.

## Decisions

1. **The gap is the crossing time:** how long ago the leading car passed the place where the trailing car is now, read in road order. #1199's spec chose it, and Session Info's track gaps (#1515, `track-gaps.ts`) already compute it outside races. #1981 builds on that and the shared `readGapAt`.
2. **This replaces decision 1 of #1119's spec,** which subtracts the two cars' `CarIdxEstTime`. Each value is measured on the car's own class's reference lap, so the difference is about five seconds off between GTP and GTD at Monza, and another class is exactly #1119's case. #1113 as shipped avoids this with a curve per class, but answers another question: when a car reaches a fixed place.
3. **The reader covers** the nearest car on each side, for #1199, and every faster-class car behind within thirty seconds (or half a lap where that is less, since a car further back is measured as ahead). For each it gives the gap, whether it is closing, and an approach id. `getRoadCars()` returns it in races and, outside them, in the sessions Session Info's track gaps cover.
   - **A stop is not a gap.** A car's time standing, crawling or on pit road never counts as distance to the car behind it, and the trend starts again after it.
   - **An approach ends** when the car is more than 10 s away and at least 3 s further than the closest it came, so a car hovering around ten seconds stays one approach. It also ends when either car has been off the road (a tow, a disconnect, the garage) and when someone else drives the car. It survives a look at the replay. The id may change several times while a car falls away; only a change matters.
   - **Known limit:** outside a race, a racing line that clips the pit approach (#1728) blanks the gaps for a few seconds.
4. **Who gets a rating call** (Niklas, 2026-12-27, below). A car behind only when it is in the player's own class. A car of another class only ahead, while the player is catching it.
5. **Neither call depends on the other.** What the faster-class call has said does not decide whether a rating is spoken, nor does its opt-in.
6. **Several faster cars arriving together are called once, as a group** (Niklas, 2026-12-26). The group is the first car and every closing faster car behind it, each within about three seconds of the one ahead. The line says "Faster cars approaching.", with the cars in between. All of them count as called, so none gets a notice of its own. A car that joins later, within three seconds behind one already called, gets no first call unless the car it follows drops out. The last call is per car, as #1119's spec says.

## After the first online race (approved by Niklas on 2026-12-27)

Niklas drove both calls in an online multiclass race. This section goes before anything the two issues' own specs say otherwise.

**Faster cars (#1119)**

- **No time is spoken.** The class lap times said the faster cars gain about one second a lap, and they really gained four to five, so any number would be a guess. "They've lost time." goes too. The estimate now only decides when to call.
- **First call:** when a closing car is three seconds behind, or earlier when the notice setting says so. It was two seconds until the second online race (Niklas, 2026-12-27): the blue flag comes at about 1.5 seconds, only 3 to 13 seconds after a call at two. The notice counts to the last call. Then the cars in between, and each time they get fewer.
- **Last call:** as before, within 0.7 seconds or about six seconds before the car arrives.
- **A car already within 1.2 seconds** gets only the last call.
- **A called car that falls back,** after a spin for example, is not talked about any more, and a car passing it gets its own first call.

The recording of the race gave the timing with the first call at two seconds:

| Approach | First call | Last call | Time between | In the race |
| --- | --- | --- | --- | --- |
| Race, Toyota | 1.8 s behind | 0.7 s behind | 14 s | 2.7 s |
| Race, BMW | 2.0 s behind | 0.7 s behind | 24 s | 0.8 s |
| Practice, BMW (from the log) | 1.6 s behind | 0.7 s behind | 39 s | 39 s |

The second race, with three seconds, replayed from its recording. All five cars went by:

| Approach | First call | Blue flag after | Last call after |
| --- | --- | --- | --- |
| BMW | 3.0 s behind | 37 s | 52 s |
| Toyota | 3.0 s behind | 20 s | 43 s |
| Two Toyotas | 3.0 s behind | 17 s | 40 s |
| Toyota | 3.0 s behind | 20 s | 35 s |
| Toyota | 2.9 s behind | 24 s | 45 s |

**Ratings (#1199)**

- Who gets one is decision 4. The class of a car ahead is not spoken here; that is #2064.
- "Be careful with that car." comes below a safety rating of 1.95.
- "Their safety rating is low. Watch out." is dropped. It was for ratings below 2.00, so the new limit leaves it no range of its own.

## Rejected

- **Leaving the two issues apart.** Each would build its own road measurement, and a faster car could get three lines in a few seconds.
- **One combined line.** The faster class is useful before the car arrives; the rating matters close up.

## Out of scope

- The periodic briefing on the cars around you (#1117) and the call after a pass (#944). They share the licence parser and clips, as #1199's spec says.
- The blue-flag callouts. #1119's last call does not wait for them.

## Testing

- #1981: tests on the recorded Monza race with two classes, a gap across the start/finish line, a lapped car, and a car that pits and returns.
- The calls: as their own specs say, plus the rating rule: a car of another class gets neither line behind, nor ahead unless the player is catching it. The recording of 2026-12-27 is replayed through the real code for the timing of the faster-class calls.
- By hand: a multiclass race, being caught by a faster class.
