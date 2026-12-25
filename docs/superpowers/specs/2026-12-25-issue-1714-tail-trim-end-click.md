> **Issue:** [#1714](https://github.com/iracedeck/iracedeck/issues/1714) · **Related:** #1643, #1572, #934 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# The tail trim cuts a click at the very end of a clip

## The problem

`tailTrimFrames` (`packages/audio-assets/src/build/index.mjs`) takes the end of the last 10 ms window at or above −45 dBFS as the speech end and keeps 20 ms after it. Some `eleven_v4` takes end on a faint click, so the click counts as speech and the whole tail stays: a gap and a tick wherever the clip is joined to the next one.

## What the shipped clips show

Every source clip of both first-party voices was scanned on 2026-12-25 (9,878 clips, 10 ms RMS windows, the trim's own threshold). A **final run** is the last unbroken stretch of windows at or above the threshold.

| Final run | Clips | What it is |
| --- | --- | --- |
| At most 40 ms, ending in the clip's last 10 ms or the window before it, after at least 80 ms of quiet | 394 (205 Default, 189 Short callouts) | the click |
| At most 30 ms, after at least 50 ms of quiet, with about 200 ms of tail still to come | about 270 | a soft word ending, only just under and over the threshold (peaks around −45 to −42 dBFS) |

- The clicks are 10 ms long in 361 clips, 20 ms in 31 and 40 ms in 2 (`race-end-greeting/peter` in both voices). They peak between −45 and −21 dBFS. The quiet before them is mostly 100 to 340 ms, which is the gap the driver hears.
- 393 of the 394 touch the clip's last window; the other has one window after it (`default/readout-laps/7`).
- The groups with most of them are stitched ones: lap times, car numbers, corner names and the greetings.

So the issue's proposed test, a short run after about 50 ms of quiet, would also cut the roughly 270 soft endings. What tells the two apart is **where** the run sits: a click is at the very end of the file, and a word is always followed by its tail.

## Decisions

1. **A click is a final run that meets all four conditions:** it ends within one window of the clip's end; it lasts at most 40 ms; at least 80 ms below the threshold comes straight before it; and there is speech before that quiet. Anything else is speech, exactly as today.
2. **The click is cut with the tail, not faded.** The speech end becomes the end of the run before the click, and the clip keeps 20 ms after it. The cut falls in the quiet, so nothing is left to fade.
3. **At most one run is ignored.** The rule is applied once and never repeated, so it cannot walk backwards through a clip that is quiet by nature.
4. **The step still only removes audio.** A clip with no click gives the same frame count as today, leading silence is untouched, and a clip with no speech is left whole.
5. **The three numbers join `VOICE_TAIL_TRIM`** (`clickEndMs: 10`, `clickMaxMs: 40`, `clickMinQuietMs: 80`), so they are part of `PIPELINE_IDENTITY`. That re-encodes every clip once and marks both pack records stale, as any pipeline change does. The function's descriptor check covers them too: a missing one must throw, not compare as `NaN`.
6. **Both packs are re-packed with this change**, with a new version each. It should merge before the 3.12.0 issues that add clips (#934 among them), so those clips are heard on their review pages with the trim they ship with.
7. **Niklas hears it before it merges**, on a review page: every clip whose click is 20 ms or longer (33), a sample of the 10 ms ones from each affected group that includes names and numbers ending in a hard consonant, and at least six joined lines (a lap time, a car number, a corner name) before and after. A clip that loses a real consonant there changes the numbers above; it is never handled by a list of exceptions.

## Rejected

- **The issue's 50 ms rule without the end-of-file condition.** It cuts soft word endings (the table above).
- **A higher threshold.** The clicks reach −21 dBFS, louder than many real word endings.
- **Fading the click.** The gap before it, not only the tick, is what loosens the join.
- **Re-cutting the takes.** 394 approved takes, at a cost, for something the build can do exactly.

## Out of scope

- Clicks inside a clip or at its start.
- The roughly 270 soft endings, which keep their tails as today.
- `keepMs` and the threshold (#1643, Niklas's choice).

## Testing

- **Synthetic PCM, `tailTrimFrames`:** a clean tail is unchanged; a click of 10, 20 and 40 ms at the end after 80 ms or more of quiet is cut and 20 ms kept after the speech; the same click one window before the end is cut; a 50 ms run is kept; a click after 70 ms of quiet is kept; a soft run followed by 200 ms of tail is kept; a clip holding only a click is left whole; two clicks lose only the last; a stereo clip and a rate whose window is not a whole number of samples behave the same.
- **Over the committed clips:** the implementer repeats the scan with the real function and lists every changed clip with its length before and after in the PR. The count should be close to 394 with no clip getting longer; a clear difference is explained before the packs are built.
- **By hand (Niklas):** the review page in decision 7, then one lap-time line and one car-number line in the scenario harness.
