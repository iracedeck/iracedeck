# Epic: cars closing on you

> **Issue:** [#1973](https://github.com/iracedeck/iracedeck/issues/1973), [#1981](https://github.com/iracedeck/iracedeck/issues/1981), [#1119](https://github.com/iracedeck/iracedeck/issues/1119), [#1199](https://github.com/iracedeck/iracedeck/issues/1199) · **Supersedes:** where they differ, `2026-09-04-issue-1119-faster-class-approaching.md` and `2026-09-21-issue-1199-closing-car-safety-rating.md` · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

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
3. **The reader covers** the nearest car on each side, for #1199, and every faster-class car behind within #1119's widest notice window (30 s, or half a lap where that is less, since a car further back is measured as ahead). For each it gives the gap, whether it is closing, and an approach id. `getRoadCars()` returns it in races and, outside them, in the sessions Session Info's track gaps cover.
   - **A stop is not a gap.** A car's time standing, crawling or on pit road never counts as distance to the car behind it, and the trend starts again after it.
   - **An approach ends** when the car is more than 10 s away and at least 3 s further than the closest it came, so a car hovering around ten seconds stays one approach. It also ends when either car has been off the road (a tow, a disconnect, the garage) and when someone else drives the car. It survives a look at the replay. The id may change several times while a car falls away; only a change matters.
   - **Known limit:** outside a race, a racing line that clips the pit approach (#1728) blanks the gaps for a few seconds.
4. **One car, one introduction** (approved by Niklas on 2026-12-22). A car already announced as faster class, and not yet past, does not get the normal rating readout. The warning for a low rating is still spoken.
5. **Neither call waits for the other's opt-in.** With #1119's call switched off, nothing was announced, so the rating readout is spoken as usual. What counts is that the line was spoken, not that the car qualified.
6. **Several faster cars arriving together are called once, as a group** (Niklas, 2026-12-26). The group is the first car and every closing faster car behind it, each within about three seconds of the one ahead. The line says "Faster cars closing, ten seconds.", with the gap to the first car. All of them count as called, so none gets a notice of its own, nor #1199's ordinary readout while it is behind. The second call stays "Faster car, three seconds." and is made once for the group. A car that joins later, within three seconds behind one already called, is not called unless the car it follows drops out.

## Rejected

- **Leaving the two issues apart.** Each would build its own road measurement, and a faster car could get three lines in a few seconds.
- **One combined line.** "Faster car, ten seconds" is useful far out; the rating matters close up.

## Out of scope

- The periodic briefing on the cars around you (#1117) and the call after a pass (#944). They share the licence parser and clips, as #1199's spec says.
- The blue-flag callouts, beyond #1119's hand-off to them.

## Testing

- #1981: tests on the recorded Monza race with two classes, a gap across the start/finish line, a lapped car, and a car that pits and returns.
- The calls: as their own specs say, plus the shared rule: a faster-class car with a good rating gets no readout, one with a low rating gets the warning, and with #1119's call off both are spoken.
- By hand: a multiclass race, being caught by a faster class.
