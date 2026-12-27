> **Issue:** [#1119](https://github.com/niklam/iracedeck/issues/1119) · **Supersedes:** _none_ · **Superseded by:** in part by `2026-12-22-issue-1973-cars-closing-on-you.md`
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.
>
> **Amended on 2026-12-27:** where they differ, *After the first online race* in `2026-12-22-issue-1973-cars-closing-on-you.md` goes before this spec: no time is spoken, there is no held-up line, and the first call comes two seconds behind at the latest.

# Race Engineer: faster-class car closing from behind

## The problem

schumi77 asked on Discord for alerts when faster classes come up behind. The maintainer's first instinct — "isn't this the blue flag?" — was answered in the thread: the blue flag shows at roughly a second, and Racelab's overlay starts counting from several seconds out, which is when a driver can still choose where to be passed. Nothing in the engineer's vocabulary covers that window. The gap engine (#933) tracks the class-standings neighbours only, so a faster-class car lapping through is invisible to it by design, and the blue-flag callouts (#467, #463) fire when the sim raises the flag, not before.

## What ships

Rewritten on 2026-12-26, after Niklas drove the first version in a multi-class practice. It spoke the gap in seconds ("Faster car closing, nine seconds."), which sounds like the time until the car arrives: the car was alongside 72 seconds later, and nothing was said in the last 30. Niklas chose the estimated arrival, the cars in between and the last call below.

In a multiclass session, for a faster-class car behind on track that is closing:

| Call | When | Default voice | Short callouts voice |
| --- | --- | --- | --- |
| First | so that the figure is right when heard: about 20 s before arrival at the default setting | "Faster car approaching. Two cars in between. With us in about fifteen seconds." | "Faster car. Two cars between. Fifteen seconds." |
| Update | a car in between has been passed | "One car in between." | "One car." |
| Held up | it will arrive at least 8 s later than was said | "They've lost time. With us in about twenty seconds." | "Lost time. Twenty seconds." |
| Last | about 6 s before arrival, or within 0.7 s | "Faster car right behind us." | "Right with us." |

With nobody in between, that part is left out. Several faster cars together are "Faster cars approaching." and "Faster cars right behind us." One opt-in, `calloutEnabledFasterClassApproaching`, default on, under the Race Engineer master.

## Decisions

### 1. Arrival, from the gap on the road

The gap is the epic's crossing time (`2026-12-22-issue-1973-cars-closing-on-you.md`). The estimated arrival is that gap divided by the closing speed: the average of what the two classes' reference laps give and the closing measured over the last 30 seconds. It is never taken slower than a quarter of the class difference, so a car stuck for a moment does not read as minutes away.

Simulated with driver mistakes and slower cars in the way (300 approaches a case), "fifteen seconds" was right within 5 s in 70 to 96 % of cases with a class 17 % faster, and in 52 to 67 % with one 7 % faster (about 90 % within 10 s). When it is off, the car usually comes a little sooner. With classes 3 % apart, the car is right behind long before it passes, and nearly always only the last call is heard.

### 2. Faster class means a shorter reference lap

`CarClassEstLapTime` per class from `DriverInfo`: a class whose reference lap is shorter than the player's is faster. Class id order is not used — it is not guaranteed to be pace-ordered. In a single-class session nothing is ever faster, so the feature is silent without a setting.

### 3. The first call, the updates and the last call

- **The figure** is worked out when the line starts, for the moment it is heard, and rounded to five seconds, from 10 to 30. If the radio was busy and less than ten seconds would be left, the line is dropped.
- **First call:** once per approach. A car first seen with less than about 12 seconds left gets only the last call.
- **Update:** when the number of cars in between has gone down and stayed there for 1.5 seconds, only the number is said. When several are passed quickly, only the newest number is said, at least 3 seconds after the previous line started. A number that goes up again is not said, and the next update comes when it is lower than the last one spoken. "No cars in between now." is said only when ten seconds or more are left; otherwise the last call follows by itself.
- **Held up:** when the arrival has slipped by 8 seconds or more, at least 9 seconds after the previous line, at most twice. It names no number of cars. Past 30 seconds nothing is said, and the first call may come again when the car is back.
- An update and a held-up line are said only about a car whose first call was spoken to the end, so "Two cars." is never heard on its own.
- **Last call:** also when no first call was made, and never dependent on the sim's blue flag, which was not shown at all in Niklas's session. It is dropped when the spotter has already called a car alongside, or when the blue-flag callout was spoken in the last five seconds. A car arriving behind another faster one gets its own last call, unless one was spoken in the last five seconds.

### 4. Once per car, and groups

A car called is not called again until it has passed, or has been outside the window for a full lap. Faster cars each within 3 seconds of the one ahead are one group and get one first call.

Cars in between are all cars on the track between the player and the first faster car, whatever their class. Cars in the pit lane do not count.

### 5. What is spoken

Every figure and every number of cars is one whole phrase, and the two voices have their own words. The clips: 23 for the default voice, 29 for the short callouts voice. In the short voice's first call the number says "between", because "Faster car. Two cars." could mean two faster ones, and its last call is "Faster car, right with us." when no first call was heard. No class name: voices are recorded clips and class names are open-ended (#1117 decision 4 states the same limit for driver names).

### 6. Settings and log

`calloutEnabledFasterClassApproaching` (boolean, default true) and `fasterClassNoticeSeconds`, now the seconds before arrival: 10 to 30 in steps of 5, default 15. Both on the Race Engineer card.

Every call logs the car index, gap, trend, closing speed, estimated arrival, cars in between and followers, so a drive can be checked against it.

## Alternatives rejected

- **A generic "car behind" warning.** In a single-class race the car behind is a rival, and the gap engine already speaks about it with far better judgement.
- **Extending the blue-flag reminder (#463).** That loop starts at the flag, which not every session shows.
- **Saying the gap in seconds,** as the first version did, or adding "behind" to it: true, but a minute early between close classes.
- **A call without a figure.** Offered on 2026-12-26; Niklas chose the arrival.
- **Counting down every second from the window.** The spotter's job, and noise on the radio.

## Testing

Translator tests: faster-class classification from `CarClassEstLapTime`, the estimate for a car behind across the line, each call and its limits, the count of cars in between, a car held up, and a car first met close. Scenario tests: the figure at speak time, updates only after a spoken first call, the last call against the spotter and the blue flag, the opt-in. Harness: a button for each line. Manual: Niklas drives a multiclass session, and the logged arrivals are compared with when the car came.

## Out of scope

Class names, a full countdown, and the blue-flag callout itself.

## Affected artifacts

- `@iracedeck/sim-events-iracing` (the estimate, the count and the calls), `@iracedeck/event-bus` (the `traffic.fasterClassClosing` payload), `@iracedeck/audio-scenarios` (the scenarios), `@iracedeck/audio-assets` (the clips and both voices' scripts), `@iracedeck/settings` (two schema fields), the settings-window Race Engineer partial, the scenario harness.
- Website: Race Engineer page section; changelog entry.
- Rules: `race-engineer-callout-examples.md` gains the entry.
