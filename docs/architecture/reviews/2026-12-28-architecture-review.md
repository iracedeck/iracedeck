# Architecture review — 2026-12-28

> **Previous:** [2026-11-21](2026-11-21-architecture-review.md) · **Follow-ups:** [#2108](https://github.com/iracedeck/iracedeck/issues/2108) · [#2109](https://github.com/iracedeck/iracedeck/issues/2109) · [#2110](https://github.com/iracedeck/iracedeck/issues/2110) · [#2111](https://github.com/iracedeck/iracedeck/issues/2111) · [#2112](https://github.com/iracedeck/iracedeck/issues/2112) · [#2113](https://github.com/iracedeck/iracedeck/issues/2113) · [#2114](https://github.com/iracedeck/iracedeck/issues/2114) · [#2115](https://github.com/iracedeck/iracedeck/issues/2115) · [#2116](https://github.com/iracedeck/iracedeck/issues/2116) · **Still open from the previous review:** none · **Related:** [#714](https://github.com/iracedeck/iracedeck/issues/714), [#2077](https://github.com/iracedeck/iracedeck/issues/2077)
>
> Point-in-time review of `master` at `f13892079` (after v3.10.0, v3.11.0 and the v3.12.0-dev.0 test build), made before the 3.13 work starts. The code and the developer [Architecture page](../../../packages/website/src/content/docs/docs/development/architecture.md) are the truth; this is not documentation. It is frozen once committed: a later review is a new dated file, never an edit to this one.

## Scope and method

This review covers the 368 commits since the 2026-11-21 review (`884864c8e..f13892079`); 221 of them are spec edits. It asks one extra question: what is cheaper to settle now than after 3.13's 38 issues have started?

**What the window added:**

- **Race Engineer:** laps to go, time to go and halfway (#939), a faster class by when it arrives (#1119), the driver closing on you (#1199), a crashed or stopped car ahead (#937), named cars in gap calls (#1172), pit or box by track type (#934), a first-lap review (#1925), places gained in and past the pits (#1756, #943), and silence while iRacing is paused (#1759).
- **Sim layer:** road distances to nearby cars (#1981), fuel use remembered per car and track (#1081), one reader per fact (#1742), the player's own pace car at multi-class starts (#2074).
- **Deck:** Auto Group (#1656, #1989), camera groups a camera file defines (#1653), every car pick in Replay Control (#1806), Pit Summary (#1970), replay markers at your own incidents (#1854), one funnel each for settings writes (#1927) and dial drawing (#1670).
- **Usage data (#1814, #1883):** opt-in, in three new packages. `persisted-file` (#1741) is the fourth new one.
- **Process:** GitHub rules on `master` with a required *Merge gate* check (#2011), cloud threads (#2004), releases built in stages (#2089), clips processed on Linux only (#2088), and the sim-agnostic rule (#2077).

**How it was done.** The method is the one the 2026-10-25 review set down: five read-only reviewers, one per seam, each measuring both trees from pinned `git archive` copies. The coordinator then read the code behind every ranked finding. Figures marked **(verified)** were re-measured by the coordinator; the rest come from one reviewer. Nothing was built and no test was run.

**God module** keeps the earlier definition: several unrelated responsibilities, or state shared across concerns that have nothing to do with each other. Size alone does not make one. Line counts are physical lines of non-test `.ts` under `src/` unless stated.

## Verdict

**The structure is better than at the last review, and every open follow-up is done. For a second sim it is slightly worse, and 3.13 as specified would make that clearly worse.**

- **The follow-up loop recovered.** All twelve open follow-ups (#1658–#1664, #1741–#1745) are closed, and the code fixes hold. The two instruction budgets were fixed and have filled up again (item 5).
- **The seams took a large window well.** No package cycle, no undeclared edge on the Architecture page, no sim import in `deck-core`, no flat member added to the translator's state.
- **Most new callout families touched no engine module,** and the engine edits that did land are general ones.
- **Neutral logic went into the iRacing package.** The new road and race-distance modules (`road-cars`, `closing-car`, `faster-class`, `incident-ahead`, `race-distance`: 2,216 lines, verified) are mostly decisions a second sim would copy. They predate the rule by days. The 3.13 specs that extend them predate it too.
- **Three shared mechanisms are at the point where 3.13 would copy or patch them several times:** the scheduler's start rule, what has been said about a car, and the shared-folder store.

## What moved since 2026-11-21

| # | Previous finding | Status | Now |
| --- | --- | --- | --- |
| 1 | Always-loaded instructions 24 characters from failing (#1658) | **Fixed, refilling** | Cut to 105,740 on 11-22; 118,893 today (verified) |
| 2 | Persisted-file discipline copied three times (#1741) | **Fixed** | One package, guarded by `scripts/persisted-file-funnel.test.mjs`; no store writes on its own |
| 3 | Race progress and the pit stall had two readers (#1742) | **Fixed** | The five new modules take the one reader's result. A third fact has drifted (item 9) |
| 4 | A Race Engineer task loads 600k characters (#1745) | **Fixed, refilling** | 221,354 per file; the package is 449 from its limit (item 5) |
| 5 | Public surfaces with no consumer (#1743) | **Fixed** | The voice-sequence API and the landmark getter are gone |
| 6 | A promised follow-up was never filed (#1744) | **Fixed** | The bootstrap is deleted |
| 7 | Documentation drift (#1664) | **Fixed** | New drift: item 9 |
| 8 | Carried over: #1659, #1660, #1661, #1662, #1663 | **Fixed** | All closed. The lexer grew on after its stopping rule and has been flat since 12-08 (item 8) |

## Baseline figures

| Measure | 884864c8e | f13892079 | Method |
| --- | --- | --- | --- |
| Packages / `@iracedeck` edges / prod edges / longest chain / cycles | 40 / 153 / 134 / 7 / 0 | 44 / 168 / 148 / 7 / 0 | `package.json` graph; DFS with a planted cycle |
| Test reaches into a sibling's `src` / vitest aliases | 0 / 37 | 0 / 42 | relative-import scan |
| `SIM_NEUTRAL_PACKAGES` entries | 27 | 31 | `eslint.config.js` |
| Architecture page: drawn edges / undeclared | 95 / 0 | 109 / 0 | Mermaid against the graph |
| Package `src` non-test `.ts` / `scripts` non-test `.mjs` | 214,777 / 24,482 | 272,531 / 38,122 (verified) | `wc -l` |
| `deck-core` runtime lines / sim imports | 7,733 / 0 | 10,366 / 0 | test support excluded |
| `plugin.ts` sizes / shell sim imports | 22 / 23 / 24; 0 | the same | `wc -l`; grep |
| `iracing-actions` lines / files | 49,926 / 138 | 56,714 / 160 | `wc -l` |
| Dial surfaces / lines / lifecycle definitions | 18 / 14,004 / 1 each | 18 / 13,315 / 1 each | AST; 1,585 more lines moved to render modules |
| `IDeckPlatformAdapter` / context / handler members | 15 / 14 / 12 | 16 / 15 / 13 | AST |
| `SimIRacingAction` subclasses / `needsSim` overrides | 26 / 4 | 26 / 4 | AST |
| Files calling `getCommands()` | 10 | 12 | AST (see *Corrections*) |
| `BaseAction` lines / members | 765 / 58 | 1,309 / 81 | AST |
| `sim-events-iracing` lines | 31,978 | 43,628 (verified) | includes `*.test-support.ts` |
| `translator.ts` / `state.ts` lines | 4,732 / 2,996 | 5,755 / 4,250 (verified) | `wc -l` |
| `TranslatorState` members / slices / pinned flat | 243 / 14 / 229 | 209 / 35 / 174 | as the slice guard counts |
| `TranslatorInstance` members | 37 | 53 | AST |
| `SimRuntime` / `HostSim` / `UsageSim` members | 24 / 4 / – | 30 / 4 / 10 | AST |
| `SimEventMap` members | 99 | 111 | AST; replaces the old grep |
| Catalog files importing a sim package | 15 | 19 | now a named list, `scripts/lib/sim-use-list.mjs` |
| `ScenarioEngine` / `Scheduler` lines, methods | 385, 25 / 957, 30 | 401, 26 / 1,260, 41 | AST |
| `registerPitCrew` lines / `PitCrewDeps` keys | 944 / 35 | 1,184 / 41 | AST |
| Callout keys / `CATALOG_FLOOR` / `GATED` rows | 113 / 181 / 32 | 144 / 209 / 38 | registry and tests |
| Mixer channels / `createFakeAudio` definitions | 6 / 1 | 6 / 1 | `addon.cc`; grep |
| Copies of corrupt-aside and atomic write | 3 | 1 | grep |
| Replay stack lines / `replay-engine` without test support | 24,890 / 11,363 | 29,197 / 12,708 | `wc -l` |
| Camera-switch guard (support and test) | 1,590 | 5,642 (verified) | `camera-switch-waiter.single-policy.*` |
| `usage-report` / `usage-data` / `usage-endpoint` | – | 1,803 / 5,539 / 1,373 | without test support |
| Always-loaded characters (test fails above 120,000) | 119,976 | 118,893 (verified) | as its test measures |
| On demand, whole `audio-scenarios` (test fails above 235,000) | 604,440 | 234,551 (verified) | as its test measures |
| `sim-events-iracing/CLAUDE.md` (ceiling 40,000) | 47,272 | 39,530 (verified) | characters |
| Hook code, non-test / test | 8,361 / 10,579 | 16,905 / 21,407 (verified) | `wc -l` |
| Master push CI runs green | 148 of 148 | 603 of 604 | Actions API |

### Corrections to the earlier reviews

- **`getCommands()` files, 12.** That count was a grep that also counted comments. By AST it is 10 at the old base and 12 now.
- **Bus events, 86.** That grep missed hyphenated names. `SimEventMap` had 99 members.
- **`carIdx` payload fields, 10.** An AST count gives 11 at the old base (14 now).
- **Replay stack test ratio, 2.05.** Does not reproduce; 1.86 at the old base and 2.06 now, with test support taken out of the code side.

## What is good

- **The slice migration keeps working.** 21 new slices, 55 flat members gone, none added.
- **`road-cars` is one measurement with three readers,** so the new nearby-car calls cannot disagree about a car's distance.
- **Usage data is a clean split.** Its sim seam (`UsageSim`) is neutral and lets a sim say "I can't report this". One contract package is checked at both ends, and version 2 of the report sits beside version 1.
- **Fuel history followed the landmark pattern:** model in `track-data`, translation in the translator. It is the example for item 1.
- **Deck writes have one owner each.** Settings go through one funnel, dial pictures through one funnel and car picks through one sender. A contract suite holds every adapter to the same behaviour.
- **The merge is judged by the same functions in all three places** (the PC hook, `merge-pr.mjs` and the GitHub check). Item 6 is one shared rule being wrong, not three disagreeing.
- **The release path fails closed at each step read,** from the tag check to the live-catalog check before a deploy.
- **The scenario harness runs product logic rather than copying it.** About 2,000 of its 2,768 new lines are shortcut data.

## Large modules

| Module | Size | Verdict |
| --- | --- | --- |
| `translator.ts` and `TranslatorState` | 5,755 lines; 209 members | **God module, second clause, shrinking as planned.** Largest flat clusters left: caution, catch-up, gaps |
| `sim-events-iracing` `diff/gaps.ts` | 1,444 | **Two responsibilities:** a pure gap model and the race gap calls (item 1) |
| `diff/caution.ts` | 1,412 | One domain, half of it iRacing's flag phases. Do not add #1170's decision to it |
| `audio-scenarios` `Scheduler` | 1,260 | One concern, at its limit (item 2) |
| `deck-core` `BaseAction` | 1,309 | Approaching one: the flag overlay and the live-title watcher are still inline. Extract both before #1671 |
| `iracing-actions` `CameraControls` | 1,610 | One domain, plus a generic ordered key writer of about 300 lines that belongs in `deck-core` |
| `track-store` `createTrackStore` | 630 | Cohesive, but mostly a generic engine (item 4) |
| `replay-engine` `replay-record-walk.ts` | 820 | Two concerns: the walk, and presses waiting for a search. Split when #1641 touches it |
| `usage-data` `Service` | 1,243 | One state machine over one file, at its limit |
| `scripts/claude-hooks/shell-lexer.mjs` | 7,658 | One domain, and its purpose has shrunk (item 8) |
| `scenario-shortcuts.ts`, `registerPitCrew` | 6,922 / 1,184 | Data / composition list, by design |

## What is bad, ranked

### 1. The 3.13 specs would put more sim-neutral logic in the iRacing package, and a guard stands in the way of the right home — high, before 3.13

- **The specs predate the rule.** #1117, #1170, #1994, #1995, #1999, #2064 and #2066 have no *Sim boundary* section (verified). The check asks only a new spec. Several name iRacing modules as the home: `diff/caution.ts` in #1170, `diff/pit-entry-pace.ts` in #2066. An issue lead who follows the spec breaks the rule.
- **The slice guard refuses the right home.** `state-slices.test-support.ts:408-433` accepts a slice only when its type is an object literal declared in `state.ts`, and its factory has to be there too (verified). So a slice whose type and factory come from a neutral package fails the guard. Two ways round pass it. One is a local slice that wraps the neutral memory in a required field, with a local factory that calls the package's: a shell per family that repeats what the package already says. The other is `TranslatorInstance`, which the session, disconnect and replay wipes do not reach. It has grown from 37 to 53 members.
- **A package of decisions alone is too narrow.** The planned `race-calls` would hold what to say, while the measurements it decides on (gap, trend, approach, class comparison) stay in `iracing-sdk` and `sim-events-iracing`. Each issue would sit half in each place.

**Thorough fix, as groundwork:**

1. A sim-neutral package for the race around the player: the gap and road model first, the calls on top. It takes plain inputs, no clock and no file.
2. The slice guard accepts a type and factory from a neutral package. That package owns what is remembered; the translator owns when to wipe it.
3. Move in, without a change in behaviour: `iracing-sdk/src/gap-utils.ts` (263 lines that import nothing, verified), the pure part of `diff/gaps.ts`, then the core of `road-cars`, then the decision half of `opponent-pit`.
4. Settle once: session time in seconds as the only clock (`opponent-pit` runs on `Date.now()`, the road modules on session time); the canonical race order stays in the translator and arrives as a value; one "this is a racing moment" value per tick, instead of a list of conditions per call (`translator.ts:4683-4722` holds two different ones, verified).

`track-data` stays about tracks: #2066's pit-entry pace belongs there, beside the landmark learner. #2075's sector timer is about cars on a track and its spec places it there too; that is fine as long as #1810 uses the same one (item 4).

### 2. Six 3.13 specs each add their own "may this line start" rule to the scheduler — medium, before 3.13

- **Today** the rule is read in four places in `scheduler.ts`: `attemptFire`, `playableAtIdle`, `heavierThanClips` and `busHeldBy`. The queue carries a "defensive bound" in case two of them disagree (`:1386`, verified).
- **Coming:** a quiet window (#1996), several floors at once (#1999), a waiting slot (#1998), `cutReplay` (#1995), a second voice bus (#2001) and a short form (#2002).
- **Two specs contradict each other.** #1996 rejects reusing the spotter's floor because "the bus has one floor with one owner". #1999 then lets the bus take several, one per owner (verified).
- **A trap in #2001.** A callout counts as heard only when `bus === AudioBus.Voice` (`scheduler.ts:1307`, verified). Spotter calls on the new bus would silently vanish from usage data. The spec does not mention it.

**Thorough fix:** one list of blockers per bus, each with an owner, a weight floor and who may pass. Focus, hold, quiet window and pause are entries in it, and all four places ask one function. Then #1999, #1996, #1998, #1995, #2002 and #2001 on top, with their specs amended.

### 3. Nothing remembers what the driver has already been told about a car — medium, before #1117 and #2064

- **Playing is one mechanism; content is not.** Each family keeps its own memory: `introducedApproach` in `closing-car.ts`, `heardFirstCalls` in `faster-class.ts`, the gap cooldown in `gaps.ts`, and time windows in the translator's `opponent-pit` and `opponent-flags`.
- **Cost in 3.13.** #1117 repeats licence, safety rating and iRating every few laps, and #944 says them after a pass. #1199 already says them. Nothing would stop the same rating coming twice in a minute.

**Thorough fix:** one catalog module that records what was said about which car (rating, class, gap), written when the line plays and asked by every family that names a car. The rating clips move out of `closing-car.ts` into a shared readout.

### 4. #1810's store would be a second copy of track-store's engine, and two specs rework one timer in two places — medium, before #1810

- **The engine.** Most of `createTrackStore` knows nothing about tracks: refuse or set aside a file, re-read and merge on every write, wait, retry, check that another process did not drop the write, flush at exit. #1810's store needs the same policy, since two deck hosts can share the folder. `persisted-file` holds only the primitives. #1810's spec does not mention the check for a dropped write (verified), so the copy would start weaker and could lose a record.
- **A section can be dropped in silence.** `writeEntryOnce` merges each section in a block written by hand (`track-store.ts:597-691`), and `TrackFileSections` is all optional (verified). A new section without its block is erased by the next write of another one, with no compile error. #2067 adds a section.
- **One timer, two plans.** #2075 moves #1572's timer to `track-data`; #1810 extends it where it stands, in `diff/sector-times.ts`. Neither names the other (verified).

**Thorough fix:** lift the engine into a sim-neutral package over `persisted-file`, with `track-store` as its first user and a type that requires every section. Do it before #2067 and #1810. Build #2075's shared timer before #1810, and amend #1810 to use it.

### 5. The instruction budgets are full just as 23 Race Engineer issues start — medium, before 3.13 (process)

- **Headroom (verified):** 449 characters for the Race Engineer on-demand load, 1,107 for the always-loaded set, and 470 for `sim-events-iracing/CLAUDE.md`.
- **Cost.** A new callout must add an index line of about 220 characters, so two callouts turn `pnpm test` red. Every issue then trims the same files, in parallel, and conflicts on them.
- **Unbounded meanwhile:** a task in `iracing-actions` can load 602k characters (verified, whole package).

**Thorough fix:** split `race-engineer-callouts.md` (101,839 characters, 43 % of the load) by path into catalog, translator and pack authoring. Make the examples index one line per pattern, not per callout. In the always-loaded set, cut `build-and-commit.md` and `issue-workflow.md` first.

### 6. Release branches are the weak side of the new protection — medium

- **A sync gets squashed.** The gate calls a merge branch-to-branch only when its **head** is `release/*` (`merge-gate.mjs:119,796`, `merge-pr.mjs:62`, verified). A `master` to `release/3.12` sync is therefore refused with `--merge` and passed with `--squash`, which `build-and-commit.md` forbids because it flattens the history and makes the next back-merge conflict. `pr-rules.mjs` already judges both directions correctly (verified).
- **No server-side rule.** GitHub's rules for `release/3.12` are empty (verified), while a stable version is tagged from that branch before any back-merge.
- **Voice-pack versions.** Both pack records on `master` say 2.0.2 with 2.0.1 released (verified), and 3.12.0 will publish 2.0.2 from its branch. A 3.13 clip change under 2.0.2 stays green on `master` and fails only at the back-merge or the 3.13.0 release. The back-merge steps do not mention it.

**Thorough fix:** one function for "is this a branch merge, and which way", shared by all three callers; the ruleset and the *Merge gate* check extended to `release/*`; and cutting a release branch reserves that version of each voice pack on `master` (with #2106).

### 7. Incident ahead stops for everyone when the leader finishes — medium-low, a defect in 3.12

- **What.** Both halves of the callout ask `isPostRace`, which is true from the chequered flag on (`diff/incident-ahead.ts:183`, `incident-ahead.ts:143`, verified). The translator's own comment for the faster-class call says that state "covers the field from the leader's finish; the player races on to their own" (`translator.ts:4688`), and both faster-class and closing-car use the player's own finish.
- **Effect.** Between the leader's finish and yours, no warning about a stopped car. This follows from the code and that comment; no recording was checked.
- **Structure.** The catalog decides "still ahead" and "too close" again from raw telemetry, beside the translator's own answer.

**Thorough fix:** use the player's finish in both halves now. The single answer ("is it still ahead, and how many seconds") comes from the translator with item 1's work.

### 8. Two guards cost more than what they protect — low-medium, decide before their 3.13 issues (judgement)

- **The camera-switch guard** is 5,642 lines for a 710-line module (verified), and it still lists blind spots. #1893 would add more. The same rule could hold by construction: the switch hands its caller the camera controls, camera key bindings get a type of their own that the ordinary key tap refuses, and a lint rule covers the rest.
- **The command lexer** is 7,658 lines. GitHub now requires the *Merge gate* check on `master` and takes squash merges only (verified), so a hidden spelling of a merge can no longer land an unreviewed change there. What is left to protect is pushes over `trunk`, relinks of a deck host and `release/*`. #1897, #1910 and #1949 harden it further.

**Thorough fix:** decide what each still has to protect, then rewrite #1893 and close or shrink the three lexer issues.

### 9. Smaller drift — low

- **The dial press protocol is written out in 17 surfaces.** The "read the threshold once per press" fix reached two. #1912 lists six more; do it by letting `ReleaseDialSurfaceBase` own the whole press.
- **The Camera Controls settings page re-implements plugin rules in untyped inline script** (`camera-focus.ejs:347-448`), though the page already loads a bundle that has them. It shows "Suspension LF" where the picker on the same page shows "Suspension - Left Front" (verified). The 256-character limit on a group's name is written in three packages and a test ties only two.
- **A lap fraction has three readers with different edges** (`iracing-sdk/src/track-utils.ts`, `leader-finish.ts` under the same name, `diff/traffic-arrival.ts`; verified), while the SDK comment says there is one. No wrong call was found. Fix with item 1.
- **`getOvertakeTelemetryGate`** requires the surface to be exactly on track (`translator.ts:3108`, verified), so a call can be lost where the racing line clips the pit entry. Fix with #2066 or #2067.
- **Marker rules in two places.** `replay-store`'s next and previous marker functions have no caller outside the package (verified). The five-second lead-in and the frame rate are written in `plugin-runtime` and `iracing-actions`.
- **`usage-data` loads `deck-core` for one function** (`seal.ts:24`, verified). `app-constants` already holds the key map it needs.
- **Text that is no longer true:** the Architecture page's "around 60 events" (111); `cloud-thread`'s "GitHub does not" hold back a push to `master`; `race-engineer-wiring/CLAUDE.md`'s 37 dependencies (41). The rule against AI co-author lines is not enforced: 75 commits on `master` carry one (verified), because GitHub's squash copies commit messages in.

## 3.13 specs to amend

Beyond a *Sim boundary* section on every older spec:

| Spec | What to change |
| --- | --- |
| #1117 (with #944) | Item 3's shared memory; shipped rating clips are whole phrases; class neighbours only |
| #1170 | The decision in the new package; stale: flat state fields, a raw pit-stall read, `CarIdxOnPitRoad` called broken (fixed by #1930) |
| #1994, #1995 | Decisions in the new package; one clock; `cutReplay` as an entry in item 2's rule; ask again before a cut gap, position or pit line returns (`readmit`, which #1199 built) |
| #1996, #1998, #1999, #2001, #2002 | Item 2's one rule; #2001 also usage data |
| #1999 | Read `road-cars` for the car about to come alongside, not a second measurement |
| #2064 | The class comparison in the new package; what #1199 already says |
| #2066, #2067 | Pit-entry pace in `track-data`, with one neutral "don't judge now" input |
| #1810, #1811 | Item 4: the shared engine and timer; `CarIdentity` as shipped; the reason for a separate store restated |
| #1641 | Walk incidents by where they land: as written, a second press on Next finds the same incident again. One lead-in for this and the automatic markers, which land a second apart today |
| #2094 | A neutral "watching the replay" read on `HostSim`, and a second level of remembered profile |

## Trade-offs, not defects

- **`road-cars` keeps its own pit-road test;** #2079 decided so.
- **Safety rating, iRating and licence class in a payload are iRacing's.** The type says so, and `null` covers another sim.
- **`trackId` and `carClassId` stay iRacing-shaped** until #714.
- **A malformed section sets the whole track file aside,** fuel laps included.
- **Closing-car is offered every five seconds and remembered in the catalog;** faster-class is called once by the translator. Both are documented.
- **The camera catalog is iRacing-shaped,** and `app-constants` names iRacing camera groups so that the settings pages can read them.
- **No check can spot neutral logic inside an iRacing package;** #2077 says so. The spec section and this review are the check.
- **A stale pass on *Merge gate* can stand for up to an hour** after a base change.

## Extensibility

| Change | 2026-11-21 | Now | Why |
| --- | --- | --- | --- |
| New action | Moderate, linear | Same, one more row | The usage catalogue; it does not compile without it |
| A look every dial needs | 18 places | **One edit** | #1670 |
| A plugin-side settings write | Easy to get wrong | **Low, guarded** | #1761, #1824, #1927 |
| New callout family | Moderate, guarded | Same in code, **worse in process** | Item 5 |
| New call about a nearby car | High | **Low** | `road-cars` gives gap, trend and approach |
| New rule for when a line may start | Moderate | Harder | Item 2 |
| New single-writer store / one shared by deck hosts | Moderate / – | **Low** / moderate | `persisted-file` / item 4 |
| New neutral decision with memory | – | **Needs a wrapper slice** | Item 1's guard |
| New deck host | Medium | Medium, better guarded | One member more on three interfaces, and a contract suite |
| Second sim | Better | **Slightly worse** | About 2,200 more lines to copy and four more catalog files. Better: fuel model, `UsageSim`, a named list of iRacing users |

## Follow-ups

Filed with this review, in the order it would take them.

**Before the 3.13 issues that depend on them:**

1. [#2108](https://github.com/iracedeck/iracedeck/issues/2108): **sim-neutral race model and calls** (item 1): the package, the slice guard, then the gap, road and opponent-pit moves. An epic with those as its Work Items.
2. [#2109](https://github.com/iracedeck/iracedeck/issues/2109): **one rule for when a line may start** (item 2).
3. [#2110](https://github.com/iracedeck/iracedeck/issues/2110): **one memory of what was said about a car** (item 3).
4. [#2111](https://github.com/iracedeck/iracedeck/issues/2111): **the shared-folder store engine out of `track-store`** (item 4).
5. [#2112](https://github.com/iracedeck/iracedeck/issues/2112): **load only the instructions a task needs** (item 5): a small core always, the rest by step or kind of file, instead of another trim that refills.
6. [#2113](https://github.com/iracedeck/iracedeck/issues/2113): **release branches, merge direction and protection** (item 6). The voice-pack part belongs with #2106.

**For 3.12:**

7. [#2114](https://github.com/iracedeck/iracedeck/issues/2114): **incident ahead goes quiet at the leader's finish** (item 7).

**Any time:**

8. [#2115](https://github.com/iracedeck/iracedeck/issues/2115): **Camera Controls settings page, typed code and one set of group facts** (item 9).
9. [#2116](https://github.com/iracedeck/iracedeck/issues/2116): **small clean-ups** (the rest of item 9 that no other issue takes, and the extractions under *Large modules*).

**Suggested changes to existing issues, not made yet:** #1912 (the base owns the press), #1893 and #1897, #1910, #1949 (item 8).
