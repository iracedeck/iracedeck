# Closing car's rating: offered by the translator, remembered by the voice

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1199 (epic #1973, on the measurement of #1981). Specs: `docs/superpowers/specs/2026-09-21-issue-1199-closing-car-safety-rating.md` and `2026-12-22-issue-1973-cars-closing-on-you.md`. The nearest car on either side comes within two seconds in a race, and its driver's license, safety rating and iRating are read out once. Seven patterns are worth copying.

**Offer until heard.** The translator cannot know whether a line was spoken, so `diffClosingCar` does not try: it offers the car again every five seconds while it stays near. The family drops an offer for a car already introduced at `where:`, and remembers the introduction only in the `speakGate`, last, when the line has the radio. A line lost to a switched-off opt-in, a caution or a full queue is therefore said a few seconds later. So is one the spotter cut that could not come back, because another car's line replaced it in the queue or a caution came out: the gate's `release` takes the introduction back. A car that was the nearest on neither side by then stays introduced.

**An id that is never reused needs no clearing.** What is remembered is the approach id per car, which the measurement never hands out twice. No session change, reconnect or replay has to reset the memory.

**Two families, one introduction.** A car the faster-class call has announced, alone or in a group, gets no readout while it is behind. The rule reads what was spoken (`wasFasterClassCalled`), recorded in that family's own `speakGate`, and is asked both at the event and at speak time, since the other call can be made while this one waits.

**Weigh by what the other line can stand.** The warning weighs one less than an ordinary line, so a faster-class call, which waits four seconds at most and is made once, cuts it; the warning comes back.

**Read the side as it is spoken.** The line waits behind everything, so the car may have passed by then. The side var asks the live neighbours and resolves to nothing once the car is next to nobody, which drops the line. `undefined` (nobody can say, as in the harness) trusts the event; `null` (the player is not on the road) refuses.

**Cut a figure that has an edge, round one that has none.** The safety rating is cut to one decimal so that 2.49 never sounds like the 2.5 that needs no warning. The iRating is rounded to the nearest hundred.

**One take per figure.** Both ratings are whole phrases ("safety rating three point one.", "iRating four point four K."), not a word joined to digits (Niklas, 2026-12-25 and 2026-12-26): no join falls inside a phrase, and another language can put its words in its own order. A figure from a small closed scale is worth its fifty clips.
