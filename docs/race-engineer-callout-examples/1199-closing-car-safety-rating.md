# Closing car's rating: offered by the translator, remembered by the voice

A point-in-time worked precedent, indexed in `.claude/skills/callout/examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or the `callout` skill, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1199 (epic #1973, on the measurement of #1981). Specs: `docs/superpowers/specs/2026-09-21-issue-1199-closing-car-safety-rating.md` and `2026-12-22-issue-1973-cars-closing-on-you.md`. The nearest car on either side comes within two seconds in a race, and its driver's license, safety rating and iRating are read out once. After the first online race it also refined #1119: no arrival time is spoken, and a closing car a few seconds behind gets its first call whatever the estimate says. Seven patterns are worth copying.

*Later:* refined by `2064-class-of-car-ahead.md`.

**Offer until heard.** The translator cannot know whether a line was spoken, so `diffClosingCar` does not try: it offers the car again every five seconds while it stays near. The family drops an offer for a car already introduced at `where:`, and remembers the introduction only in the `speakGate`, last, when the line has the radio. A line lost to a switched-off opt-in, a caution or a full queue is therefore said a few seconds later. So is one the spotter cut that could not come back, because another car's line replaced it in the queue or a caution came out: the gate's `release` takes the introduction back. A car that was the nearest on neither side by then stays introduced.

**An id that is never reused needs no clearing.** What is remembered is the approach id per car, which the measurement never hands out twice. No session change, reconnect or replay has to reset the memory.

**Ask who the line is for.** A car of another class is only introduced ahead, while the player is catching it: about one behind, that it is coming is what matters, and the faster-class call says that. The event carries the class and the trend, and the gate asks again with the live side and trend, since the car may pass while the line waits. An earlier version compared notes between the two families about what had been spoken; the rule by class needs none of that.

**Weigh by what the other line can stand.** The warning weighs one less than an ordinary line, so a faster-class call, which waits four seconds at most and is made once, cuts it; the warning comes back.

**Read the side as it is spoken.** The line waits behind everything, so the car may have passed by then. The side var asks the live neighbours and resolves to nothing once the car is next to nobody, which drops the line. `undefined` (nobody can say, as in the harness) trusts the event; `null` (the player is not on the road) refuses.

**Judge by the exact value, not the figure spoken.** The warning starts below 1.95, between two spoken figures, so 1.97 and 1.92 both sound like "one point nine" and only the second is warned about. The safety rating is cut to one decimal and the iRating rounded to the nearest hundred.

**One take per figure.** Both ratings are whole phrases ("safety rating three point one.", "iRating four point four K."), not a word joined to digits (Niklas, 2026-12-25 and 2026-12-26): no join falls inside a phrase, and another language can put its words in its own order. A figure from a small closed scale is worth its fifty clips.

*Later:* #2164 changed the two distances: the call comes within four seconds, and an approach ends thirty seconds away, not ten, because a car that stayed around for a whole race was introduced again and again.
