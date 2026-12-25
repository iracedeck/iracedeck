> **Issue:** [#1883](https://github.com/iracedeck/iracedeck/issues/1883) · **Related:** #1814, #1933, #1980, #1108, #1122 · **Supersedes:** in `2026-11-28-issue-1814-usage-data.md` section 1, only the premise that a session row holds nothing about the driver · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# The session note says roughly how a race went: stops and incidents

## Context

Niklas chose on 2026-12-25 what the note gains, for races only: how many stops took fuel, how many changed tires, and roughly how many 1x, 2x and 4x incidents the driver had. #1814's section 1 is the privacy model this has to fit, and #1980 settled that such an addition is told and not asked about again.

## Decisions

### 1. One new object on the note, `raceEvents`

| Field | Values | Meaning |
| --- | --- | --- |
| `refuelStops` | `none`, `1`, `2`, `3+` | stops in which fuel went in |
| `tireStops` | `none`, `1`, `2`, `3+` | stops in which at least one tire was changed |
| `incidents1x`, `incidents2x`, `incidents4x` | `none`, `1-2`, `3+` | the driver's own incidents of that value |

- **`raceEvents` is `null` when the session is not a race**, and for a note made by a version before this one. The schema refuses anything but `null` on a session that is not a race.
- **Each of the five fields can be `null` on its own**, meaning the sim did not say. A stop field is `null` when any stop of the race lacked its reading. `null` never means `none`. It is there from the start because a closed value cannot be added later without another version.
- One stop that does both counts in both stop fields.
- **Every value is a closed enum, not a number.** Incidents are ranges; stops are exact up to two.

### 2. What this does to privacy

**The note alone.** #1814 took a session row to hold nothing about the driver. That is no longer true, and this spec replaces that premise. iRacing shows every driver's incident total in the race result, so in a small race a note (above all a clean one, `none` three times) can fit one driver. What it would then say about them is their own race: car, track, week, rough stops and incidents. It has no ID, so it leads to nothing else they did.

**The note beside the daily summary.** This is the one that matters, because the summary has an ID. The five fields have 432 combinations, and the summary counts callouts by name, the incident lines and pit lines among them. On a day with one race the two could be compared on all of them, where today a common match still leaves hundreds of notes. Repeated over days, that would rebuild the history of tracks and cars per install that #1814 exists to prevent.

**So the summary leaves those callouts out.** Every incident callout, and every callout that a pit stop triggers, is not counted at all, so the summary's shape does not change. Counting them as `other` would not do: nothing else normally lands there, so on a day with one race it would be their exact total. What stays is a loose hint, the presses on pit service keys, which the summary has always counted and which do not say whether a stop was made. The list is closed, lives beside the capture, and a test holds it to the registered catalog: a new contract triggered by an incident or a pit event fails until it is placed. The cost is that we no longer see how often those callouts are heard. Whether they are switched on still shows, since the settings report it.

### 3. The ranges are not a result

"What is never sent" lists results and positions. A race's outcome is not in these fields: no finishing position, no total, no laps, no lap times. #1980 named refuelling as an example of what the user's yes covers ("in general terms what happens in a session"), so `USAGE_DATA_SCOPE` stays 1. The Privacy page's sentence about results is kept and made precise rather than weakened.

### 4. Stops come from a new sim event, `pitStop.completed`

No event says what a stop did. The catalog gains `pitStop.completed { refuelled: boolean | null, tiresChanged: boolean | null }`, published once per trip through the pit lane, with `pitLane.exited`. `null` means the sim did not give the readings.

- **What counts as a stop:** the car drove in from the circuit (the shared rule in `diff/stall-visit.ts`, so never a garage start, a tow or a reset) and stood still in its box at some point. Driving through the box is not a stop; `tire-temps-stops-20261011` has one of 0.7 s. Leaving the box and coming back on the same trip is one stop.
- **`tiresChanged`**: a tire request that was set while the car was in the box was cleared while it was still there. The requests are followed through the whole visit, so tires asked for while stopped count. The two captures show both ways iRacing clears them: one by one as each is done, and all four together a second after the car stops. So the field means that tire service began. A driver who cancels tires while stopped reads as a change, which is rare and accepted. The `…TiresUsed` counters did not move in the capture (#1108), so they are not used.
- **`refuelled`**: the fuel level rose by at least 0.5 l while the car was in the box. The request flag cannot say this, because autofuel clears it as the stop begins (#474).
- **Accepted losses:** opening a replay during a stop clears what was gathered, a stop the car never drives out of is not published, and a stop with a driver change counts for neither driver.

The rule lives in a new `diff/pit-stop-summary.ts` with its own state slice, after `updateStallVisit`. The event is sim-neutral, so a second sim publishes the same fact its own way.

### 5. Incidents come from `incident.occurred`

The capture counts by `points` (1, 2 or 4) and ignores 0, a light contact that scores nothing, and any other value.

An off-track that ends in a car contact is announced twice, first as 1x and then as 4x, but it is one incident. `incident.occurred` therefore gains `replaces: number | null`: the points last announced for the same incident, or `null` for a new one. The translator knows this, because it already follows the chain that makes them one incident; it remembers what it announced and forgets it wherever the chain ends. The capture takes back exactly that value, and only when the last incident it saw itself, in this session, had that value. When the earlier step came before the user's yes, or before the plugin started, there is nothing to take back and only the new incident is counted. Stopping at zero would not be enough, since it could still remove a different incident that was counted. It must not work it out from `delta`, which describes iRacing's scoring steps and is wrong whenever an earlier step was not announced.

An incident whose type the sim never said is not counted, and neither is one on pit road, as for the callouts. On dirt a heavy car contact is worth 2, so it counts as 2x.

### 6. How it reaches the note

- **`UsageSim` gains two subscriptions**, `onIncident` and `onPitStop`, filled in `createUsageSim` from the bus, as `onSessionChanged` is. `SessionDescriptor` does not grow: it says what a session is, not what happened in it.
- **`SessionCapture` counts while a race session is open** and the user's yes stands. The counts sit on the open session as plain numbers, so they survive a crash with it, and `finishSession` turns them into ranges. An open session saved by 3.11.0 has none and reports `null`. Counting starts when the capture does, so a plugin started mid-race reports what it saw from there.
- **In a team race only this driver's own stops and incidents count:** the stops they drove into and out of, and their own incident count.

### 7. Version 2 of the note, and the Privacy page

- **`SessionReportV2Schema` and `UsageEnvelopeV2Schema` stand beside version 1**, which is not edited. The daily summary's shape does not change. The new client sends only version 2; a version 1 note still in its queue is lifted to version 2 with `raceEvents: null` when the usage file loads, before anything is packed, since a sent note is taken off the queue by identity. The file reads "last sent" in either version.
- **The erase request keeps version 1.** `USAGE_SCHEMA_VERSION` serves both today, so it is split in two. Raising it as it is would break **Delete my data**.
- **Going back to 3.11.0** loses queued version 2 notes, the open session and "last sent", and keeps the ID and the user's yes.
- **The endpoint accepts both.** The table gains five nullable string columns through `ALTER TABLE … ADD COLUMN IF NOT EXISTS`, and the view is created again so it shows them. Order: table, then endpoint, then the plugin release.
- **One `USAGE_DATA_ADDITIONS` entry for 3.12.0** names `sessionReports.raceEvents` and its five fields. Text: "For races, the session note says how many stops took fuel, how many changed tires, and roughly how many 1x, 2x and 4x incidents you had."
- **Privacy page:** the same line under "What has been added"; the new fields under "The session note"; the results sentence becomes "no finishing result, position, incident total, number of laps driven or lap time"; the paragraph on matching says that the summary leaves out incident and pit stop callouts, so that their numbers cannot be compared with a note; and the callouts line under "The daily summary" says the same.

## Rejected

- **Exact counts.** They make both comparisons in decision 2 far easier.
- **Keeping the incident and pit callouts on the summary, by name or as `other`.** Decision 2. By name, the two reports would carry nearly the same fingerprint; as `other`, their exact total.
- **One incident range for all values.** Niklas asked for the split, and an off-track and a car contact are different questions.
- **`incident.scored` as the source.** It has no severity.
- **Reading fuel and tires in `usage-data`.** That puts iRacing's fields into a package that must not know the sim.
- **Counting from the pit callouts.** They depend on the driver's opt-ins.
- **Practice and qualifying.** Niklas chose races only, where a stop is a decision.

## Out of scope

- Other events: penalties, damage, fast repairs, drive-throughs, cautions.
- Any callout or key using `pitStop.completed`.
- Anything new on the daily summary, which only says less than before.

## Testing

The change is reviewed at `xhigh`: it touches the event catalog, the report contract and the privacy promise.

- **Translator:** both fixtures replayed give one `pitStop.completed` per driven-in stop with the right `tiresChanged`, and none for the garage start or the tow. Cases for a fuel rise over and under 0.5 l, a stop with neither, tires asked for while stopped, leaving early with some tires done, driving through the box, leaving and re-entering it, a replay opened mid-stop, and missing readings.
- **`replaces`:** 1x to 4x; a first step whose type was never known, then a 4x (`null`); 2x to 4x where the count moved by 3 and then 1; and a new incident after the chain ends.
- **Capture, with a fake sim and clock:** ranges at every edge; an upgrade from 1x to 4x counts once; an upgrade whose 1x came before the capture counts one 4x and takes nothing back, and a later 1x still counts; incident and pit callouts change no count on the summary, `other` included; practice, qualifying and replay give `null`; a session change starts from zero; an old saved session loads; counts survive a restore; nothing is counted with usage data off.
- **Contract:** version 1 is accepted unchanged; version 2 refuses an unknown key, a number, a value outside the enums and race events on a practice session; a queued version 1 note is lifted and still removed once sent; an erase request still carries version 1; the test that keeps the two reports apart covers version 2.
- **Endpoint:** rows from both versions, the columns against the table, and the check for count columns still passing.
- **Additions and Privacy page:** `scripts/usage-data-additions.test.mjs`.
- **Harness:** `pitStop.completed` in `event-names.ts`.
- **By hand:** an AI race with one fuel-only stop, one stop with tires, an off-track and a wall hit, then **See exactly what's sent** shows `refuelStops` and `tireStops` as driven and the incident ranges matching iRacing's count.
- A changelog fragment, and `usage-data.md` and the package `CLAUDE.md` files updated in the same change.

## To confirm

- **The 0.5 l threshold and that `FuelLevel` rises during the stop:** no committed capture holds the fuel level through a stop. Record `FuelLevel`, `PitSvFlags`, `PlayerCarInPitStall` and `PlayerCarPitSvStatus` with `pnpm telemetry-watch` over one fuel stop, with and without autofuel, before the diff is written. An electric car reports its charge in the same field, so its threshold needs the same look.
