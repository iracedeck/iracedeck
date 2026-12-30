# Race Engineer: 71 more common first names

> **Issue:** [#2246](https://github.com/iracedeck/iracedeck/issues/2246) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

It adds names the way [#2178's spec](2026-12-29-issue-2178-one-take-per-driver-name.md) decided: one take per name, "Brad,", recorded for the full voice and copied to Short callouts. Nothing in that design changes.

## Which names

- First names of men born 1976 to 1996, since most users are thought to be 30 to 50 years old.
- From the USA, central and southern Europe, Finland and Sweden, as Niklas chose on 2026-12-30.
- A country with more iRacing drivers gets more names: 300 checked for the USA, 50 for Germany and Spain, down to 15 for Finland. The driver counts come from a fan wiki, since the usage data has no country.
- The US ranking is exact (birth records). The European ones are published at the top and filled in from general knowledge below it.

Of the 615 entries checked, all but the ones below were already covered. The issue lists every name: 71 to record, 16 spellings that sound like a name we have, and 3 close ones.

## Decisions

1. **Niklas approved the list, not the takes** ("no need to listen to the names. I trust ElevenLabs on this"). Every clip is measured for length, loudness and a cut-off end. A name reported as wrong later is respelled and recorded again.
2. **A name an English voice would read wrong is respelled in its clip's text**, as in #2178: "Martijn" as "Marteyn,", "Wouter" as "Vowter,". The name in the list keeps its real spelling.
3. **Where two countries share a spelling, the more common owner decides.** Angel and Jaime are said the Spanish way, Joan the Catalan way, and Simone, Michele and Gabriele as the Italian men's names.
4. **Spellings go in #2178's two lists by its question:** would a person with that name accept it as their own? Markus as Marcus yes, so it is offered in Your Name. Fredrik as Frederik, Frédéric as Frederick and Adrien as Adrian are only close, so they are used for other drivers alone.
5. **The packs stay at 2.1.0**, which is unreleased, and are packed again.

### Rejected

- **20 names for every country:** it would give Finland as much weight as the USA, which has about 50 times the drivers.
- **More than 300 US names:** below that a name reaches fewer than about 400 drivers by the wiki's count.
- **Women's names from the same countries:** the list is meant to reach the most users first.

## Sim boundary

All sim-neutral: names and spellings are data in `audio-assets` and `callout-script`. No translator changes.

## Out of scope

- Names from other countries, and collecting names from users (#941).
- Any change to how a name is matched or to the lines that say it.

## Testing

- The existing tests hold the lists together: every name a spelling points at has a clip in both voices, no spelling has a clip of its own, and none is in both lists.
- The generator's dry run lists exactly 71 new clips before anything is recorded, and none for Short callouts afterwards.
- A check of all 71 clips for length, loudness and a cut-off end.
- No hand test, by Niklas's decision.
