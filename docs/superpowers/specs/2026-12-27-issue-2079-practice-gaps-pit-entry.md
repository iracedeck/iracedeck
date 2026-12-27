# Practice gaps that survive a clipped pit entry

> **Issue:** [#2079](https://github.com/iracedeck/iracedeck/issues/2079) · **Related:** #1515, #1728, #1926, #1981, #2066, #2067 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## The problem

Outside races, `diffTrackGaps` counts a car as pitting on any tick its surface reads `AproachingPits` or `InPitStall` (#1515 spec, decisions 2 and 3), and forgets its trace at once. Where the racing line clips the pit approach zone (#1728), that blanks the gap on an ordinary lap and restarts its trend. When the player clips it, both rows go blank.

This spec replaces that one reading. The rest of the #1515 spec stands.

## Decisions

### 1. The pit-place tracker decides who is in the pits

`diffTrackGaps` takes this tick's `CarPitPlaceTick` (`diff/car-pit-place.ts`) and treats a car as in the pits when its `current` place is `"pitLane"` or `"stall"`. The same test serves all three places that read the surface today: which cars are forgotten, which are skipped as neighbours, and whether the player is on the road.

The tracker already keeps a car on the `"circuit"` until its entry is confirmed: by the pit-road flag, by its stall, or by 100 m driven in the zone. So a clip changes nothing, and a real stop forgets the car on the tick it is confirmed.

A car leaving the pits reads `"pitLane"` until it is on the track again, as today, and its trace starts there. No sample bridges a pit stop.

### 2. An unconfirmed car is ordinary traffic

While its approach is open, a car keeps recording and stays a neighbour. A car that is really pitting therefore stays in the row for up to 100 m longer than today. It is still on the road beside you, and its gap is a true crossing time.

### 3. The tracker's view is handed on

The tracker runs in `handleOrderSteps`, which already runs before `diffTrackGaps` in every session type. That function returns the view beside the car progress it returns now. The tracker does not move, since its place beside its other readers is deliberate (#1926).

On a tick without a view (the first tick, a missing surface array, a step that threw), nothing is recorded or forgotten and both rows are blank for that tick, as on a tick without lap distances today. Falling back to the raw surface would throw a trace away on one bad tick.

### 4. What stays

The pace car, spectators, the 0.5 s absence grace, the garage and the lone sessions are handled as today. `road-cars.ts` keeps its own pit-road test, which decides where a trace may be used rather than who is remembered; outside races it gains from the unbroken traces, and its header note about this limitation goes.

## Sim boundary

Nothing new crosses it. The change stays inside `sim-events-iracing`, reads no new iRacing value, and `getTrackGaps()` keeps its shape. What counts as a pit entry stays in the one place that reads iRacing's surfaces, so the gaps read fewer raw iRacing values than before.

## Rejected

- **`CarIdxOnPitRoad` alone.** It covers only the road between the pit lines, so a car on the exit road would count as traffic, and the #1515 spec found it wrong in both directions. The tracker uses it only to confirm an entry.
- **A grace period for a car in the zone.** A second rule for a question the tracker answers, and a long zone would outlast it.
- **Keeping the trace but hiding the row in the zone.** The gap would still disappear once a lap, on a car that is right there.
- **Waiting for #2067's saved mark.** It says that a track is clipped, not whether this car is pitting.

## Accepted gaps

- A car that clips the zone for more than 100 m is counted as pitting, and starts over. Every reader of the tracker shares this.
- With the track length unknown, only the pit-road flag and the stall confirm an entry.

## Out of scope

- Race gaps, which use another measurement.
- When the player's pit readback is called (#2066, #2067).
- A gap while the player is in the pits.

## Testing

- **Unit (`track-gaps.test.ts`):** the car ahead, the car behind and the player each clip the zone and keep gap and trend; each really pits and is forgotten on confirmation, by the flag, by the stall and by distance; a car leaving the pits starts over at the track; a `NotInWorld` blink inside the zone; a tick without a view keeps the traces.
- **Translator:** a practice clip leaves `getTrackGaps()` answering on every tick; a faster-class approach outside a race keeps its id and gap through a clip; race ticks are unchanged.
- **Recording:** the Oran Park practice recording #2066 needs, replayed: no blank tick on a lap without a stop once the gap has been measured, and a blank on every stop.
- **By hand (Niklas):** in an Oran Park practice with other cars, the Gaps rows hold their value and color through the last corner.
