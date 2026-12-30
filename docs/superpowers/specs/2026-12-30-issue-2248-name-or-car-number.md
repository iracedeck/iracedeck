> **Issue:** [#2248](https://github.com/iracedeck/iracedeck/issues/2248) · **Supersedes:** decision 12 of [the #1117 spec](2026-09-04-issue-1117-neighbour-briefing.md) (the names checkbox) · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Race Engineer: other drivers by first name or by car number

## Decisions

### 1. One setting for every call about another driver

- **Call other drivers by**, a dropdown: **First name** (default, Niklas, 2026-12-30) and **Car number**.
- It sits right under **Your Name** on the Race Engineer card, not under Briefing, since #2230, #2231 and #2239 follow it too.
- Its help text says: First name is used when the voice has the name recorded. Until #2230 it also says that only the briefing uses names so far.
- The key is `raceEngineerCallDriversBy`, `"name"` or `"number"`. Anything else reads as `"name"`.
- `raceEngineerBriefingUseNames` and its checkbox are removed, without a migration: no release has carried them.

### 2. What the briefing says

| Setting | Name recorded | Name not recorded | Number not readable |
| --- | --- | --- | --- |
| First name | Chris is catching us. | Car behind is catching us. | not asked |
| Car number | Car eighty-five is catching us. | Car eighty-five is catching us. | Car behind is catching us. |

- The number goes where the name goes, in all the lines for ahead and behind, in both voices. The gap and the ratings after it don't change.
- With **First name**, a driver without a recorded name stays "car ahead" or "car behind", the wording Niklas approved for #1117. The number is not mixed in: whoever wants numbers chooses them.

### 3. One "who" for the scripts

- `briefing.name` and `briefing.hasName` become `briefing.who` and `briefing.hasWho`. `briefing.who` is the name's clip or the car number's, by the setting, and `briefing.hasWho` says that there is one. The scripts keep their two branches and only change the names in them.
- Both are answered by one function, so the branch and the clip can't disagree.
- `briefing.hasWho` is true for a number only when the voice has that number recorded. A voice pack without car numbers then says "Car behind" instead of nothing.
- The number is that of the car the briefing is about, read as the line is spoken, through the reader the gap calls use.
- No released voice pack knows the two old names, so nothing breaks.

### 4. The recordings

No new ones are planned. "Car eighty-five" followed by the rest of a sentence is how the penalty flag and sector comparison calls already work. Niklas listens to the joins on a page first, with a one, two and three digit number in both voices. A line that doesn't fit gets a new recording of its second half, never of the numbers.

## Rejected

- **A third choice, "car ahead" only.** It is what the checkbox gave when off. Nobody has asked for it, and the number says more.
- **Name and number together.** Longer lines, and the request is for one or the other.
- **The number as the fallback for a missing name in the briefing.** It would mix the two for most users. #2230 keeps its own fallback, since the gap calls say the number today.
- **Leaving the setting under Briefing until #2230.** It would move one release after it came.

## Sim boundary

All of it is sim-neutral, in `audio-scenarios`, `settings` and the scripts. The car number comes from the reader `race-engineer-wiring` already passes in (`getCarNumber`), which each sim fills. Nothing new is read from iRacing.

## Out of scope

- Names in the gap, sector comparison, fastest lap and penalty flag calls (#2230, #2231), and "Sam ahead." (#2239).
- The closing car and pitting calls, which say "car ahead" or "car behind".
- The caution and rolling start line-up calls, which always say the number.

## Testing

- **Unit:** the table above for both sides and both voices; a number with a leading zero; a number the voice doesn't have; a changed setting applies to the next line; an unknown stored value reads as First name.
- **Settings window:** the dropdown matches the settings schema, and the old checkbox is gone.
- **Scenario harness:** a briefing shortcut with a car number, heard in both voices.
- **By hand, Niklas:** the listening page, then the dropdown and one briefing with each choice.
