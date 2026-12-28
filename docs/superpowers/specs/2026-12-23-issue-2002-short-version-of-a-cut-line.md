# A cut line comes back shorter

> **Issue:** [#2002](https://github.com/iracedeck/iracedeck/issues/2002) · **Related:** #999, #1064, #1407, #1697, #1995 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Sim boundary

None: a script entry's wording is in `callout-script` and `audio-scenarios`, with no sim in it.

## Context

#1995 lets a cut pit, gap or position line come back once, after a quiet moment, when the driver had not heard most of it. It comes back whole. A shorter wording would do, since the driver has heard how it began. Shawn (Short callouts) is the same speaker and model as Shawn, so its clips can stand in Shawn's own pack. Niklas approved it on 2026-12-23.

The gain differs per line. "The car behind is right with us" is 2.5 s against 1.6 s. "The car in P11 is pitting" has the same words in both voices, but saves over a second without "The car in".

## Decisions

1. **An optional `short` on a script entry**, a list of steps with the same grammar as `sequence`. It belongs to the voice script, because what is said is the voice's business. An entry with `skip` cannot have one.
2. **The engine uses it for one thing:** a line that comes back after a cut, under #1995's `cutReplay`. A `resumable` line goes on from where it was, and a line that only waited is said in full.
3. **Values are read again when it plays**, as for the full line, and the contract's speak gate still decides. If `short` cannot be said (a number the voice lacks), the full line is tried.
4. **Without `short`, nothing changes.** There is no fallback to another voice.
5. **The format's version stays 1, and Shawn's catalog entry gets `minPluginVersion: "3.13.0"`**, the way `cut` was added (#1407). A plugin older than that refuses a script with an unknown key, so the voice pack format page tells third-party authors which plugin version `short` needs.
6. **Shawn's short versions**, for the contracts that set `cutReplay`:
   - a car near you pits: the number and "is pitting", without "The car in";
   - the leader, the car behind and several cars pitting, and the gap lines: the clip from Shawn (Short callouts) where it is at least 0.4 s shorter. "The car ahead is pitting" and "We've caught the car ahead" are not, and get none;
   - position calls: the number without its lead-in. `position-pit-visit` keeps what changed and drops "currently"; an invalid lap keeps its sentence.
7. **The clips are copied, not generated.** They go into the Default voice's groups under `short-` names, with their text in the config and their record in the generator's manifest, so a later generator run does not make them again. Shawn (Short callouts) gets no `short` entries: its lines are short already, except "The car in P11 is pitting", which gets the same one as Shawn.
8. **A `short` is checked like a `sequence`:** references, coverage and `lint:pack` read both, and the pack reference lists it. `lint:pack` warns about a `short` on a callout that never comes back after a cut, since it would never be heard.

## Rejected

- **Using the other installed pack's clips at run time.** The pack may not be there, and one voice's script never reads another's.
- **Cutting the full line shorter in code**, such as dropping the first clip. Only the script knows which part can go.
- **Short versions for every callout.** Only lines that come back after a cut would use them.
- **A new grammar version.** Every pack would have to state it, for one optional key.

## Out of scope

- Short versions chosen for another reason, such as a busy moment.
- New recordings, and short versions for other voices (#1644, #1697).

## Testing

- Unit, grammar: `short` alone, with `skip`, empty, and with a bad step, with the path named; references and coverage read it.
- Unit, engine: a returning line uses `short`; a waiting line and a `resumable` one do not; a missing number falls back to the full line; no `short` means the full line; the gate still refuses a line that is no longer true.
- Bundled scripts: every contract with `cutReplay` either has a `short` in Shawn's script or is named in the test with the reason.
- `pnpm lint:pack` on a pack with a `short` on a callout that never comes back.
- Generator: a dry run after the copy wants to generate nothing.
- Scenario harness: a button that cuts a pit line with "Car left" and lets it come back.
- By hand (Niklas): every short line on a review page before it is committed, and "P11 is pitting" and a number on its own above all, since those join clips recorded for a longer sentence.
