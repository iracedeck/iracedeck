> **Issue:** [#1972](https://github.com/iracedeck/iracedeck/issues/1972) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Cars by Position in the replay of a running session

## Problem

Scrubbed back in the replay of the session the driver is still in, iRacing's per-car arrays read the live field, not the frame on screen. #1448 therefore shows `P--` there and lets a turn do nothing (its decision 3). That is correct but reads as a broken dial.

This changes that one decision of `2026-10-18-issue-1448-replay-dial-camera-car-modes.md`; the rest of that spec stands, so it is not superseded.

## Decision

Where the arrays are not the replay's own, the race order comes from the **lap record**, which holds the frame at which every car started every lap.

- **The order at a frame.** For each car, take the last lap it had started by that frame in the race on screen. More laps ranks higher; on the same lap, the earlier start ranks higher. That is the order as each car last crossed the line. A pass since then shows when the cars next cross it.
- **Where it lives.** A pure function beside the lap record in `@iracedeck/replay-store`, exposed on the store's `laps`. `iracing-actions` already depends on that package, so there is no new edge. The dial hands the result to the same `computeRacePositionTarget` and `carNumberRawAtPosition`.
- **Which source is used.** The canonical order wherever `carArraysTrusted` says the arrays are what is on screen, unchanged; the record's order otherwise. `race-positions.md` gets this as a named exception, since every other position display must keep using the canonical order.
- **The box** shows the position and neighbours as it does elsewhere.

### When it still shows `P--`

The order is given only when the record can carry it:

- the session on screen is not a race: practice and qualifying rank by best lap, not by laps done;
- no car has a recorded start by that frame, as before the green or when the plugin started later;
- the frame falls in a hole in the record. The recorder stops while the driver watches a replay, so laps from that time are missing. A car whose recorded laps either side of the frame do not follow each other marks a hole, and so does a frame more than one long lap after the last start recorded for any car.

A wrong order would put the camera on the wrong car, so a hole gives `P--` for the whole field rather than a guess for one car.

**Accepted limit:** on the cool-down lap a car that drives on counts one more lap than one that parks, so the order just after the finish can differ from the result.

## Alternatives rejected

- **Ordering by place on track as well.** The replay's own lap distance is not available there, which is the whole problem.
- **Recording the full order every second.** Exact, but a new section in every session file for one dial mode.
- **Leaving `P--` and explaining it better.** The website already explains it, and it was still reported as a bug.

## Out of scope

- Practice and qualifying order.
- Track Order, which uses iRacing's own next and previous car and works already.
- Every other position display, and the Race Engineer.

## Testing

- Suite: laps and start order; a lapped car; a retired car holding its place; a frame before the first start; a hole for one car and for the field; a frame past the last start; practice; the switch between the two sources at the live point.
- By hand: in a race with AI cars, scrub back a few laps in the replay and turn the dial. The camera follows the order at that moment, which the replay's own standings confirm.
