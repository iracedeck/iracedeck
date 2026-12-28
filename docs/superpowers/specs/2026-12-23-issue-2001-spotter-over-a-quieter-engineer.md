# The spotter talks over a quieter engineer

> **Issue:** [#2001](https://github.com/iracedeck/iracedeck/issues/2001) · **Related:** #867, #1642, #1644, #1996, #1998, #1999 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **The spotter's bus counts as speech** in the one place that says so (#2109). Without that, usage data, which counts a callout as heard on the voice bus alone, would lose every spotter call.
2. **Decision 6 is a hold** on the voice bus while a spotter clip plays, with a floor one above the clip's weight, so that only a heavier line starts.
3. **Holds are per bus.** `stopAll` clears both lists. On a pause each kind does what it states: the spotter's focus floor stays, as today, and the hold for a clip's length ends, because the clip is cut.
4. **Order:** last of the six that build on #2109.

## Sim boundary

None: buses, gains and channels are in `audio-service` and `audio-scenarios`, with no sim in them.

## Context

The spotter made 16 of the 19 cuts of a queueable line in the maintainer's logs up to 2026-12-23. #1642 gives the Spotter role its own voice but keeps one voice bus: "they never talk over each other". This changes that for one kind of call, once the two voices differ. Two different speakers can be followed at the same time when one is in the background; the same speaker twice cannot. Niklas approved it on 2026-12-23.

## Decisions

1. **Only `spotter-call` and `spotter-info` talk over the engineer**: car left and right, three wide, still there, clear. They are one short clip without a radio frame. The Spotter role's other lines (flags, cautions, pit guidance) are longer, and keep today's scheduling.
2. **It applies when the setting is on and the two roles resolve to different voices.** The setting is `raceEngineerSpotterTalksOver`, "Spotter talks over the engineer", default on. Otherwise #1998's rules hold unchanged. Both are read when a call is due, so a change of voice needs no restart.
3. **Different voice ids count as different speakers.** Shawn and Shawn (Short callouts) are the same speaker under two ids, and nothing in a pack says so. A user who pairs them can turn the setting off, and the control's help text says it is meant for two different speakers.
4. **A bus and a channel of their own**: `AudioBus.Spotter` and `AudioChannel.Spotter`, the mixer's seventh channel. The bus always gets the same volume as the voice bus: there is no new slider. The two contracts are sent to it only while decision 2 holds.
5. **The engineer is lowered, not paused.** `audio-service` gets a gain per bus on top of its volume, so moving a slider meanwhile does not undo it, and a clip that starts meanwhile starts lowered. It covers the voice bus and the background bus, whose radio ambience and ticks belong to the engineer's line. It falls by 12 dB over about 80 ms and returns over about 250 ms after the spotter's clip. The three values are constants, tuned with Niklas by ear.
6. **The engineer does not start a new line under the spotter.** The spotter's focus floor on the voice bus stays as it is, so a running line goes on, lowered, and the next one waits until the cars have gone. While a spotter clip plays, "Clear" included, a line on the voice bus starts only if it weighs more than that clip; it then starts lowered, and does not cut the spotter as it would today.
7. **Everything that silences the engineer silences the spotter's bus too**: a pause, leaving the live view, a session change, the engineer switched off, a device change. Each also ends the lowering. #1996's quiet window leaves the spotter alone, as it does today.
8. **The neighbours.** With this on, #1998 never makes a spotter call wait, and #1999's hold for a car about to come alongside is not taken, since nothing would be cut.

## Rejected

- **Talking over with one voice for both.** The same speaker says two things at once.
- **A slider for how much quieter.** One good value is easier to live with; it can come if someone asks.
- **Pausing the engineer and going on afterwards.** A sentence with a two-second hole is harder to follow than a quiet one, and its news gets older.
- **All Spotter-role lines.** A caution line of several seconds would hide the engineer's sentence completely.
- **Off by default.** It does nothing until the user picks a second voice, which is when it is wanted.

## Out of scope

- A volume of its own for the Spotter.
- Telling from a pack whether two voices are the same speaker.
- The first-party Spotter voice (#1644).

## Testing

- Unit, audio service: the gain together with a volume change, with a clip that starts lowered, and its end; the mock and the fake know the new channel.
- Unit, scheduler: a spotter call beside a running line, which is neither cut nor stashed; the floor still holding the next line; decision 6 for a lighter and a heavier line; each edge of decision 7 leaves the gain at normal.
- Unit, decision 2: the same voice, "Same as Race Engineer", the setting off, a voice changed mid-session.
- Settings: default on, a stored `"false"` read as off, `usageMeta`.
- The real addon, by the `qa` agent with `IRACEDECK_REAL_NATIVE=1`: seven channels, two of them speaking at once.
- Scenario harness: two voices, a long engineer line, and "Car left" and "Clear" buttons.
- By hand (Niklas), with two different speakers: whether both can be followed, how much quieter the engineer should be, and whether a long battle is tiring.
