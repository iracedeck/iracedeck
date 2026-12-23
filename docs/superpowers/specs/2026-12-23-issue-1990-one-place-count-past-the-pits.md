> **Issue:** [#1990](https://github.com/iracedeck/iracedeck/issues/1990) (also covers [#1942](https://github.com/iracedeck/iracedeck/issues/1942)) · **Supersedes:** decisions 2 and 3 of [#943's spec](2026-11-22-issue-943-pitted-car-gains.md), for crossings beside the pits · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# One place count, said past the pits

## Context

#943 says the places gained on pitted cars once, after the pit lane. It gets there with a running count: each gain or loss is held pending for 3 s, confirmed, given a cause from its own crossings, and added to or taken off an open burst. When a pending change is given back only in part, the whole of it is dropped, and the count no longer matches the order. The driver can hear "Don't give up positions like that" for a place he was never told about, a singular where two places were gained, or "gained a position" while net level.

Two repairs of the running count were built on #943 and reverted:

- a ledger of crossings netted through every reversal (f92e241d5) changed calls that had no reversal, and was not idempotent when a throw re-ran the tick (#1559);
- a partial hold (cb01e23ca) could count a returning car twice on the confirming tick, swallowed a racing pass by an unrelated car, and measured from the wrong position.

Both failed for the same reason: the count is a second record of something the canonical order already states. Niklas decided on 2026-12-23 to drop it for a simple rule: say nothing about places until the player is past the pits, then compare the position before with the position now and say the difference once.

## Decisions

### 1. A quiet window opens at the first pit crossing

A tick with a crossing whose cause is `pit` (`classifyCrossing`, unchanged), in either direction, opens the window. Nothing else opens it: a lap past the pits with no pitted car changing places with the player sounds exactly as today, and so does a real pass on the pit straight on such a lap.

The window records, once, on the tick it opens:

- the **settled position** before the crossing, overall and in class: the position the diff had settled on, never one still pending;
- the canonical order that goes with it.

A gain or loss still pending when the window opens is folded in, since it was never said: the settled position is the one from before it.

### 2. Inside the window nothing is said about places

No `overtake.completed`, no `overtake.lost` and no `position.pittedCarsPassed` is published while the window is open, whatever the cause of a crossing. The one thing recorded is which cars had a `pit` crossing, as a set. Adding to a set twice changes nothing, so a tick that runs again after a throw is harmless, and there is no count to repair.

### 3. The window closes past the pits, on a settled order

It keeps #943's closing rules:

- the player is outside the learned span from `approachStart` to `blendEnd`; without usable landmarks, `PIT_CYCLE_QUIET_MS` have passed since the last pit crossing;
- and the player's position has not changed for `OVERTAKE_HOLD_MS`, with the existing physical-gap rule;
- or `PIT_CYCLE_MAX_OPEN_MS` have passed since it opened, whatever else holds. The position compared is then the last settled one, and a change younger than the hold is judged afterwards as an ordinary one.

The line is still said promptly and corrected afterwards if need be (Niklas, 2026-12-07). A car that comes back past after the line is an ordinary loss.

### 4. At the close, one comparison decides one line

The settled position at the open is compared with the settled position at the close, in the detection space (class in a multi-class race).

| Net change | Who changed sides | What is published |
| --- | --- | --- |
| None | any | nothing |
| Gain | no car that raced past or was raced past | `position.pittedCarsPassed`, with `places` equal to the net gain |
| Gain | at least one racing car | one `overtake.completed` ("Nice pass" and the live position), as #943 does for a mixed gain |
| Loss | only cars with a `pit` crossing | nothing, as #943 decided for a car leaving the pits ahead of the player |
| Loss | at least one racing car | one `overtake.lost` |

"Who changed sides" is read by comparing the two orders, only for cars on the side of the net change: a car ahead at the open and behind at the close for a gain, and the reverse for a loss. A car is a pitted one when it is in the recorded set. A car that swapped several times and ended where it began is on neither list. A retired or frozen car rides along with a pitted gain, as today. The class screen, the pace car and unranked cars are left out as `detectCrossings` leaves them out.

`places` is derived from the two positions, so the count and the spoken position can never disagree.

### 5. The reference position always follows the close

When the window closes, the position later changes are measured from becomes the settled position at the close, whether or not a line was said. This is what removes #1942: a silent loss to a car leaving the pits no longer leaves the reference one place behind, so the next real pass is announced. The round-trip rule (#597) outside the window is otherwise unchanged.

### 6. What drops the window

The player on pit road or in their own stop (#1756), a caution, the time before the green, a session change and every reset drop the window silently, exactly where they drop #943's burst today. #1756 then owns the stop.

## Consequences

- A real pass made beside the pits while a pitted car also changes places is said once the player is past the pits, a little later than today. Niklas accepted that with the rule.
- `PIT_CYCLE_RECROSS_MS`, the burst's `places`, the pending crossing lists, the ceiling and floor boundaries and `roundTripBaseline` go away.
- `diffOvertakes`' returned crossings (#942's input) stay: the closing tick returns the cars that changed sides, with their causes.
- The event shapes do not change. The doc comments of the three events are updated.

## Alternatives rejected

- **Repair the running count again.** Two attempts failed, each in a new place.
- **Quiet beside the pits on every lap.** Simpler still, but it would delay every real pass on the pit straight, with no pitted car involved.
- **Say a net loss to cars leaving the pits.** "Don't give up positions like that" is wrong for a car the player could not have held off, which is why #943 made it silent.
- **Fix #1942 on its own.** Its fix adjusts the baseline this rule removes.

## Out of scope

- The player's own stop and its call (#1756).
- New clips or wording, a new setting, or a count in the line.
- Passes with no pitted car involved.
- Naming the car that was passed (#942).

## Testing

- Unit tests through the diff: the two-boxes case (one plural line, no loss line), its mirror (nothing said when net level), #1942's sequence, a racing pass inside the window, a racing loss inside the window, a car that swaps several times, a change pending when the window opens, the cap with a change still pending, both closing rules, and a multi-class race.
- Every changed tick run twice after a throw, the opening and the closing tick included, gives the same events as one run.
- #943's sweep through the real translator, both seeds, old code against new: every run with no pit crossing is identical, and in the rest every line's `places` equals the net change and no line says "gained" without one.
- By hand: an AI race in which the player stays out while others stop, driving past the pits at least twice. Each time at most one line, with the right position, and ordinary passes elsewhere as before.
