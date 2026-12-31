# "Sam ahead." after a pass

> **Issue:** [#2239](https://github.com/iracedeck/iracedeck/issues/2239) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Measured at `78a087cf2`. It builds on #2230 (`2026-12-31-issue-2230-names-in-gap-calls.md`), which makes the name matching shared, and is built after it.

## Decisions

### 1. What it says

You gain a place on the track, hold it for three seconds, and the next car in your class is less than 3 seconds ahead:

| Call other drivers by | Name recorded | Not recorded | Number not readable either |
| --- | --- | --- | --- |
| First name | "Sam ahead." | "Car eighty-five ahead." | nothing |
| Car number | "Car eighty-five ahead." | "Car eighty-five ahead." | nothing |

It comes after "Nice pass." when that is said, and before "We're currently P six."

**For Niklas's approval, one new clip:** "ahead." in the default voice. It follows a name or a number. The short voice already has "ahead.", recorded after a gap. Niklas hears both words after a short name, a long name and a number on the listening page. If the short voice's one doesn't fit there, it gets a new recording too, and the old one stays for the briefing.

### 2. A callout of its own, on the event "Nice pass." uses

- `pit-crew.overtake-next-ahead` fires on `overtake.completed`, which already means a place held for three seconds, outside a caution and not in the pits. "Nice pass." is said for only about one pass in three, and this line for every one that qualifies, so it can't be a part of that line.
- It asks for the same clean moment as "Nice pass.": no car alongside, on the track, at speed, no incident in the last ten seconds, and the race not over. It is asked again as the line is spoken, since the line may have waited.
- `fromRetirement` says nothing. A place gained on a car in the pits is another event and never gets here. In the class lead nobody is ahead, so nothing is said.
- **Order:** it is queueable with a weight one above the background lines (`WEIGHT.CHATTER + 1`). So it waits for "Nice pass.", goes before the position, and gives way to anything that matters more. It is registered before the position readout, because when "Nice pass." isn't said, both reach an idle radio on the same event and the first one starts. A test holds that order. After a podium place there is no position line, so it is only "Nice pass …" and then this one.
- It has no `family`, or it would replace "Nice pass." while that is being said. It waits the usual 8 seconds at most. If it is cut, it is dropped (`dropWhenCut`), because it is only worth hearing right away.

### 3. Who is ahead is read when the line is spoken

The car is the one `getRacingClassNeighbors()` gives as ahead at that moment, and the gap is the live gap to that same car. So a car that is in the pits, off the track or crawling is never named, and if the order changed while the line waited, the right car is. With no readable gap, or a car a lap apart, nothing is said.

The event carries nothing new. The issue expected it to say who is ahead, but it would only be a second answer to a question the existing readers answer later and better.

**It is quiet on the first lap and on the lap after a caution.** The issue doesn't say this. `getRacingClassNeighbors()` answers nobody then, for the briefing's sake, and that fits here too: the field is still sorting itself out, and the next car changes every few seconds.

The 3 seconds is a constant, not a setting.

### 4. The same car at most once in 2 minutes

What was said about a car is kept in one record all families share (`said-about-car.ts`). It gets two new facts:

- **`isAhead`:** the driver was told who is ahead. Written by this line, and by the briefing and the gap calls when they are about the car ahead and say its name or number, which the line's own vars show (`briefing.who`, `gap.driverName`, `gap.carNumber`). "The car ahead" without either doesn't count. They write it together with the facts they write today, in one call, because a second call for the same line replaces the first.
- **`calledAhead`:** this line said it. Only this line writes it.

This line is not said when `isAhead` was written for that car in the last 2 minutes. A different car is named at once. What an unheard line wrote is taken back.

The sector call can name the car ahead too. It doesn't count: it isn't about who is ahead, and it writes nothing in the record today.

Two cars that swap places in front of you say nothing, because you haven't gained a place.

### 5. What waits after it

- **The briefing** on that car ahead waits 30 seconds after `calledAhead`, then says its ratings the first time, as today. The wait is part of the briefing's own test of whether a line is due. The car is offered again every five seconds, so nothing is lost. The other way round there is no wait: a briefing just before doesn't hold this line back unless it named the same car.
- **The gap calls** don't wait. "Sam is right in front of us." can only follow when the gap to the new car ahead was first clearly above the alert threshold and then fell below it, so it is news. "Sam is ahead, and we're catching." is too.

### 6. A switch of its own

`calloutEnabledOvertakeNextAhead`, **Car ahead after a pass**, on by default, beside **Gained position** under Race Engineer Callouts. Either works without the other. The help text of **Call other drivers by** names the line.

## Approaches weighed and rejected

- **Letting the briefing speak sooner after a pass:** it is a longer line that gives way to everything else, and its waits are there for good reasons.
- **Putting the words into the "Nice pass." script:** it would then be said only when "Nice pass." is, and couldn't be switched off alone.
- **Naming the car in the event's payload:** decision 3.
- **The gap in the line:** under 3 seconds you can see it, and #2240 drops it from the close calls for the same reason.
- **Speaking on the first lap:** it would need a second reader of who is ahead, to speak at the moment with the most changes and the least time to listen.
- **A setting for the 3 seconds or the 2 minutes:** nobody has asked for one.

## Voice packs

One new clip in the default voice, a script entry in both. The vars are `overtakeNextAhead.driverName` and `overtakeNextAhead.carNumber`, with the condition `overtakeNextAhead.hasDriverName`, as #2230 does it per family. The word is `briefing/who-ahead`, recorded after a name. The default voice gets one. The short voice's script uses its `briefing/number-ahead` if that fits, else it gets a `briefing/who-ahead` too. A pack without the entry says nothing there, and nothing else in it changes.

## Sim boundary

- **Sim-neutral, `@iracedeck/audio-scenarios`:** the callout, the two facts, the waits and the wording. `@iracedeck/callout-settings`, `@iracedeck/settings` and `@iracedeck/pi-components`: the switch.
- **iRacing's side:** nothing new. The event, the neighbours, the gap, the name and the number all have readers.

## Out of scope

- A line about the car behind after you lose a place.
- The car that is pulling away behind you after the pass (#942).
- The penalty flag calls (#2231) and the pace lines (#2251).

## Testing

**Unit tests**, in both voices where words are heard:

- a name, a number and neither; **Car number** chosen
- 2.9 and 3.1 seconds ahead; no readable gap; a car a lap apart
- "Nice pass." said and not said: the order of the three lines both times
- the car ahead changes while the line waits; it pits while the line waits
- the same car again after 119 and after 121 seconds; a different car at once; a cut line doesn't count
- a briefing and a gap call that named the car just before, and ones that said only "the car ahead"
- the briefing 29 and 31 seconds after the line, and the ratings in it; the threshold and trend calls at once
- an incident while the line waits
- two cars ahead swapping places, in the translator's tests too, since no event is published for it; taking the class lead; a place gained on a retired car; a caution; after the finish; the first lap
- each of the two switches off

**Scenario harness:** it answers "unknown" for the neighbours today, and this event names no car ahead. The harness gets one settable reading, a car and a gap, behind both the neighbours and the live gap. The shortcuts for this line set it, and every other shortcut starts by clearing it, so the briefing's keep working. The shortcuts: a pass with a close car, a distant car, a car with an unrecorded name, and two cars ahead swapping places. The last one can only show that the briefing keeps to its limits.

**By hand, Niklas:** the clip text above, the listening page, then one race.
