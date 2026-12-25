> **Issue:** [#1869](https://github.com/iracedeck/iracedeck/issues/1869) · **Related:** #474, #476, #758, #1138, #1681 · **Supersedes:** decision 6 of `2026-09-06-issue-474-auto-fuel-callout.md`, for the queue only · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# The autofuel line waits for the entry readback, and is dropped once it is no longer true

## The problem

On the pit approach iRacing can arm autofuel and wipe the driver's fuel request one tick after the entry readback was built, so the readback names fuel the stop will not take. The autofuel line that follows is the correction. It is often dropped: it is heavier than the readback, so it waits for it, but only for the default 8 s. The issue has the full account.

#474's decision 6 set `queueable: false` and read it as "drop if busy". Behind a lighter line the scheduler waits either way, so what bounds the line is `maxQueueWaitMs`, which that spec never set.

## How long the readback is

Measured on 2026-12-25 from the committed clips, after the tail trim, for the longest readback the scripts can compose (limiter, opener, fuel, one-corner-kept tires, fast repair, windshield), without the radio ticks:

| Voice | Longest entry readback |
| --- | --- |
| Default | about 12.1 s |
| Short callouts | about 7.5 s |

The switch settles about 0.3 s after the readback starts, so the line can need to wait about 12 s in Default. qa measured a real wait of 9,967 ms.

## Decisions

### 1. The four autofuel contracts wait as long as the readback may

`maxQueueWaitMs` becomes the readback's own 30 s, through the same `READBACK_MAX_QUEUE_WAIT_MS`, so the pair cannot drift apart. This is option (a) of the issue. Everything else about the schedule stays: `WEIGHT.NORMAL`, no `interrupt`, `queueable: false`, family `pit-service.fuel`.

### 2. A speak gate keeps the longer wait from ever speaking a stale line

The four contracts get a `speakGate`, asked when the line is about to play. The contracts are built by `buildAutoFuelContracts(deps)`, as `buildFuelLapsLeftContracts` does, since today's constant has no live reads. The gate admits only when both hold:

- **The plan is still the one the line states:** autofuel is on or off as the line says, and the fuel request is set or clear as the line says.
- **The car is not in its pit stall.**

The gate reads the readback's own live snapshot (`getReadbackSnapshot`), whose `fuel` gains `auto: boolean`: whether the sim will decide the fuel itself. It comes from the same predicate that arms the event (`isAutoFuelActive` in `diff/toggles.ts`), so the gate can never disagree with the event it is judging. The stall read is the existing `getPlayerInPitStall`, whose `null` reads as not in the stall. With no snapshot the gate refuses, as the readback itself says nothing without one.

This is why the line is not replayed once the stop is over: the stop uses autofuel up as it begins (#474's capture), so an "Auto fuel is on" line no longer matches, and "The plan is still to refuel" no longer matches once the request is served. "Auto fuel is off. We're not refueling" can still match after a stop, and is then still true of the next one.

### 3. When the car reaches its box first

The count-in cuts the readback, and both lines wait until it is done.

- **The car has stopped by then (the usual case).** The gate refuses the autofuel line. The readback resumes, and because its fuel changed it is read again from the top (#481's freshness rule), now with the right fuel.
- **The car is still rolling or has missed its box.** The autofuel line is the heavier one, so it plays first and the full, corrected readback follows. The fuel is said twice, and both times correctly.

**Accepted gap.** With the count-in off, or no known box position, nothing cuts the readback. On a pit road short enough for it to end after the car has stopped, the correction is refused and the driver has heard only the old fuel. Asking for a fresh readback there would talk over the stop in every such case, for a fuel plan the stop has already begun to carry out.

**Accepted gap: the line first, then the count-in.** When the readback ends just before the count-in starts, the autofuel line takes the radio, and the count-in numbers that fall inside it are dropped, as they are behind any ordinary line (#758). Usually that is the first three or four; at a pit limit of about 80 km/h it can be all six. Niklas chose this on 2026-12-25 over holding the line back: held until after the count-in, it would usually be refused in the stall and never heard.

### 4. Harness buttons set the state they announce

The four autofuel buttons publish the event over whatever telemetry the mock holds, and the gate would now silence them. Each sets the autofuel and fuel-request fields first, through the existing telemetry patch. The takeover replay already does.

## Rejected

- **(b) The autofuel line interrupts the readback.** It cuts the recap in the middle of a word, and the resume then repeats all of it, since the fuel changed: about 12 s more talk on pit entry.
- **(c) The readback leaves out fuel that the takeover clears.** The readback is built on the approach tick and the takeover lands one tick later. Holding every readback back to see whether one comes would delay it for every driver on every stop.
- **(d) A shared family or supersede group.** Either one makes the autofuel line replace the recap, tires and all.
- **A longer wait with no gate.** 30 s is long enough for a short stop to be over.
- **`endsOn` a stop event.** It would also cut a line already being spoken, and its "never mind" would leave the driver unsure of the fuel.

## Out of scope

- The twenty-four toggle confirmations, which keep the 8 s wait. A press on the approach is the driver's own and needs no correction.
- What the autofuel lines say, their opt-in, and staying silent from pit road onward (#474).
- The readback's length or order.

## Testing

- **Scheduler, over the real contracts:** an autofuel fire during a 12 s readback plays after it; during a 5 s one as today; with the plan changed while it waits it is dropped; with the car in its stall it is dropped; with a stop over inside the 30 s an "on" line is dropped; with no snapshot it is dropped.
- **Count-in first, car stopped:** the readback is cut, the autofuel line is refused, and the resumed readback names the new fuel.
- **Count-in first, car still rolling:** the autofuel line plays, then the corrected readback.
- **Snapshot:** `fuel.auto` follows the sim's armed flag, and reads false for a car without autofuel.
- **Translator to engine:** the takeover sequence from the capture's timing (`telemetry-watch-20260919-193233-855`), with every service queued, plays readback then autofuel line in the Default voice.
- **Harness, by hand:** the takeover replay with tires, fast repair and windshield queued, in both voices, then each of the four autofuel buttons.
- A Bug Fixes changelog fragment, and an entry in `docs/race-engineer-callout-examples/` for a non-queueable line that waits behind a long one.

## To confirm

- `fuel.auto` flips off as the stop begins in every car with autofuel. #474's capture shows it for one car.
