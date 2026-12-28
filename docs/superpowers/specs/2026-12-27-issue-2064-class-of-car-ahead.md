# The class of a car you're catching

> **Issue:** [#2064](https://github.com/iracedeck/iracedeck/issues/2064) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **The class comparison is part of `road-cars` in `race-model`** (#2108, Work Item 3), and so is `RoadCar` with its new field.
2. **#1199 already leaves out a car of another class unless you are catching it.** So a car introduced as "Car ahead" before you began to catch it can only be of your own class, and the third case in decision 4 does not occur for a car of another class, except after a cut: a cut introduction can come back as "Car ahead" on a steady gap, and the class line may then follow once. What is left of decision 4 is a car without a rating, and one whose introduction is switched off.
3. **It writes the fact `class`** to the record of what was said (#2110), when the line plays. Its own rule stays once per approach.
4. **The trend is read again when a cut line comes back** (`readmit`).

## Sim boundary

**Sim-neutral, in `race-model`:** the class comparison and the trend, on each car's class and that class's reference lap. **In `audio-scenarios`:** which line is due and what was said. **iRacing-only, in `sim-events-iracing`:** reading the classes and their reference laps from the session info.

## Goal

When you're catching a car from another class in a race, the Race Engineer says whether it is slower or faster:

> "Slower car ahead, A license, safety rating two point four. iRating two point one K."
> "Faster car ahead."

This builds on #1199, which introduces the nearest car ahead once it is within two seconds. It is worked after #1199 has merged, and takes over its distance and its once-per-approach rule, whatever they are by then.

## Decisions

1. **The class is part of the introduction, not a second call.** "Slower car ahead" replaces "Car ahead". Two calls about one car within seconds would be noise.
2. **Slower and faster come from the classes' reference lap times,** the comparison `diff/road-cars.ts` already makes for #1119. If either is unknown, or they are equal, the car counts as neither, and the line stays "Car ahead".
3. **Only when you're catching it.** The gap's trend, already measured per car, must be shrinking. A trend not measured yet does not count. So a faster car that has just gone by, and is pulling away, is not called as a faster car ahead. The trend is read as the line is spoken, like the side.
4. **The class can also be said by itself.** "Slower car ahead." or "Faster car ahead." is spoken when no introduction will say it:
   - the car has no readable rating, such as an AI car;
   - the introduction for its rating is switched off;
   - the car was introduced as "Car ahead" before you began to catch it.
5. **Once per approach.** The class is remembered separately from the introduction, and only once a line saying it takes the radio. #1199 offers a close car again every five seconds, which is what gives the third case in decision 4 its chance.
6. **Its own switch,** `calloutEnabledClosingCarClassAhead`, on by default, under Closing Cars: "Slower or faster class ahead". Off, #1199's lines are exactly as they are without this.
7. **Same manners as #1199's readout:** races only, not under a caution, not on the first lap after a green, lowest priority, waits for the spotter and cuts nothing.
8. **Existing voice packs keep working.** `closingCar.side` keeps its meaning. The class is a new case, `closingCar.classAhead`, with the keys `slower`, `faster` and `none`. A pack that doesn't use it says "Car ahead" as before.

## Shape

- `RoadCar` gains the class comparison, `slower`, `same`, `faster` or null. `closingCar.entered` carries it, and the live read of the neighbors carries the trend.
- A third contract in `closing-car.ts`, `pit-crew.closing-car-class`, speaks the class by itself. Which line is due is decided in one function that all three contracts ask, so two of them never speak for one offer.

## Clips

Four per voice, in `driver-rating`. Niklas approves the texts and hears the clips before they are committed.

| Text | Used |
| --- | --- |
| "Slower car ahead," | before the license |
| "Faster car ahead," | before the license |
| "Slower car ahead." | by itself |
| "Faster car ahead." | by itself |

The versions with a comma are separate takes, because a sentence that ends sounds different from one that goes on.

## Rejected

- **Naming the class.** The voices are recorded clips, and iRacing's class names are open-ended.
- **An earlier call, with an arrival time,** as #1119 does for cars behind. The driver can see the car ahead, and those arrival times are themselves under discussion after the race of 2026-12-27.
- **Saying the class of every car ahead, caught or not.** After each faster car went by, it would be called again as "Faster car ahead".

## Out of scope

- Cars behind (#1119, #1199).
- Whether #1199 gives ratings for other classes when you aren't catching them.
- The briefing on the cars you're racing (#1117) and the introduction after a pass (#944).
- Practice and qualifying.

## Testing

- **Translator:** slower, faster and equal reference laps, and an unknown one; the comparison on a car ahead, and #1119's faster cars behind unchanged.
- **Lines:** each class with a plain and a low rating; an AI car; each switch off on its own; a car introduced before you began to catch it, whose class then follows once; a faster car that has just passed; a trend that turns while the line waits; a line that was cut and comes back; a pack without the new case.
- **Harness:** buttons for slower and faster, each with and without a rating.
- **By hand:** a multi-class race in which Niklas catches a slower class.
