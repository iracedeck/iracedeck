# The pit limiter reminder comes before other cars' pit calls

> **Issue:** [#2157](https://github.com/iracedeck/iracedeck/issues/2157) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

"Remember the pit limiter" opens the pit readback, which has the lowest priority there is. "The car ahead is pitting" has 65, so it always goes first, and the reminder can come five seconds into the pit entry. The later warnings have 50 and wait behind it too.

## Decisions

### 1. The reminder becomes a call of its own

`pit-crew.limiter-entry` plays on `pitLane.approaching`, in a car that has a pit limiter which is off. The readback keeps the lowest priority and no longer opens with the reminder. It waits until the reminder is done.

`pitLane.approaching` is published before the readback is asked for on the same tick, so the reminder is always first.

The readback is also read about five seconds into the formation before a race. It opens with the reminder there today, with no pit entry in sight. That goes away.

### 2. The priority of the limiter lines

| Call | Today | New |
| --- | --- | --- |
| `limiter-entry`, the reminder | part of the readback, 10 | 69, cuts in |
| `limiter-missing`, "The pit limiter is off" | 50, waits | 69, cuts in |
| `limiter-dropped`, "Your limiter dropped" | 50, dropped when the radio is busy with an equal or heavier line | 69, cuts in, and waits when it can't |
| `no-limiter-entry`, "Pit entry. Mind the limit." | as above | as above |
| `limiter-speeding` and `no-limiter-speeding` | as above | 69, cuts in, still never waits |
| `limiter-on-track`, "Your pit limiter is on" | 50, waits | the same |

69 is one below the flags (`WEIGHT.SAFETY - 1`). "Cuts in" is `interrupt: true`, which only cuts a line of a lower priority. All of them, the new one included, are in the family `limiter`, so a newer limiter line replaces an older one mid-sentence, as today.

- **Against other cars' pit calls (65), and all routine lines:** the limiter line stops them, also mid-sentence. There are one or two seconds between the pit entry and the pit-road line, and a pitting call with its follow-up takes four.
- **Against a flag (70):** a flag that comes during a limiter line waits for it to end, and is then said, as today. A limiter line that comes during a flag waits too, except a speeding warning, which is said again five seconds later. At an equal priority most flags would be dropped instead of waiting, since they aren't `queueable`.
- **Against the traffic warnings (85), the critical lines (100) and the spotter (120):** those that cut in today cut a limiter line too.
- **While a car is alongside:** the spotter holds back everything below 70. The limiter lines pass that hold (`passes: ["focus", "pit-exit"]`), as a flag does by its weight. A car alongside is common at a pit entry.
- **Against the caution's catch-up call (68):** a limiter line cuts it, and it follows its own rules after that.
- **Against the pit box count (30):** a limiter line cuts it. That happens only when the car is still without its limiter, or speeding, at its box. A penalty costs more than a missed count.

The two speeding lines aren't in the issue. They have the same problem: today a speeding warning is dropped when a pitting call is playing. They repeat every five seconds while you speed, so they don't need to wait.

### 3. What happens to the line that was cut

Its own rules, unchanged. "The leader is pitting" and "The car ahead is pitting" are not said again (`dropWhenCut`). The other pitting calls come back after the limiter line if they are still in time, and the readback goes on where it stopped.

### 4. Always checked when it is spoken

- `limiter-entry` and `limiter-dropped` get a `speakGate`: the car has a limiter and it is off. `limiter-entry` asks the pit readback's snapshot, as the reminder does today. For `limiter-dropped` the car is also still on pit road and not in its box, the check `limiter-missing` has.
- The gate is asked before a playing line is cut, so a limiter that is already on never costs another line.
- The three lines also ask again when they were cut and come back (`readmit`), and a line that was heard in full doesn't come back. Today a warning cut by the spotter returns unchecked. `no-limiter-entry` has nothing to check, but doesn't come back after it was heard in full either.
- `limiter-missing` and `limiter-dropped` still end when the car leaves pit road. The two entry reminders don't need it: they wait at most the usual eight seconds, and no pit road is driven in that. #2034 ends them when the car doesn't pit after all.
- The reminder and `limiter-missing` share a supersede group. When the later warning comes while the reminder still waits, only the warning is said.

A limiter switched on while the reminder is being spoken lets it finish. It is under two seconds long, and stopping it with "never mind" would take longer.

### 5. A switch of its own

`calloutEnabledLimiterEntry`, "Pit limiter reminder", in the pit limiter section, on by default. The same reminder for cars without a limiter already has its own ("Pit entry speed reminder").

Today the reminder goes away with "Pit entry readback". Someone who has that off will hear the reminder after the update. The changelog says so.

### 6. No new clips

Both voices' reminder is already a whole sentence with nothing recorded around it: "Remember the pit limiter." and "Limiter.". The clip `pit-readback/opener-entry-limiter` keeps its name and place, because a rename would break the packs that use it.

### 7. Voice packs

- Both first-party scripts get an entry for `pit-crew.limiter-entry`, and the readback loses its opening. An older plugin doesn't know the new entry and would lose the reminder, so both packs need plugin 3.14.0.
- `readback.limiterReminderDue` stays and keeps its meaning. A third-party pack made before this keeps its reminder where it is, as late as today. Its description in the pack reference says that a pack with the new entry leaves it out, or the reminder is heard twice.

## Rejected

- **Raising the whole readback.** A list of services would then cut the calls it should wait for.
- **Splitting the readback into two contracts on the same event.** It would keep the reminder in the formation before a race, and tie it to a readback that is also asked for on every change of the pit service.
- **Letting the pitting call finish.** The reminder would still come after the pit-road line.
- **The flags' own priority, 70.** A red or yellow flag that came during a limiter line would be dropped.
- **Holding the pitting calls back while the car approaches the pits.** #1994 and #1995 decide when those are worth saying.

## Affected artifacts

- `@iracedeck/audio-scenarios`: `pit-limiter.ts`, `no-limiter.ts`, `readback.ts`
- `@iracedeck/callout-settings`: the new switch
- `@iracedeck/audio-assets`: both scripts, pack versions and catalog entries
- `@iracedeck/scenario-harness`: the shortcuts, and `pit-approach-heard.test.ts`, which expects the reminder inside the readback
- Website: the Pit Crew page, the pack reference, a changelog fragment
- `docs/race-engineer-callout-examples/`

## Order of work

Before #2034, which ends the reminder when the car doesn't pit after all.

## Out of scope

- When a pit entry is recognised (#1728, #2066, #2227).
- Whether and how other cars' stops are called (#1994, #1995).
- Letting a line that is almost done finish (#1998). When that is built, a limiter line waits up to its limit like any other; it isn't one of the lines whose moment is exact.
- The limiter beep (#1272).

## Sim boundary

Neutral: the events, the priorities, the waiting and the switch, in `audio-scenarios` and `callout-settings`. No event or payload changes.

The new call reads whether the car has a limiter and whether it is on from the pit readback's snapshot, which is a neutral type in `event-bus`. It reads no telemetry, so another sim only fills the snapshot.

iRacing only, as today: the older limiter lines read the same two facts from telemetry in `pit-limiter.ts`. They move with #714.

## Testing

**Unit, over the real contracts and both scripts:**

- The logged stop from the issue with the limiter off: a line is playing and "The car ahead is pitting" waits; the reminder comes due 0.8 s later. It is heard first, then the pitting call, then the readback.
- The same with the pitting call already playing: it is cut, and not said again.
- The same with the limiter on: no reminder, and nothing is cut.
- The limiter switched on while the reminder waits behind a flag: silent. The same after the spotter cut it.
- `limiter-missing`, `limiter-dropped`, the two speeding lines and `no-limiter-entry` each cut a pitting call, and behave beside a flag as decision 2 says.
- A red flag and a local yellow that arrive during each limiter line are said after it.
- With a car alongside, the reminder is said at once.
- The later warning while the reminder waits: only the warning.
- The readback in the formation before a race has no reminder.
- Each switch turns off its own line only.
- A script without the new entry keeps the reminder in the readback and cuts nothing.

**Scenario harness:** two new shortcuts, the limiter off with a pitting call playing, and with one waiting.

**By hand (Niklas):** the two shortcuts, in both voices. In the sim, one stop with the limiter left off and one with it on in time.
