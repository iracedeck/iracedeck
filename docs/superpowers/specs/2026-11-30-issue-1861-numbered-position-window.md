> **Issue:** [#1861](https://github.com/iracedeck/iracedeck/issues/1861) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# The shared position window records the number it covers

## Context

Every Race Engineer line that says the player's race position shares one window in `position-readout.ts` (`packages/audio-scenarios/src/catalog/pit-crew/`). A readout that speaks starts a 20 s window (`POSITION_READOUT_COOLDOWN_MS`), and a readout from another trigger inside it is dropped, so the position is never said twice in a row (#651). The pure half, `canAnnouncePosition`, runs in each readout's `where:`, and the claim, `tryClaimPositionAnnouncement`, runs in its `speakGate` (#1137, #1138), so a fire that aborts or is refused never burns the window.

Today the window is a bare time, `lastPositionAnnouncedAt`. Only the gates built on `buildPositionReadoutSpeakGate` (#1722) take part: the two overtake readouts, the race status and the lap call. Their only window option is `claimsWindow?: (ctx) => boolean`, which can claim or skip. The caution sequence's last-lap position call (`pit-crew.caution-position`, `caution.ts`) says "We're currently P7." but has its own gate and never touches the window.

Three planned lines need more than that. #943's pitted-cars line, #1756's pit-stop line and #623's start review are each one-shot news that must speak whatever the window says, and still hold the window for the readouts after it. That needs a mode that records without asking, and a record of the number the line spoke. The #943 spec designed both as its decision 7. The #1756 spec says "whichever of #943 and this issue lands first builds it", and the #623 spec already points here. So a seam three features share had no owner of its own. This issue owns it and lands before all three.

Decided by Niklas on 2026-11-30: the caution sequence's last-lap position call holds the window too. Decision 6 settles how.

### What exists on master

- The per-fire stash (#1138): `stashIntroDecision(ctx, decision)` is written by the `positionReadout.intro` var during expansion, and `takeIntroDecision(ctx)` is taken by the gate. It is one slot keyed by the fire's own `ScenarioContext`, which the engine creates once per expansion and hands to the vars and the gate. A stash left by an expansion that aborted belongs to another context, so the next gate refuses it. One slot is enough because `prepareOps` expands a fire and asks its gate synchronously, with no other expansion in between.
- The bundled scripts of the lap call (`position.intro` + `position.number`), the race status (`raceStatus.intro` + `raceStatus.number`, or `raceStatus.stillLeading` for the leader) and the caution call (`position-intro-worse/currently` + `caution.racePosition` in one optional clause) never name `positionReadout.intro`, so they stash nothing today. Only the overtake readouts do.
- A body that expands to nothing is never offered to its gate (`expansion.ts`, "expanded to empty sequence"). The caution call's clause is dropped whole when `caution.racePosition` is null, so such a fire reaches no gate.

## Decisions

### 1. The window records a time and a number

The module keeps a second value beside `lastPositionAnnouncedAt`: `lastPositionAnnouncedPosition: number | null`, the position the line that last started the window stated. It is the stated position in the spoken projection: the class position in a multi-class race, the overall position otherwise, as `selectLivePosition` gives it.

What `null` means:

- **Initial and reset value.** `null` together with `lastPositionAnnouncedAt === 0`: nothing has started the window yet. `_resetPositionReadoutCooldown` restores both.
- **`null` with a non-zero time.** A claim admitted a line that stated no position the code could see. With the writers of decision 3 that is only a third-party script that leaves the position out of a readout; every first-party line states one.
- **A stamp with no number** leaves both values untouched (decision 4), so a stamp never produces `null`.

The number is a record, not a rule. Nothing reads it to skip a line, by Niklas's ruling on #943 (its decision 6): a line that is the news always says its position, and an ordinary readout is held back by time alone. `canAnnouncePosition(now)` keeps asking only the time. The number makes the Telemetry Snapshot say what the window covers, and leaves the value in place for a later reader that has a ruling to read it by.

### 2. Two writers: claim and stamp

- **`tryClaimPositionAnnouncement(now: number, position: number | null): boolean`** is today's check-and-set. It refuses when the window is held, and on a claim records `now` and `position`. A refused claim records nothing, so the window keeps the line that holds it, with that line's number.
- **`stampPositionAnnouncement(now: number, position: number): void`** is new. It records `now` and `position` without asking, so it restarts the window even while another line holds it, and the readouts in the 20 s after the stamped line defer to it.

Both parameters are required. Each call site states what it covers, so a call that forgets the number fails `pnpm typecheck` rather than recording a silent `null`. The gate passes `Date.now()` for `now`, as today's default does, so `where:`'s `canAnnouncePosition()` and the gate keep reading one clock. `stampPositionAnnouncement` is exported beside `tryClaimPositionAnnouncement`, from `position-readout.ts` and from the `./pit-crew` entry's existing re-export list.

### 3. The per-fire stash carries the number

The stash slot becomes one record per fire: `{ ctx, intro: IntroDecision | null, position: number | null }`.

- **Two writers, one slot.** `stashIntroDecision(ctx, decision)` (unchanged, private) and the new `stashSpokenPosition(ctx, position)` each write their half. A write for the context already in the slot fills its half and keeps the other. A write for any other context replaces the slot with a fresh record, which drops an orphan an aborted expansion left. The intro var and a number var can therefore resolve in either order in one expansion, and a pack that names a number var twice writes the same live value twice.
- **One taker.** `takeIntroDecision(ctx)` becomes `takeReadoutStash(ctx): { intro: IntroDecision | null; position: number | null }`. It clears the slot whatever the caller then does, and returns both halves `null` for a fire whose expansion stashed nothing: an imperative `fire(id)` whose script names no such var, a voice whose script names none, or a fire whose own stash was orphaned. `commitIntroDecision` is unchanged and still takes the intro half. The rename is the honest name for a slot that is no longer only the intro's; `takeIntroDecision` has no caller outside this file and its tests (its doc comment's "for `position.ts`'s gate" is stale since #1722 moved that gate onto the builder).
- **The writers.** The stash's number is written by whichever resolver decided that the line states the player's race position: a number var writes the number it speaks, and a var or case key that states the position in words writes the position its words state. Each writes exactly when it resolves to something to say, never when it returns `null`:
  - `positionReadout.number` (the overtake readouts' number, and the one #943, #1756 and #623 speak through);
  - `position.number`, race branch only. Its qualifying branch speaks the lap's frozen result, which the window never covers, and the lap call does not consult the window there (decision 4);
  - `raceStatus.number`;
  - `raceStatus.stillLeading`, which writes 1: "We're still leading the race." (or "…our class." in a multi-class race) states P1 in the spoken projection;
  - `caution.racePosition`. A position past `POSITION_NUMBER_MAX` (64), or an unknown one, returns `null` and writes nothing;
  - in #623, the `startReview.grade` case, which writes 1 when it resolves to `heldLead` ("Clean getaway from pole. We're still out front."); its other grades speak `positionReadout.number`, which writes for them. That writer is #623's to build; this issue provides `stashSpokenPosition` for it.

  `stashSpokenPosition` is exported for these resolvers and for tests, and is documented as theirs alone. With these writers every first-party line that states the position stashes it, so a claim or a stamp with no number (decision 4) covers only a third-party script that leaves the position out.
- **Why a resolver may write the stash, a case resolver included.** Vocabulary is otherwise a pure read, since a pack may place it anywhere in a body and a frame or an abort can discard the expansion. The stash is the #1138 exception and stays safe under that rule: it belongs to the one fire whose context keys it, and is committed only by that fire's own gate. An expansion that aborts leaves an orphan the next gate, holding another context, refuses. A body that resolves the writer and then drops the clause is not an orphan: the fire reaches its own gate with the number stashed, the first residual below. A case resolver is a resolver of the same fire, so the same holds for it.
- **What the number is, and two residuals.** It is the position the expansion resolved, which is what the line says in every first-party voice.
  - A third-party script that wraps a number var in an optional clause, in a voice with no clip for that position, resolves and stashes the number and then skips the clause, so the window records a number the driver did not hear.
  - A fire replayed after a cut keeps the number and time of its first admission. It is never asked its gate again (`WaitingFire.admitted`), so its re-expansion's stash is an orphan no gate takes, and the replay may say a number that has since moved.

  The record is informational (decision 1), so either costs nothing but a Snapshot field that is a moment out of date, with one exception: under a `stamp` the first residual also holds the 20-second window with a number that was not said, so one ordinary readout in the next 20 seconds is dropped. No first-party script reaches it. (Both residuals amended 2026-11-30 after #1861's second read; an independent judge upheld them as accepted.)

### 4. One builder option, `window`, replaces `claimsWindow`

`PositionReadoutSpeakGateOptions` gains `window?: (ctx: ScenarioContext) => PositionWindowMode`, with `type PositionWindowMode = "claim" | "stamp" | "none"` exported beside it, and loses `claimsWindow`. The default is `() => "claim"`. `window` must be a pure read of the fire, like `refuses`.

The gate, in order:

1. **Take the fire's stash** (`takeReadoutStash(ctx)`), whatever happens next, so a refused fire leaves nothing behind.
2. **Refuse on pit road or out of the car** (#1722).
3. **The contract's own refusal** (`refuses`), if any.
4. **The window**, by `window(ctx)`:
   - `"claim"`: `tryClaimPositionAnnouncement(Date.now(), stash.position)`, refusing the fire when the window is held. A claim with no stashed number (a third-party script that leaves the position out) still claims and records `null`, exactly as today, so no readout's admission changes.
   - `"stamp"`: never refuses. When `stash.position` is a number, `stampPositionAnnouncement(Date.now(), stash.position)`; when it is `null` (again only a script that leaves the position out), both window values stay as they were. A line that did not state the position must not hold back the readout that would.
   - `"none"`: neither asks nor records.
5. **Commit the intro half** (`commitIntroDecision(stash.intro)`) and admit.

Every refusal still comes before anything is recorded, in every mode. The asymmetry between a claim and a stamp with no number is deliberate: a claim is a readout asking for its turn, which it always did by time alone, while a stamp is a news line imposing its turn on others, which it may do only for a position the driver heard.

The default `description` keeps describing a claim ("…no other position readout has spoken in the last twenty seconds; speaking this one starts that window"). A contract whose `window` can answer `"stamp"` or `"none"` passes its own sentence, as the lap call already does, since a stamping gate is never refused on the window and its published sentence must not say it is.

So `PositionReadoutSpeakGateOptions` is a union, and passing `window` requires `description`: `{ refuses?; description?: string; window?: undefined } | { refuses?; description: string; window: (ctx: ScenarioContext) => PositionWindowMode }`. A contract that leaves `window` out claims and may take the default sentence; one that names a mode states its own, and forgetting it fails `pnpm typecheck`.

Each gate's value:

| Contract | `window` | Number from |
| --- | --- | --- |
| `pit-crew.overtake-gained-position`, `…-lost-position` | default (`"claim"`) | `positionReadout.number` |
| `pit-crew.race-status` | default (`"claim"`) | `raceStatus.number`; 1 from `raceStatus.stillLeading` on the leader line |
| `pit-crew.position-change` (the lap call) | `(ctx) => isRaceFire(ctx) ? "claim" : "none"` | `position.number`, race branch |
| `pit-crew.caution-position` | `() => "stamp"` (decision 6) | `caution.racePosition` |
| #943's pitted-cars line, #1756's pit-stop line, #623's start review | `() => "stamp"`, in their own issues | `positionReadout.number` |

The lap call's qualifying branch is `"none"` rather than a claim, because its qualifying readout never consulted the window, as today's `claimsWindow: isRaceFire` says. An imperative `fire(id)` of the lap call carries no event, so `isRaceFire` reads false and it records nothing, as it never did.

### 5. The intro is committed only from a stash

Unchanged from #1138 and carried over from the #943 spec: a line whose script says the "We're currently" clip directly (the caution call, the race status, and #943's, #1756's and #623's lines) records no intro decision, and the gate never asserts one in code. The next readout's bare-or-full choice (#603) then does not count that line, which errs toward the full intro. A stamp touches `lastPositionAnnouncedAt` and `lastPositionAnnouncedPosition` only, never `lastIntroAt` or `lastSpokenPosition`.

### 6. The caution call stamps

The caution sequence's last-lap position call moves onto `buildPositionReadoutSpeakGate` with `window: () => "stamp"`:

- `refuses: (ctx) => !stillOut.admit(ctx)`, the family's "the full-course caution is still out" check, which is a pure read of the caution phase;
- `description`: its current sentence, unchanged ("Re-checked at speak time: the driver is in the car and off pit road and the full-course caution is still out."), so the generated pack reference does not move;
- its `where:`, weight, family, max wait (20 s), `endsOn` and script are unchanged.

The builder already asks pit road first and then the contract's refusal, which is the order the call's hand-written gate asks them in today, so its admission is unchanged. What it gains is the window record, and the shared gate's take-the-stash-first discipline: a pack that names `positionReadout.intro` in this call now has its decision committed on admission and cleared on refusal, where today it is left for the next gate to discard.

**Stamp, not claim, because the call is one-shot news.** It fires once per caution, at one checkpoint (`caution.lastLapCheckpoint`), and the caution family is queueable by standing ruling: nothing in a caution sequence is dropped for a busy bus. A claim would add a refusal on the window to a line that must not be lost, which is the reason #943, #1756 and #623 stamp. In practice a claim would almost never refuse here, since no other position line speaks under a full-course caution: the lap call and the race status refuse it in `where:` and at speak time (#1171), the overtake diff is silent under it, and the three news lines above refuse it too. But a refusal that can almost never fire is still a published "no other position readout in the last twenty seconds" clause on a line whose whole job is to be heard, and the stamp says what Niklas decided without it. It also makes every line in this family behave alike: news stamps, ordinary readouts claim.

## What a driver hears differently

Only the caution call's change is audible, and only rarely. After the call, an overtake readout ("We're currently P6.") that would land within 20 s of it is now dropped; the overtake reaction ("Nice pass.", when it rolls) still plays, and the next readout after the window states the position as usual. The lap call and the race status cannot land in that time, because the lap that ends the caution is refused for both (`wasCaution`).

When it happens: the call is spoken about a third of the way into the last caution lap and the green follows at the line, so on most tracks the 20 s have passed before the first racing pass can be confirmed (the overtake hold is 3 s). It is heard when the call itself was late, queued behind the one-to-go and Green Held lines for up to its 20 s max wait, or cut by the CRITICAL restart call and replayed after it (the stamp is made at its first admission), or on a very short oval where a caution lap takes little more than 20 s. Everything else is unchanged: no line says anything different, and every line that spoke before still speaks, apart from that readout.

So a changelog fragment is due: an **Improvements** fragment, low weight (about 20), since the change is a refinement a driver will rarely notice. Draft text, for approval with the PR:

> The position call on the last caution lap now counts as a position call, so a pass straight after the restart no longer repeats your position right after it.

The website's caution section (item 7, "Your position on the last lap", in `docs/actions/audio-voice/pit-crew.md`) gains one sentence in the same PR: "Like the other position calls, it holds the next twenty seconds: a pass straight after the restart gets its reaction but not a second position call."

## Serving the three consumers

- **#943 (pitted-cars line)** and **#1756 (pit-stop line)** each speak `pool:position-intro-worse/currently` + `{{positionReadout.number}}`, so the number var stashes the live position and their `window: () => "stamp"` gate stamps it. Neither asks the window, and neither records an intro decision. Both specs' tests ("an ordinary readout 5 s later is refused", "the window's record holds that number") are served by decisions 2–4.
- **#623 (start review)** stamps the same way, at `WEIGHT.NORMAL` so a tie with a CHATTER readout plays the review first and its stamp then refuses the readout. Six of its seven grades speak `positionReadout.number`, which stashes the live position. The seventh, `heldLead` ("Clean getaway from pole. We're still out front."), states the position in words, so the `startReview.grade` case stashes 1 when it resolves to it (decision 3), and a held pole stamps 1 like any other grade: no lap call or overtake readout says "P1" in the 20 s after it.

## Amendments to other specs

Each is a one-time edit on `master`, in the same `docs(specs)` commit as this spec.

- **#943 (`2026-11-22-issue-943-pitted-car-gains.md`):**
  - decision 7 keeps its heading and its body becomes one sentence: "The shared position window, its number, the stash's number and the `window: (ctx) => "claim" | "stamp" | "none"` option are #1861's (`2026-11-30-issue-1861-numbered-position-window.md`); this line uses `window: () => "stamp"` and builds none of it." The paragraph after its list ("The window and its reader are reported by `readPositionReadoutDebugState()`…") goes too;
  - Affected artifacts: the `position-readout.ts` bullet and the "number vars and gates in `position.ts`, `race-status.ts` and `caution.ts`" bullet are removed, and so is the rules bullet "`race-engineer-callouts.md` describes the numbered window.";
  - Testing: the whole "Unit, the window" block is removed. Its "Unit, audio" case "it stamps the window with the number it says, so an ordinary readout 5 s later is refused" stays.
- **#1756 (`2026-11-22-issue-1756-pit-stop-losses.md`):**
  - the Dependencies bullet on the window's redesign is replaced whole by: "**The shared position window's redesign**, owned by #1861 (`2026-11-30-issue-1861-numbered-position-window.md`), which lands before this issue: the window records the number it covers, the gate builder takes `window: (ctx) => "claim" | "stamp" | "none"`, and the per-fire stash carries the number. Nothing of it is built here.";
  - Affected artifacts: the `position-readout.ts` clause ("the numbered window and the `window` option, unless #943 added them") is removed.
- **#623 (`2026-11-29-issue-623-race-start-review.md`):**
  - the `speakGate` bullet: "stamps it with the position the fire's stash holds: the number `positionReadout.number` wrote, or 1 from the grade on `heldLead`";
  - the readout paragraph after the vocabulary names `startReview.grade` as the stash writer for `heldLead`, which stashes 1 when the case resolves to it;
  - the closing sentence after the script: "`heldLead` states the position in words; the grade case stashes 1 for it, so it stamps the window like the other grades.";
  - Testing, Unit audio: "a held pole stamps 1, so a lap readout 5 s later is refused".

## Rejected

- **Keeping `claimsWindow` and adding a `stampsWindow` flag.** Two booleans give four combinations, one of which (claim and stamp) means nothing. One three-valued answer per fire cannot say something meaningless.
- **Reading the number fresh in the gate.** The gate runs after the expansion; a fresh `getLivePosition()` there can differ from the number the vars resolved a moment earlier, and the window would record a number nobody said. The stash is the one record of what this fire's body resolved.
- **A stamp with no number still stamping the time.** It would hold back the readout that says the position on the strength of a line that did not say it.
- **A claim with no number refusing to claim.** It would change when a pack that leaves the position out speaks, which this issue does not set out to change.
- **Only number vars writing the stash.** A line that states the position in words (the race status's leader line, #623's held pole) would then hold no number, and a stamp of such a line nothing at all, so a readout could say "P1" seconds after "We're still out front." The resolver that chose the words knows the position they state.
- **`window` with an optional `description`.** A stamping gate would publish the claim's sentence, which says the line is refused on the window, and nothing would catch it.
- **The caution call as a claim.** Decision 6.
- **Calling `stampPositionAnnouncement` from the caution call's hand-written gate.** It would be a second statement of the gate's order (take, refuse, record, commit) that the builder exists to keep in one place, and the next position line would copy whichever it found first.
- **Skipping a readout because the window's number matches its own.** Ruled out on #943 (decision 6): the number is a record, never a gate.
- **Recording `isMultiClass` beside the number.** Nothing reads it, and the spoken number is already in the projection the driver heard.
- **Renaming `lastPositionAnnouncedAt` or `pendingIntro` in the debug state.** The new values are added beside them, so Snapshots taken before and after this change read alike.

## Affected artifacts

- `@iracedeck/audio-scenarios`:
  - `position-readout.ts`: `lastPositionAnnouncedPosition`, the two-parameter `tryClaimPositionAnnouncement`, `stampPositionAnnouncement`, `PositionWindowMode` and the `window` option, the stash record with `stashSpokenPosition` and `takeReadoutStash`, `positionReadout.number` writing the stash, `_resetPositionReadoutCooldown` clearing the new values, the module header's point 2 (claimed by the readouts, stamped by the news lines), and `readPositionReadoutDebugState()` returning `lastPositionAnnouncedPosition` and `pendingPosition` beside the existing keys (the stash still reported without its `ctx`);
  - `position.ts` (`window` in place of `claimsWindow`, `position.number`'s race branch), `race-status.ts` (`raceStatus.number`, and `raceStatus.stillLeading` writing 1), `caution.ts` (the call's gate on the builder, `caution.racePosition`);
  - `index.ts` (`stampPositionAnnouncement` beside `tryClaimPositionAnnouncement` in the re-export list);
  - tests: `position-readout.test.ts`, `position.test.ts`, `race-status.test.ts`, `caution.test.ts`, `overtake.test.ts`, `debug-state.test.ts` (the pinned `positionReadout` shape), `register-pit-crew.test.ts`;
  - the package `CLAUDE.md`'s `position-readout.ts` bullet (the numbered window, claim and stamp).
- `debug-state.ts` needs no edit: it calls the reader, whose shape grows by two keys.
- Rules: `race-engineer-callouts.md`: its `speakGate` bullet names the claim and the stamp and where each belongs, and gains decision 3's sentence: a var or case resolver may write the position stash because it belongs to one fire and is committed only by that fire's gate. Also a `race-engineer-callout-examples.md` index line and a `docs/race-engineer-callout-examples/1861-the-position-window-records-the-number.md` entry under *Positions, overtakes and the running order*, refining #1722, whose index line and entry gain the matching `refined by #1861` / *Later:* note.
- Website: the one sentence in the caution section (above) and the `Improvements` fragment `changelog.d/1861-caution-position-holds-the-window.md`.
- Nothing in the plugins, the scenario harness, the PI, the voice configs, the callout scripts or the clips. The gate descriptions do not change, so `pnpm generate:pack-reference` produces no diff, and no pack record moves.

## Out of scope

- Building #943's, #1756's or #623's lines. Each uses `window: () => "stamp"` in its own issue.
- Any rule that reads the window's number to skip or change a line (#943 decision 6).
- Moving the lap call's or the race status's `position.intro` / `raceStatus.intro` onto the `positionReadout.intro` decision, so they would take part in the bare-or-full choice.
- A per-voice or per-pack check that a stashed number had a clip (decision 3's residual).
- The website's claim that "the position is announced on every overtake", which the 20 s window already contradicts today; a separate docs fix if wanted.

## Testing

**Unit, the window (`position-readout.test.ts`):**

- `tryClaimPositionAnnouncement(t, 6)` records `t` and 6; a second claim inside 20 s is refused and leaves 6; one at 20 s claims and records its own number; a claim with `null` records `null`.
- `stampPositionAnnouncement(t, 7)` records `t` and 7 with the window free and with it held by a claim 5 s earlier; a claim 5 s after the stamp is refused, one 20 s after it admitted.
- Before any claim, and after `_resetPositionReadoutCooldown`, the state reads time 0 and number `null`; `readPositionReadoutDebugState()` reports `lastPositionAnnouncedPosition` and `pendingPosition`, with no `ctx`.

**Unit, the stash:**

- Intro then number, and number then intro, for one context leave one record with both halves; a write for another context replaces the record; `takeReadoutStash` clears the slot and returns both halves `null` for a context that stashed nothing or whose stash was replaced.
- Each writer stashes exactly when it returns a pool reference: `positionReadout.number` and `raceStatus.number` with a live position and with none; `raceStatus.stillLeading` stashes 1, overall and in a multi-class race; `position.number` in a race (stashes) and in qualifying (does not); `caution.racePosition` at 7 (stashes), at 65 and unknown (does not).
- A fire admitted, cut and replayed whole records the window once, at its first admission; its re-expansion's stash is taken by no gate and is cleared by the next fire's.

**Unit, the builder, per mode:**

- `"claim"` (default): with the stash holding 6 it claims and records 6; with the window held it refuses and records nothing; with no stashed number it claims and records `null`.
- `"stamp"`: with the window held it admits and records the stashed number and the time; with no stashed number it admits and leaves both values exactly as they were.
- `"none"`: with the window held it admits and records nothing.
- In every mode a pit-road refusal and a `refuses` refusal record nothing and clear the stash; the intro half is committed on admission in every mode and never on a refusal.
- Type level, in `position-readout.test.ts`: `buildPositionReadoutSpeakGate(t, { window: () => "stamp" })` carries an `@ts-expect-error` with its description ("`window` requires `description`"), and the same call with a `description` compiles; `pnpm typecheck` reaches the test file, so the assertion fails if the union is loosened.

**Unit, per gate (each with a real expansion through the engine where the family test already has one):**

- Overtake gained and lost readouts: an admitted fire with live position 6 leaves the window at 6.
- The lap call: a race fire records its live number; a qualifying fire with the window held admits and records nothing; an imperative fire records nothing.
- The race status: a non-leader fire records its number; the leader line claims with 1, and a lap call 5 s later is refused as before.
- The caution call: admitted with the window held by a readout 5 s earlier, it speaks and stamps its number; refused on pit road or with the caution over, it records nothing; with `caution.racePosition` at 65 the body is empty and nothing is recorded; its gate's published description is unchanged.
- `register-pit-crew.test.ts`, the real engine and the real default script: the caution call admitted, then an `overtake.completed` readout 5 s later is dropped at `where:` while the reaction contract still fires; 21 s later the readout speaks.
- `pnpm generate:pack-reference` leaves `pack-reference.json` unchanged.

**What Niklas would notice (manual, Stream Deck):**

- In the harness, Flags → Caution → restart with the race session and hot-lap presets still says "We're currently seven" a couple of seconds after the one-lap-to-green line, as before (a regression check: the call moved onto the shared gate).
- In an AI race with a caution, ideally on a short oval, a Take Snapshot right after the last-lap call shows `raceEngineer.positionReadout.lastPositionAnnouncedPosition` at the number of its first admission, which is the number just heard unless the call was cut by the green and replayed. A pass in the first seconds of the restart, inside 20 s of that call, gets its reaction (when it rolls) and no "We're currently"; a pass after that gets the readout as usual.
- Every other position call sounds exactly as before.
