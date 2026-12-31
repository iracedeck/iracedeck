# Driver names in the penalty flag calls

> **Issue:** [#2231](https://github.com/iracedeck/iracedeck/issues/2231) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

Measured at `78a087cf2`. It builds on #2230 (`2026-12-31-issue-2230-names-in-gap-calls.md`) and is built after it. It changes one earlier decision: these calls name the car by number only (`2026-09-27-issue-1274-opponent-flags-nearby-class-car-number.md`).

## Decisions

### 1. The name takes the number's place

| Call other drivers by | Name recorded | Not recorded | Number not readable either |
| --- | --- | --- | --- |
| First name | the name | the car number | not said, as today |
| Car number | the car number | the car number | not said, as today |

| Flag | Shawn | Shawn (Short callouts) |
| --- | --- | --- |
| Slowdown, ahead | "Brad ahead has a slowdown penalty." | "Brad ahead has a slowdown." |
| Slowdown, behind | "Brad behind has a slowdown penalty." | "Brad behind has a slowdown." |
| Black, ahead | "Brad ahead has a black flag. They'll be serving a penalty." | "Brad ahead has a black flag." |
| Black, behind | "Brad behind has a black flag." | "Brad behind has a black flag." |
| Meatball, ahead | "Brad ahead has the meatball flag. Expect them to be slow." | "Brad ahead has the meatball." |
| Meatball, behind | "Brad behind has the meatball flag." | "Brad behind has the meatball." |
| Disqualified, ahead | "Brad ahead has been disqualified." | "Brad ahead is disqualified." |
| Disqualified, behind | "Brad behind has been disqualified." | "Brad behind is disqualified." |

With a number, every line stays word for word as it is. So does "Several cars around us have penalty flags."

### 2. The number is not said beside the name

The issue asks whether the number should follow, so that the car can be spotted. It shouldn't:

- The line says ahead or behind, and the car is within the Opponent flag range, 3 seconds by default.
- "Brad, car eighty-five, ahead has a black flag." is long for a line you hear while racing.
- Whoever knows the cars by number chooses **Car number**, which is what that setting is for.

"Ahead" can be up to three places ahead, so with a name you may not know which of three cars it is. The same is true of the number today unless you can read it.

### 3. No new recordings, unless one doesn't fit

The words after the number are clips of their own and make a sentence after a name too. They were recorded to follow a number, so Niklas hears all sixteen after a short and a long name on the listening page. One that doesn't fit is recorded again with the same words, under an address of its own that only the name's branch uses. As a second take of the old one it would be drawn after numbers too. The old one stays for the number.

### 4. How the script asks

As #2230 does it per family: a var `opponentFlag.driverName` and a condition `opponentFlag.hasDriverName`, both answered by one function. Each of the eight entries says the name if the condition holds, else `opponentFlag.carNumber` as today.

The name is read when the line is spoken, through `getDriverFirstName(carIdx)`, for the car in the event. The event doesn't change. The number still comes from the event.

A pack made for an earlier version keeps saying the number and is complete as it is.

### 5. What stays

Which cars, which flags, when, how often, the priority and the four switches.

The help text of **Call other drivers by** and the website lose the sentence that says these calls still use the number (#2230, decision 7), and name them among the calls that follow the setting.

## Approaches weighed and rejected

- **Name and number together:** decision 2.
- **The position instead**, "Brad in P seven has a black flag.": it says better which car it is, but needs new recordings for every line and drops "ahead" and "behind", which is what you act on.
- **The first name in the event:** the reader exists by then (#2230, decision 5).

## Voice packs

No new clips are planned, only script changes in both voices. The minimum plugin version is 3.14.0 from #2230.

## Sim boundary

- **Sim-neutral, `@iracedeck/audio-scenarios`:** all of it. `@iracedeck/settings` and `@iracedeck/pi-components`: only the help text.
- **iRacing's side:** nothing new. The reader comes with #2230.

## Out of scope

- The line about several cars, which names nobody.
- The caution and rolling start line-up calls, which keep the number.
- Which cars get a call (#1274).

## Testing

**Unit tests**, for the eight lines in both voices: a recorded name, a close match, a name that is not recorded, no name, a number that can't be read; **Car number** chosen; the line about several cars unchanged; a pack scripted for 3.13 speaks as before.

**Scenario harness:** the eight shortcuts with a recorded and an unrecorded name. They need cars that exist in the preset's session, because the name is read from there.

**By hand, Niklas:** the listening page. No race is needed, since nothing changes about when a call is made.
