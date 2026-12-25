# Pit entries confirmed — an edge two behaviours share is a question, not an answer

A point-in-time worked precedent, indexed in `.claude/rules/race-engineer-callout-examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or `.claude/rules/race-engineer-callouts.md`, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #1728 (refines #622, #634, #650; extends #1756, #943). `pitLane.approaching` and `opponentPit.entered` fired on the first tick a car read `TrkLoc.AproachingPits`. At Oran Park the racing line runs through that zone, so the readback and the rivals' pit calls played on every lap. The zone edge is the same edge for a pitting car and a clipping one, so no guard on the edge itself (a cooldown, a dwell, a learned boundary) can tell them apart.

**Open an episode on the ambiguous edge, and publish on the evidence that settles it.** `diff/pit-approach-episode.ts` states the rule once, as a pure step function: confirmed by the car's pit-road flag, by 100 m driven in the zone, or by its stall; closed without a word back on the racing surface or on a tow into the pits; held while a remote car blinks out of the world. Two readers keep their own episodes, the player's diff and the pit-place tracker. Everything that followed the announcement (the cooldowns, the aggregation window, the classification against the order) follows the confirmation instead, and a closed episode touches none of it.

**Move every reader of the fact, not only the one that was heard.** The same clip opened #1756's pit-stop window and turned the player's pit-lane gate on. `playerInPitLane` therefore takes the unconfirmed state as a required parameter, so the compiler names each reader, and the tracker keeps an unconfirmed car on the circuit for all of its readers.

**A late fact has to reach decisions already pending on it.** Confirming later opened a gap: a car passed in the zone, before its entry was confirmed, would have been called a racing pass (#943). Such a crossing is marked `awaitingPitEntry`, and the change it belongs to stays pending until the entry settles (`OVERTAKE_PIT_ENTRY_WAIT_MS` at the most). The player's own unconfirmed approach holds the whole overtake diff for the same reason: a place lost while slowing in is the stop's.

**Bound every hold, and give every speed check slack.** An episode held without limit through `NotInWorld` calls a towed car's return to its stall an entry, since after enough seconds any distance reads as driven; one judged from tick to tick without slack drops a real entry over a repeated lap position.

Reach for this pattern when an edge is right most of the time and wrong wherever two behaviours share it: find the later evidence that separates them, and give up the time it costs.
