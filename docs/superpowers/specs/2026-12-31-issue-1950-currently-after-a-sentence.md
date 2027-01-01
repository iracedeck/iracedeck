# "We're currently" after a finished sentence

> **Issue:** [#1950](https://github.com/iracedeck/iracedeck/issues/1950) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

`position-intro-worse/currently`, "We're currently", was recorded as the start of a call. After a line that ends a sentence, such as "We lost a position during the pit.", it sounds as if a new call begins.

## Decisions

### 1. One second take per voice

A new clip, `position-intro-worse/currently-after`, for use after a sentence. The existing one stays as it is for the places where it opens the call.

| Voice | Text | Recorded to follow |
| --- | --- | --- |
| `default` | We're currently | `position-pit-visit/lost-a-position-01`, "We lost a position during the pit." |
| `shawn` | We're currently | `position-pit-visit/lost-a-position-01`, "Lost a place in the pits." |

The words don't change, only how they are said. One take serves every sentence before it: where the line before varies, the house rule is to record against one fixed example. The pit line is the most neutral of them, and the one the problem was found on.

### 2. Where it is used

| Call | The sentence before it |
| --- | --- |
| `position-change`, a lap that didn't count | "That lap didn't count." |
| `position-pit-visit` | places lost or gained in the pits, and #2027's new line |
| `overtake-pitted-cars` | "We gained a position by passing a pitted car." |
| `race-start-review` | every grade that is followed by the position |

These keep today's clip, since nothing is said before it: `caution-position`, `position-change` after a lap that counts, and the two `overtake-…-position` readouts.

### 3. The clips around it aren't recorded again

The lines before it name today's clip as the one that follows (`next_request_ids`), and Shawn's position numbers were recorded after it. Changing either would record approved clips again for a difference nobody has heard. If one of these joins sounds wrong on the review page, only that clip gets a new take.

### 4. Voice packs

The change is in the two first-party scripts and needs nothing new from the plugin. Third-party packs are untouched. It ships in the same pack version as #2027, which adds one more sentence to the list.

## Rejected

- **One joined clip per sentence, "We lost a position during the pit. We're currently".** It removes a join, but takes about a dozen clips per voice, and every new sentence would need another.
- **Recording today's clip to follow a sentence.** It would then sound wrong where it opens the call.
- **"And we're currently", or other words.** They only hide the join, and the start review would say them after every start.
- **A pause between the two.** The sentence already ends. A longer gap makes the second half more like a new call.

## Affected artifacts

- `@iracedeck/audio-assets`: one clip and four script entries per voice, the packs and their records
- `@iracedeck/audio-scenarios`: the lists of clips the four calls use, and their tests
- The generated pack reference on the website, and a changelog fragment, since both voices sound different

## Out of scope

- The wording of any line.
- "That puts us to", which always opens its call.

## Sim boundary

None: clips and scripts only, with no sim in them.

## Testing

- **Unit:** in both voices, each of the four calls plays the new take after its sentence, and the calls in decision 2's second list play today's.
- **Dry run of the generator:** exactly one new clip per voice, and no other recorded again.
- **Review page (Niklas):** the new take in both voices, after each sentence it can follow and before a position, beside today's version.
- **Scenario harness:** the existing buttons for the four calls play the new take.
