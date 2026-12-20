> **Issue:** [#1962](https://github.com/iracedeck/iracedeck/issues/1962) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Race Engineer: driver names batch for 3.11.0

## The problem

The standing Discord thread "[Race Engineer] Add your name" collects first names from users who want the engineer to address them, processed in batches cut by an "Anything above this line will be in version X" post. The last marker was 3.8.0 on 1 Nov 2026 (#1579). Sixteen names were posted after it, up to 16 Dec 2026, and Niklas wants them in 3.11.0.

## What ships

Sixteen new names, Carlos, Michael, Keith, Wesley, Jamison, Frano, Christian, Gary, Roy, Derek, Paulo, Flat, Slay, Lance, Jacob and Sander. Each gets one entry in each of the five per-name groups (`names`, `session-start-greeting`, `race-start-greeting`, `race-end-greeting`, `position-overtake-come-on`), in both `configs/default.voice.json` and `configs/shawn.voice.json`. That is 160 entries and 160 clips, in the exact text pattern of the existing entries ("Ok, Gary,", "Time to race, Gary.", "Gary,", "Come on, Gary.").

## Decisions

### 1. Every requested form is its own entry, nicknames included

The #1118 rule still applies. Flat (from flatshift_paul0's post, beside Paulo) and Slay (wake83, beside Lance) are nicknames. They ship like Schumi, Champ and Boss before them, since the requester typed them as what they want to be called. Michael ships beside the existing Mike: lazagna42 uses Mike today and asked for Michael instead.

### 2. The homophone check

Every new name was checked against the 113 existing names and against the others. **Jacob** sits next to the existing **Jakub**, whose spoken text is the bare "Jakub", which an English voice may read as "Jacob". If the review page confirms they sound alike, Jakub's `text` is respelled in all five lines (Polish, roughly "YAH-koob") and Jacob's stays plain. The fix goes on the name the English voice gets wrong, and the Jakub slug and its dropdown label do not change. Carlos and Carl, Christian and Chris, Paulo and Pablo, Roy and Ron, Jamison and James or Jace, and Michael and Mike are distinct. No other pair is close.

### 3. Names the TTS may mispronounce are respelled, never moved to another model

As decided in #1335 (decision 5). **Frano** (Croatian, roughly "FRAH-no"), **Paulo** (Portuguese, roughly "POW-loo") and **Sander** (Dutch, roughly "SAHN-der") are auditioned first. A name heard wrongly gets its spoken `text` respelled in all five lines, with its slug unchanged.

### 4. Short callouts copies Default's takes

As in #1335 (decision 3) and #1579 (decision 4). The five name groups have the same text and settings in both voices, so Short callouts copies each approved Default clip with its `generate.manifest.json` row, and its dry run then generates nothing.

### 5. No further pack version bump

Both packs already sit at `2.0.1` in `src/build/voice-packs.mjs`. That version is unpublished (`voices-default-2.0.0` and `voices-iracedeck-terse-2.0.0` are the published releases), so this batch rides 2.0.1 and only regenerates the catalog entries. If 2.0.1 is published before this merges, the batch bumps both packs to the next minor.

### 6. "No name" needs no change

lazagna42 wrote that they cannot set the name back to none. The Your Name dropdown's neutral choice is "Driver", its default, so there is nothing to add. The lead does not touch the dropdown.

## Out of scope

- Answering in the Discord thread or posting the next marker: the marker is the maintainer's (#1118, decision 4), and the tooling refuses to write to the thread.
- A "no name" option in the Your Name dropdown (decision 6).
- Third-party voice packs: a pack without a name clip skips that callout.

## Testing

- The Default dry run over the five groups reports exactly the 80 new entries as "WOULD GENERATE" before any paid generation. After copying, the Short callouts dry run reports all 80 as cache hits.
- Niklas auditions the new Default takes on a review page: Frano, Paulo, Sander first, and Jacob beside the existing Jakub. A respelled Jakub is regenerated and auditioned the same way.
- `pnpm test` covers script coverage for both voices and the pack-reference freshness test. `pack:voice` for both packs succeeds and regenerates their catalog entries.
- Manually, the new names appear in the Your Name dropdown with each pack selected, and a greeting plays with one of them.
