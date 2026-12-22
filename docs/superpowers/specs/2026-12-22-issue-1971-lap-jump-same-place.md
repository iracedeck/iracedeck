> **Issue:** [#1971](https://github.com/iracedeck/iracedeck/issues/1971) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Jumping a lap and staying at the same place on track

## Problem

Next Lap and Previous Lap, and the dial's Lap mode, land about a second before the start/finish line. Someone comparing one corner over several laps has to find it again after every press.

## Decision

A **Landing** setting on the Next Lap and Previous Lap keys and on the dial's Lap mode: **Start of the lap** (the default, today's behaviour) or **Same place on track**.

### Finding the place

The lap record (`@iracedeck/replay-store`) holds the frame at which each car started each lap. For the car on camera, with the cursor in lap `n` and a jump to lap `m`:

1. The share of the lap done is `(cursor − start(n)) / (start(n+1) − start(n))`.
2. The target frame is `start(m)` plus the same share of `start(m+1) − start(m)`.
3. Where lap `n` or `m` has no recorded end, as with the last one, the elapsed frames since its start are used as they are, never past the end of the recording.

That is one jump, and it works in a saved replay and in the replay of a running session, because it reads only the record.

4. **In a saved replay the landing is then corrected.** There `CarIdxLapDistPct` is the replay's own (`replay-car-arrays.ts`), so the car's place on track is read before the jump and again after it, and the difference is closed with at most two short jumps. In the replay of a running session, away from the live point, that array reads the live cars, so step 2's landing stands.

**A run of presses keeps its first place.** While the replay is still where the last press put it, the next press uses the place first captured, so small errors do not add up.

### When it cannot be exact

- **No record for the lap:** the press lands at the start of the lap, as the key does today. iRacing's own lap search can go nowhere else.
- **A lap with a pit stop or a long incident:** the time spent standing still skews the share. A saved replay corrects it; in a running session's replay the landing is approximate, and the website says so.

Playback after the jump follows **Replay jump playback**, as for every other jump.

## Alternatives rejected

- **Two new modes.** They would repeat Next and Previous Lap in everything but the landing, with two more icons, and the dial would need a third mode.
- **Searching for the place on track by bisecting frames.** It needs the replay's own lap distance, so it cannot work in a running session's replay, and it takes seconds where one jump is enough.
- **The same number of seconds into the lap.** It drifts with lap time: early on a slow lap, late on a fast one.

## Out of scope

- Sessions and incidents, which have no place on track to keep.
- Recording lap distance during the session. The share of the lap is close enough, and the saved replay corrects the rest.
- Finding laps the record lacks (#1436).

## Testing

- Suite: the share across laps of different lengths; an open last lap; the end of the recording; no record; the correction, its limit of two jumps, and none in a running session's replay; a run of presses that does not drift; the default unchanged.
- By hand: pause a saved replay at a corner and step five laps on and five back, landing at that corner each time; the same in the replay of a running session, close to the corner on clean laps.
