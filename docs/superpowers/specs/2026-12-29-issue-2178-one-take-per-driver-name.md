# Race Engineer: one recording per driver name, and 501 more names

> **Issue:** [#2178](https://github.com/iracedeck/iracedeck/issues/2178) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

It builds on #1580 (the alias map) and #1117 (the briefing), and starts after #1117 has merged.

## What was tried

Niklas compared the ways of recording a name on 2026-12-29, with Niklas, Michelle and Brad, on clips that went through the release processing.

- Whole lines per name, as today: natural, but five clips per name.
- A separate take for inside a sentence ("We're catching Brad."): the name starts too hard. Text before and after, request ids and cutting the name out of a whole sentence made no real difference.
- **Chosen:** the name alone, recorded as "Brad,", always at the start of a sentence or after a short opener. The wording moves around the name instead of the recording.

## Decisions

### 1. One take per name, in the `names` group

- The `names` group is the only one the first-party voices record. Its text becomes "Brad," with the comma, as in the takes Niklas chose.
- The 129 names we have need no new recording: the `race-end-greeting` takes already say "Brad," and move to `names`.
- The first-party voices drop `session-start-greeting`, `race-start-greeting`, `race-end-greeting` and `position-overtake-come-on`.
- Per voice that is 630 name clips instead of 645, with 501 more names.
- Both first-party voices keep sharing the same takes: recorded once, copied to the other.
- The radio check and the Test button already play `names/<name>` and change only in the take they play.

### 2. The lines

The name is a clip of its own, spoken through one new variable, `driver.name`: the name the user picked, or "Driver" when none is picked.

| When | Full voice | Short callouts |
| --- | --- | --- |
| Practice starts | Ok, · **Brad,** · it's time to put in some practice laps. | the same |
| Race starts | Time to race. · **Brad,** · qualifying put us to · P5. | Time to race. · **Brad,** · qualifying result, · P5. |
| Race starts from pole | Time to race. · **Brad,** · we're starting from pole, well done. | Time to race. · **Brad,** · pole position. |
| Place lost | Come on... · **Brad,** · don't give up positions like that. | Come on... · **Brad,** · try to defend more. |
| Race ends | **Brad,** · well done, that's a win. | **Brad,** · P1! |

- New clips, eight in all: the three openers, recorded once for both voices, and the lines after the name that must now continue a sentence: qualifying, pole and place lost in the full voice, and pole and place lost in the short one. The short voice's "Qualifying result," is heard with them and recorded again only if it doesn't fit.
- The session start and race end lines after the name stay as they are.
- A voice that has not recorded the picked name skips "Ok," and "Come on..." together with the name. "Time to race." is said either way.
- The briefing's "We're catching <name>" becomes "<name> is ahead, and we're catching." Niklas approved that wording on 2026-12-29; #1117 carries it.

### 3. Voice packs made by others keep working

The four old variables (`sessionStart.greeting`, `raceStart.greeting`, `raceEnd.greeting`, `overtake.lost.comeOn`) and their clip groups stay in the format and behave as today. Their descriptions say that `driver.name` is the way to do it now. Nothing is removed, so no pack needs a new version. The first-party packs need the plugin version that brings `driver.name`, through `minPluginVersion`.

### 4. The 501 new names

- The list is the one Niklas went through on 2026-12-29: names met in his sessions, common names in the countries iRacing drivers come from, and Vinnie, Josh and Chet from Discord. It goes into the voice configs.
- All of them are selectable as Your Name.
- Niklas approves the list, not each take ("I'm not gonna listen to them"). 44 names have a pronunciation that is easy to get wrong; those are respelled in the clip's text where the plain spelling is likely to be read wrong. A name reported as wrong later is respelled and recorded again.

### 5. Which spelling is called what

Two lists, because being called by a close name is fine for another driver but not as your own name.

- **Sounds the same:** Aron for Aaron, Kristopher for Christopher, Zack for Zach. These join `DRIVER_NAME_ALIASES`. As today, such a spelling is a row of its own in Your Name and plays the clips of the name it sounds like.
- **Close enough:** Volodymyr as Vladimir, Dima as Dmitri, Tiago as Thiago, Tomi as Tommy, Stephane as Stefan. These go into a second map in the same module, used only when the engineer talks about another driver. They are never offered in Your Name.
- The order is the driver's own spelling, then the same-sounding name, then the close one, each only if the active voice has recorded it. With none, the engineer says "the car ahead" as now.
- The two maps follow the same rules (one step, no chains, sorted), and a spelling can't be in both.
- Which of the list's 211 extra spellings go where is decided by one question: would a person with that name accept it as their own?

Before matching, letters that are not an accented form of another letter are folded too: ø to o, ł to l, đ to d, ß to ss, æ to ae. Today Jørgen and Łukasz are never matched.

### Rejected

- **Two takes per name**, one for inside a sentence: twice the clips, and no version of it sounded right.
- **Recording each take in the context of its line:** the reworded lines work with the name recorded alone.
- **One list for both kinds of match:** Volodymyr would be offered in Your Name and then hear "Vladimir".
- **Skipping a name when both neighbors share it:** the line always says whether the car is ahead or behind.

## Sim boundary

All of it is sim-neutral: the names, both maps and the matching live in `callout-script` and `audio-scenarios`, and work on a plain first name. The iRacing translator only supplies the driver's first name, as it does since #1117.

## Out of scope

- Search and groups in the Your Name setting, which has an issue of its own and should ship in the same release.
- The generic names of #929 ("Boss", "Champ").
- Collecting names from users (#941).
- Marking a name's language: tried with Ville, no audible difference.
- Names in other alphabets, and calling a driver with a double first name by half of it.

## Testing

- Unit tests: `driver.name` resolves a spelling through the alias map and falls back to "Driver"; the four old variables behave as before on a pack that has their groups; the close list is used by the briefing and never appears in Your Name; the letters above fold; the order of the matches.
- `audio-assets`: every canonical name of both maps has a `names` clip in both voices, no spelling in either map has one, and the four old groups are gone from the first-party configs.
- The generator's dry run lists 501 names and the eight line clips before anything is recorded.
- A check of every new name clip for length, loudness and a cut-off end, since nobody listens to all of them.
- Niklas hears the eight line clips and the finished lines on a page, then in the harness: practice start, race start, race start from pole, place lost and race end, in both voices.
