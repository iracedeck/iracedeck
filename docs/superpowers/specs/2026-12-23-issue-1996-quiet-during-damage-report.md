# The Race Engineer stays quiet during a Damage Report

> **Issue:** [#1996](https://github.com/iracedeck/iracedeck/issues/1996) · **Related:** #652, #867, #1185, #1642, #1698, #1759, #1997 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **The quiet window is a hold** (#2109), of the kind `quiet`, with a floor no weight clears. `openQuietWindow` puts it on the bus, a timer takes it off, and a second press starts the timer again.
2. **The spotter's two contracts pass it** with `passes: ["quiet"]`. The field `playsInQuietWindow` is not built. Key-press clips and the preview are held by the same function.
3. **What clears it:** a session change, a pause and `stopAll`, which the kind states.
4. **The first reason under *Rejected* is out of date.** The bus takes several holds now. The second still stands: a weight can't express the exception for "Clear".

## Sim boundary

Neutral: the hold is in `audio-scenarios`, the setting in `settings`. **iRacing-only:** the Damage Report key, in `iracing-actions`.

## Context

Damage Report is a key binding: iRaceDeck presses it and iRacing's own spotter talks. iRacing does not tell us when that speech starts or ends, so the Race Engineer talks over it. Niklas asked for 5 seconds of quiet, with spotter calls the exception, and leaned toward the settings window over a per-key option.

## Decisions

1. **A quiet window in the scheduler**, beside the focus floor and separate from it: `openQuietWindow(bus, ms)`. While it is open, only a contract that sets `playsInQuietWindow` plays. Everything else is queued when `queueable` and dropped when not, exactly as below a focus floor. When the time is up, the bus drains its queue as usual.
2. **Only the spotter's two contracts set the field**, `pit-crew.spotter-call` and `pit-crew.spotter-info`: car left and right, three wide, still there, clear. Flags and pit-exit warnings wait. That is what "except spotter calls" means here, and is narrower than the Spotter voice role of #1642, which also covers yellows and blue flags.
3. **Opening it cuts the line that is playing**, unless it is a spotter line. A queueable line is stashed and comes back after the window by the ordinary rules. Queued lines keep their due time, so the 8 s default wait covers the 5 s, and a line that has become too old is dropped.
4. **A key acknowledgment is not played, and a Session Info readout waits.** Both are the engineer talking.
5. **The window is 5 seconds from the press**, a constant. A second press starts it again. The end is a timer, not something read from the sim.
6. **It ends early** with a session change, a pause, and the Race Engineer being switched off, which clear the bus today.
7. **AI Spotter Controls opens it** after a Damage Report press that `tapBinding` reports as sent. An unsent press opens nothing. One helper in `iracing-actions/src/audio/` holds the rule (setting on, engine ready), so #1997 uses the same one.
8. **One global setting**, `raceEngineerQuietOnDamageReport`, default on, as new Race Engineer behavior is. It sits in the settings window's Race Engineer card as a checkbox, "Quiet during Damage Report". Global rather than per key, because the overlap is the same whichever key was pressed.

Radar ticks, the pit-speeding cue and the other sound effects are not on the voice bus and are not affected.

## Rejected

- **Raising the focus floor.** The bus has one floor with one owner, and the spotter takes and releases it whenever a car is alongside, which would end the quiet. A weight cannot express the exception either: "Clear" weighs 70, less than the flags that must wait.
- **Muting the voice bus.** The spotter plays on it, and lines would be used up unheard.
- **A per-key option.** Two Damage Report keys could disagree, and #1997 has no key.
- **A setting for the length.** Nobody has asked for it.

## Out of scope

- The other reports iRacing's spotter reads out, Weather Report among them. The window makes that a small step later.
- A Damage Report pressed on the keyboard or wheel. iRaceDeck does not see it.
- Knowing when iRacing's spotter has finished.

## Testing

- Unit, scheduler: a playing engineer line is cut and returns; a spotter line in play is not cut; both spotter contracts pass; a flag waits; a non-queueable line is dropped; a queued line past its max wait is dropped; a second opening extends the window; a spotter focus floor taken and released inside it does not end it; session change, pause and switch-off end it.
- Unit, action: sent and unsent press, setting off, the other modes, engine not ready.
- Settings: default on, a stored `"false"` string read as off, `usageMeta` present.
- Scenario harness: a button that opens the window, to fire a flag and a "Car left" into it.
- By hand (Niklas): press Damage Report while the engineer is talking, and with a car alongside; listen for overlap, and whether 5 s covers iRacing's report.
