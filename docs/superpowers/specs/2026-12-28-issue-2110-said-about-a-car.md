# Remember what was said about a car

> **Issue:** [#2110](https://github.com/iracedeck/iracedeck/issues/2110) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Decisions

1. **One record in the callout catalog:** for each car, which facts the driver has been told, when, and what was said. The facts are `license` (with the safety rating), `irating` and `gap`. License and iRating are separate because a line can say one without the other. #2064 adds `class`, when something says it.
2. **It is written when the line plays**, in the contract's speak gate, and taken back when the line is dropped before the driver heard it. That is how the closing car callout already remembers its introductions. Taking back restores what the record held before, so an older entry is not lost. The family decides when, in its contract's `release`. `gap` is written only when the gap clips could be made.
3. **The record holds facts, and each family keeps its own rule.** "Said two minutes ago" is the record's answer. Whether that is too soon is the asking family's decision, so a rule can differ without a second memory.
4. **A changed fact counts as unsaid.** The record keeps the rating it told. When a team changes driver, the rating differs, and the new driver can be introduced.
5. **It is cleared on `session.changed` and on a new connection to the sim.** Nothing clears such a memory today: families outlive a session with what they remember, and car numbers mean other cars after it. The catalog has no event for a new connection, so the wiring that already sees one tells the record by name, as it does for the faster class approaches (`registerTrafficApproachTracking`). A pause or a look at the replay keeps the record.
6. **The closing car callout writes to it and keeps its own rule:** once per approach. That rule's own memory stays in `closing-car.ts`, and the record is written beside it. Nothing changes in what it says.
7. **The gap callouts write the car they named.** Their shared cooldown stays.
8. **The rating clips become a shared readout.** Turning a license, safety rating and iRating into clips moves out of `closing-car.ts` into a file any family can use. The script names of the closing car callout stay, since voice packs use them.

## Who asks

- **#1117:** whether this car's ratings were already said, so a later briefing says only the gap and its trend.
- **#2064:** whether its class was just said.

What counts as too soon in each is decided in their own specs.

## Sim boundary

The record is in `audio-scenarios`, knows a car by its index and imports no sim package. Ratings are iRacing's, carried in the neutral `DriverRating` type, and are absent for another sim.

## Rejected

- **Keeping it in the translator.** The translator does not know what was heard.
- **One cooldown for everything about a car.** "Caught the car ahead" is news even right after an introduction.
- **Moving every family's memory here.** The spotter, incidents and positions are not about one car's facts.

## Out of scope

- What #1117 and #2064 say and how often.
- Faster class calls, which are counted per call by the translator.

## Testing

- The record: written on play, taken back on a drop, an older entry back after a drop, kept when the family's `release` says the driver heard it, cleared by a new session and by a new connection, a changed rating counted as unsaid, no `gap` when its clips could not be made.
- The closing car and gap tests pass unchanged.
- By hand: none.
