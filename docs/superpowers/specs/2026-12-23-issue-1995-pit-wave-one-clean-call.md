# A pit wave in one clean call

> **Issue:** [#1995](https://github.com/iracedeck/iracedeck/issues/1995) · **Related:** #464, #622, #758, #1185, #1681, #1728, #1994, #1998 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **The gathering window is written in `race-model`,** in the decision half of `opponent-pit` (#2108, Work Item 4), and runs on session time.
2. **`cutReplay` is asked of the queue's drain, beside `heldBy`** (#2109). The drain asks first whether a hold is in the way and then whether the quiet moment is over. Time under a hold is not quiet time.
3. **A line asks again before it comes back.** The contracts that get `cutReplay` also get a `readmit`, which #1199 built: whether the car is still in the pits, the gap still true, the position still the one to report. Reading the number again is not enough, since the line itself may no longer be true. The leader and car-ahead pit lines lose their `dropWhenCut` (#1728), which excludes `cutReplay`, and their `readmit` also asks that you have not passed the car, which is why they had it. The other three pit lines have no gate today and get one that always admits, with a `readmit`.
4. **Order:** #2108's Work Item 4 and #2109 first, then #1998, then this.

## Sim boundary

**Sim-neutral, in `race-model`:** gathering a wave, its order of importance and the two lines per episode. **Sim-neutral, in `audio-scenarios`:** how a cut line comes back. **iRacing-only, in `sim-events-iracing`:** telling that a car is on its way into the pits and when that is confirmed, handed over as a value for each car.

## Context

A race log of 2026-12-23 shows two separate faults.

- **Restarts.** At 17:33:41 the "P17 is pitting" line was cut by the pit-exit traffic call after 1.0 s, came back from the top when that call ended, was cut by the merge call after 0.3 s, and came back once more. The number had changed to P18 in between. The pit lines have no family, so they never cut each other. The cuts come from lines that must win: the spotter (weight 120) and the pit-exit warnings (85). The fault is the immediate replay from the top, which the scheduler gives any queueable line that is not `resumable`.
- **A wave told car by car.** The summary starts at the third entry within 12 s, and the first two have been called by then. At 12:22:27 to 12:22:29 three cars entered within two seconds, and three lines followed.

## Decisions

### 1. The translator gathers a wave before it speaks

The first car that qualifies opens a gathering window in `diffOpponentPit`. It closes when **2 seconds** pass with no further qualifying entry and no qualifying car still in an unconfirmed approach (#1728's episode), and after **4 seconds** at the latest. Then the cars are announced together:

| Cars in the wave | Announced |
| --- | --- |
| 1 | that car, as today |
| 2 | both, one line each |
| 3 or more | the most important one, then `"others"` |

The order of importance is leader, car ahead, car behind, then the car two places away. Places are read when the window closes. A car that has gone back to the racing surface by then was never confirmed, so it is not in the wave.

This is where Niklas's idea of checking whether the cars really are entering the pit lane lands: #1728 gives the answer per car, and the window waits for it.

### 2. Two lines per episode

The 12 s episode stays. It has room for two lines. After a first window that used one, a later window in the same episode gets the second: one more car is called by itself, two or more are `"others"`. After two lines the episode is silent, apart from the leader, who is always called.

### 3. A car whose call is switched off is not in the wave

The leader and nearby opt-ins are handed to the diff, as the opponent-flag opt-in already is (`isOpponentFlagCalloutEnabled`). Otherwise a wave led by a switched-off leader would be spoken as "Other cars pitting as well" with nothing before it.

### 4. A cut pit line comes back once, after a quiet moment

A new contract field, `cutReplay: { quietMs: number }`, for a queueable line. When an interrupt cuts it, it is stashed as today, but:

- it is not taken from the queue until the bus has been idle for `quietMs`, and a line that takes the bus meanwhile starts that wait again; other waiting lines are not held up by it;
- it comes back once. A second cut drops it, logged as `cut twice`;
- it does not come back at all when the driver has heard most of it (approved by Niklas on 2026-12-23): more than half of the line's own clips by time, the radio frame not counted, and every number in it at least started. Logged as `mostly heard`. The number is the news in these lines, and in a position call it comes last, so half the time alone would drop it unheard. The lengths come from the audio layer (#1998). When one cannot be read, the line comes back.

The five opponent-pit contracts set 2000 ms, and so do the gap and position calls, which restart the same way (widened by Niklas on 2026-12-23): `gap-trend`, `gap-threshold`, `position-change`, `overtake-gained-position`, `overtake-lost-position` and `position-pit-visit`. Of the 19 cut lines in the maintainer's logs, 4 were pit lines and 9 were gap or position calls. `overtake-pitted-cars` keeps its `dropWhenCut`. Each line's own max wait (8 s from the first offer by default, 20 s for `position-pit-visit`) still applies, so a line that cannot find a quiet moment in that time is dropped as too old. `cutReplay` excludes `resumable` and `dropWhenCut`, checked at load time.

Replayed against the log, the P17 line starts at 17:33:41, is cut, waits through the merge call, and is said once more, whole, or dropped if its 8 s are up.

### 5. What does not change

The event and its payload, the five contracts and their weight, the clips, and the packs' scripts. A pack written for today's lines works unchanged.

## Rejected

- **One composed line per wave** ("the leader and the car ahead are pitting"). It needs new clips in every voice and a new line in every pack's script. Two lines at most gets the same calm without them.
- **Letting the pit line finish before the spotter speaks.** The spotter and the merge warning are about a collision in the next second.
- **`dropWhenCut`.** A line cut after 0.3 s has told the driver nothing, and a stop by the car ahead changes his race.
- **`resumable`.** It continues from the cut clip only when the expansion is unchanged, and the number is read live. The driver would also hear "is pitting" with no subject after a spotter call.
- **Giving the five contracts one family.** They would cut each other, which #622 avoided on purpose.
- **Changing the replay for every line.** The remaining lines have their own answers (`resumable`, `dropWhenCut`). Any of them can take the new field later.

## Order of work

After #1728 (3.12.0), which owns the confirm, and after #1998, which adds the clip lengths. #1994 changes the same diff; either can go first, and a car it leaves out never enters the wave.

## Out of scope

- Joining any two callouts into one radio message (#464).
- Letting a line that is almost done finish instead of cutting it (#1998).
- The calls that often follow a wave: places gained on pitted cars (#943, #1990) and gaps.
- Keeping the number a cut line first said. It stays a live read, as #622 decided.

## Testing

- Unit, `diffOpponentPit`: waves of one, two, three and five cars; the window extended by an open approach and stopped at 4 s; an approach that is not confirmed; a second window in the same episode; the leader arriving after two lines; each opt-in off; a session change or replay with a window open announces nothing.
- Unit, scheduler: a cut `cutReplay` line waits out the quiet time, the wait starts again when another line plays, other lines pass it, a second cut drops it, a line more than half said is dropped and one whose number is still to come is not, an unreadable length brings it back, the max wait holds, and the two excluded combinations are refused.
- Both logged sequences (12:22:27 and 17:33:41) as tests, asserting which lines start and how often.
- Scenario harness: a two-car wave, a four-car wave, and a pit line cut by "Car left".
- By hand (Niklas): a race with a pit window, listening for at most two lines per wave and no line started three times.
