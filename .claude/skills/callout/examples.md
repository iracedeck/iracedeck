# Race Engineer Callout — Reference Implementations

Worked precedents, beside the `callout` skill. Consult one when a new callout needs a variation the checklist doesn't cover.

**This file is only the index. The entries live in `docs/race-engineer-callout-examples/`, one file each: find the kind of change you are making under the headings below and open the files its lines name.** Read the entry rather than working from its line (#1745).

Entries record what was wired at the time: where one names an opt-in's per-family key map, its Zod field, its checkbox row or a per-family `get<Family>CalloutEnabled` parameter of `registerPitCrew`, today that is one entry in the `@iracedeck/callout-settings` registry and the family's `enabledIn(...)` gate — steps 5 and 6 of the checklist (#1350). A line that says an entry was superseded, corrected or refined names the entry that holds today's design: read both.

## A brand-new family, end to end

- `526-track-conditions-wetness-change.md` — **Track wetness change** (#526): the end-to-end example — a new bus enum, a directional predicate and one opt-in covering several subjects.

## Session briefs, session changes and replay gating

- `542-session-start.md` — **Session start brief** (#542): snapshot-at-fire-time conditions, vars instead of `if` branches, the builder-export shape (#558), a `session.changed` trigger with `triggerDelay` (#668); refined by #871, #1284.
- `568-race-start.md` — **Race start brief** (#568): a family that replaces another per session type on the same event, clip groups reused across families, a two-branch position clause that skips when out of range; refined by #871, #1284, #1509.
- `625-setup-name-mismatch-warning.md` — **Setup-name mismatch** (#625): a warning added as a conditional clause inside the existing briefs, triggered by a user-editable regex tested against session YAML at fire time.
- `604-replay-only-session-gate.md` — **Replay-only session gate** (#604): gate on a session-YAML discriminator, not a transient telemetry flag, so a replay is silent without losing the pre-guard live-transition emits; refined by #1509.
- `871-mid-session-fresh-connect-suppression-on.md` — **Mid-session fresh connect** (#871): refines #668/#568 — the scenario `where:` rejects the self-identifying synthetic `session.changed` when the driver is already driving.
- `1284-start-briefs-wait-for-the-conditions.md` — **Start briefs wait for the conditions** (#1284): refines #542/#568 — a guessed delay replaced by a bounded `settle` on the data; a brief degrades per clause, not whole.
- `1509-a-new-subsession-is-a-session.md` — **New subsession is a session change** (#1509): refines #564/#568/#604 — session identity is `(SubSessionID, SessionNum)`; an unreadable half neither seeds nor compares.

## Start procedures and formation laps

- `480-start-light-family-window-gated-countdown.md` — **Start lights and countdown** (#480): a window-gated `SessionTimeRemain` countdown, green suppressed at the start, the caution-waving split; refined by #666, #671, #673, #829.
- `666-standing-start-countdown-window-widened-ai.md` — **Standing-start countdown widened** (#666): refines #480 — drop an over-tight proxy gate and a redundant guard; family trim partly reversed by #673, AI-capture account corrected by #829.
- `673-start-gantry-heads-up-moved-to.md` — **Start gantry heads-up on Ready** (#673): refines #666 — check which phase of a multi-bit light sequence a line belongs on before trimming bits; terse countdown marks; refined by #829.
- `829-out-of-car-countdown.md` — **Out-of-car countdown** (#829): refines #480/#666/#673 — a pre-start diff run BEFORE the replay guard, and one family's gating split between translator and scenario.
- `660-rolling-start-field-rolling.md` — **Rolling start: field rolling** (#660): a single-subject family fired off a `SessionState` ENTRY edge (into ParadeLaps) to fill the start-of-formation gap; extended by #1167.
- `657-derive-the-real-one-pace-lap.md` — **One pace lap to go** (#657): derive the moment from S/F crossings when the sim's flag bit is mis-named; gate progression calls off post-race with a state-set helper; refined by #773, extended by #1167.
- `773-pace-car-sourced-crossing.md` — **Pace-car-sourced crossing** (#773): refines #657 — track the actor that defines the moment (the pace car), with the active source re-decided every tick.
- `1167-a-rolling-start-formation-narrated-off.md` — **Rolling-start formation narrated** (#1167): extends #660/#657/#1127 — a lineup reader takes its frame of reference from the tick; a phase held as translator state.

## Flags and penalties

- `467-flag-callouts.md` — **Flag callouts** (#467): one opt-in per subject (flag colour), a scope-aware predicate (`yellow.scope`) and session-type branching.
- `669-furled-debounce-announced-only-paired-cleared.md` — **Furled debounce + cleared** (#669): debounce a transient flag-bit raise in the diff; pair a cleared line gated on an announced raise; its speak-time gate moved to `speakGate` by #1138.
- `671-waving-yellow-rework.md` — **Waving-yellow rework** (#671): refines #480 — a UI-mirroring bit's edges mean shown/not shown; a translator hold validates the cleared edge, a scenario cooldown debounces re-raises; extended by #923.
- `771-checkered-deferral.md` — **Checkered deferral** (#771): hold a whole-field flag bit until the player's own S/F crossing, with immediate-speak fallbacks where the crossing cannot be tracked; extended by #772.
- `772-two-stage-white-flag.md` — **Two-stage white flag** (#772): builds on #771 — one flag split into a raise-time heads-up and a crossing-time call, latched per episode, riding one opt-in; extended by #936.
- `923-penalty-flag-queueable-delivery.md` — **Penalty-flag delivery** (#923): one-shot penalty raises made `queueable` so a busy bus cannot lose them; structure can replace a speak-time gate; refined by #1185, extended by #1211.

## Full-course cautions

- `1127-a-narrated-full-course-caution.md` — **Narrated full-course caution** (#1127): a state machine that emits MOMENTS, not states; the lineup read live at speak time; a capture-cut fixture as the regression test; extended by #1167, #1168, #1170, #1171.
- `1168-catch-the-car-ahead-under-caution.md` — **Catch the car ahead under caution** (#1168): a level-armed episode machine, a speak gate asking "still open", a threshold in units of the field's own spacing; extended by #1170.
- `1170-leader-catches-the-pace-car.md` — **The leader catches the pace car** (#1170): a continuous measure armed by a transition that was seen; no `family`, so it never cuts "pace car's out"; extends #1127, #1168.
- `1171-gap-and-race-status-calls-quiet.md` — **Gap and race status quiet under caution** (#1171): hold a relevance model's bookkeeping at rest while the condition lasts; check it in `where:` and `speakGate` before the claim.

## Positions, overtakes and the running order

- `569-race-status-race-end.md` — **Race status + race end** (#569): a payload field as cadence anchor (`lapsSincePositionChange`), a latch-once `race.finished` event, a state-field resolver coordinating two scenarios.
- `572-invalid-lap-prefix-on-the-position.md` — **Invalid-lap prefix** (#572): extend a callout with a prefix from a new payload field, no new opt-in; `lap.completed` later became a union on the sim's own lap verdict (#1582).
- `574-overtake-gained-lost.md` — **Overtake gained / lost** (#574): extend a bus event instead of adding a shape, a physical-gap gate that postpones rather than drops, per-name driver clips with a fallback; refined by #1758.
- `588-multi-class-overtake-detection.md` — **Multi-class overtakes** (#588): key change detection on the position actually spoken (class in multi-class); skip a neighbour gate that does not translate; extended by #936, corrected by #1758.
- `597-overtake-round-trip-suppression.md` — **Overtake round-trip suppression** (#597): gate an emission on the last EMITTED value (not on what was spoken), not the per-tick baseline; seed the baseline from the starting grid slot; refined by #1758.
- `599-class-focus-in-multi-class-starting.md` — **Class focus: grid + leader** (#599): one grid-slot resolver (class slot in multi-class) feeds the race-start brief and the overtake seed; the spoken leader is the class leader; refined by #1758.
- `603-self-managed-running-order.md` — **Self-managed running order** (#603): own the order instead of re-deriving it — freeze blipped, towed or retired cars, quiet retirement gains, tune reactions by cause; refined by #697, #1758, #1742.
- `697-release-a-frozen-car-on-resumed.md` — **Unfreeze on resumed motion** (#697): refines #603 — release a frozen car when it moves again, not near a stale anchor, fixing the stuck position after a tow; refined by #1742.
- `647-pre-green-sessionstate-gate-on-the.md` — **Pre-green position gate** (#647): one pre-green `SessionState` predicate silences pre-green overtakes (no P0); its own grid read is superseded by the canonical order since #974 (`race-positions.md`); refined by #1758.
- `1722-no-position-calls-on-pit-road.md` — **No position calls on pit road** (#1722): a family-wide speak-time silence on a live state (pit road, out of the car) through one shared predicate; refined by #1861, partly superseded by #1756.
- `1756-places-gained-or-lost-in-the-pits.md` — **Places gained or lost in the pits** (#1756): one-shot news on a fact published for every outcome, stamping the window; a returned hold silences the overtake diff; supersedes part of #1722; extended by #1728.
- `1758-overtakes-detect-on-the-class-projection.md` — **Overtakes on the class projection** (#1758): corrects #588 — never detect on an official counter with its own refresh; one reader for the start grid; refines #574/#597/#599/#603/#647.
- `1742-one-reading-per-fact.md` — **One reading per fact** (#1742): every progress reader takes one line reading (a line disagreement is no teleport; a lap count is not progress); one stall reader, via the sim seam; refines #603/#697/#1572/#1548.
- `1861-the-position-window-records-the-number.md` — **Numbered position window** (#1861): the shared window records the number it covers; ordinary readouts claim it, one-shot news stamps it through the builder's `window` option; refines #1722.
- `1925-start-review.md` — **Start review** (#1925): the translator publishes facts, the contract grades them and re-grades at speak time; a case resolver stashes the stamp's number.
- `943-places-gained-on-pitted-cars.md` — **Pitted-car gains** (#943): withhold a crossing's event by its cause; extends #603, refines #597; extended by #1728.

## Race distance

- `1975-laps-to-go-marks.md` — **Laps to go** (#1975): one contract per mark from a constant the translator shares, and retiring a callout end to end; extended by #1976 and #1977.
- `1976-time-to-go-marks.md` — **Time to go** (#1976): extends #1975 — a uniform set under one opt-in is one contract with a var; extended by #1977.
- `1977-halfway.md` — **Halfway** (#1977): extends #1975 and #1976 — silences another family's mark on the same number only while it is really said.

## Opponents, gaps and traffic

- `622-opponent-pit-entries.md` — **Opponent pit entries** (#622): the first per-car array diff, burst aggregation, family-less queueing, and values stashed in `where:` for speak-time reads; extended by #936, refined by #1728, its window superseded by #1995.
- `1994-no-pit-call-for-a-car-in-sight.md` — **No pit call for a car in sight** (#1994): refines #622/#1728 — visibility judged on the road, decided where entries are counted, silent only on a gap that was read.
- `1995-gather-a-wave-and-say-a-cut-line-once.md` — **One clean call for a pit wave** (#1995): supersedes #622's window — gather first, then publish; `cutReplay` brings a cut line back once, after a quiet moment.
- `936-opponent-penalty-flags-leader-s-final.md` — **Opponent penalty flags + leader's final lap** (#936): a store/policy split, a per-episode announce, an absorb-only crossing marker; window and wording superseded by #1274.
- `1274-opponent-flags-only-for-the-cars.md` — **Opponent flags for the cars you race** (#1274, #1273): supersedes #936's window and wording — a driver-set range read live, a speak-time var reading the fire's payload; refined by #2231 (names).
- `933-gap-relevance-callouts-projection-driven-emission.md` — **Gap relevance callouts** (#933): emit by projected relevance (laps to contact), not by derivative, with episode latches, a shared cooldown; trend corrected by #1285, extended by #1572 and #1172.
- `1285-lap-scale-trend-for-the-gap.md` — **Lap-scale gap trend** (#1285): corrects #933 — decide a lap-scale announcement on a lap-scale rate; a stopped-car regime a braking car cannot enter.
- `1172-gap-calls-name-the-car.md` — **A line gains a car number** (#1172): refines #933 with #1127's pattern; the numbered branch is required; refined by #2230.
- `2230-a-name-needs-its-own-wording.md` — **A name with its own wording** (#2230): refines #1172 — a branch per wording, not one slot for both; ask for a mid-line value first; record a fact the line only implies.
- `1113-approaching-traffic-on-a-rejoin-and.md` — **Traffic on a rejoin and at pit exit** (#1113): a class-consistent arrival model, bands that alert rather than instruct, sentence pools; the rejoin half is behind a dev flag; extended by #1999.
- `1119-faster-class-approaching.md` — **Faster class approaching** (#1119): no number that is only a guess; a follow-up tied to its first call by id; refined by #1199.
- `1199-closing-car-safety-rating.md` — **Closing car's rating** (#1199): refines #1119 — offered until heard, remembered by approach id; the side read live; refined by #2064.
- `1117-briefing-on-the-class-neighbors.md` — **Briefing on the class neighbors** (#1117): a clock in the catalog over offers from `race-model`; ratings said once through the shared record; the gate refuses a line whose every clause is empty.
- `2239-the-car-ahead-after-a-pass.md` — **The car ahead after a pass** (#2239): the event says when, the live readers say who; a place between two lines on one event; a fact any line writes beside one only this line writes.
- `2064-class-of-car-ahead.md` — **Class of the car ahead** (#2064): refines #1199 — one function names the line due among three contracts; a case tells the gate what the script said.

## Lap times, sectors and corner names

- `555-lap-time-best-lap.md` — **Best lap time** (#555): a new `lap.completed` event with a rich payload, a plugin-owned snapshot cached from the event, a figure composed from vars; the builder-export shape (#558); refined by #1688.
- `1571-fastest-lap-of-the-race-and.md` — **Fastest lap of the race + every lap** (#1571, #1163): one per-car record kept by the translator across the replay wipe; one rule for which callout speaks for a lap; refined by #1688.
- `1688-lap-times-to-the-thousandth.md` — **Lap times to the thousandth** (#1688): refines #555/#1571 — add a new var pair rather than move a published var in place; a clock and its fraction round alike.
- `888-corner-name-callouts.md` — **Corner names** (#888): an open-vocabulary clip set from a bundled dataset (its credit is a grant condition) and a speed-scaled lead-point trigger, once per marker per lap; extended by #1573.
- `1573-sector-starts-in-practice-and-test.md` — **Sector starts in practice and test** (#1573): extends #888 — a second marker set on the corner names' sweep via one extracted module; amended by #1676; extended by #1572.
- `1676-corner-and-sector-calls-that-come.md` — **Corner and sector calls due together** (#1676): amends #1573 — both heard, ordered by publication and the queue under one max wait, instead of a clearance.
- `1572-sector-comparison-at-the-line.md` — **Sector comparison at the line** (#1572): one progress step feeds two diffs, facts in the translator and policy in the catalog, a follower speaking after the lap lines; refined by #1742 and #2251.
- `2251-pace-against-the-cars-around-you.md` — **Pace against the cars around you** (#2251): refines #1572 — a new meaning is a new contract, memory per line, a check asked in the selection and the gate.

## Pit road, pit service and the pit limiter

- `476-pit-readback.md` — **Pit readback** (#476, #481): compositional scenarios (several pools per fire) and the snapshot-at-fire-time pattern; refined by #2157.
- `479-pit-service-status.md` — **Pit-service status** (#479): a per-target opt-in across eight subjects and sentinel suppression (`*` → None); extended by #951.
- `951-repeat-an-uncorrected-state-until-the.md` — **Pit-box positioning nags** (#951): extends #479 — repeat a latched, uncorrected state until fixed, on its own event and NOT in its transition sibling's family.
- `474-autofuel-announced-when-it-is-switched.md` — **Autofuel switched** (#474): announce at a moment where the cause is knowable instead of guessing who flipped a shared bit; a sibling subject gets its own event; refined by #1869.
- `655-pit-window-open-closed.md` — **Pit window open/closed** (#655): a telemetry boolean as a `{ from, to }` event, two directional scenarios under one opt-in and family, race-gated in the diff (its replay term went in #1324).
- `600-pit-box-count-in.md` — **Pit-box count-in** (#600): a callout driven by a derived continuous distance, banded thresholds, and entry seeding so joining mid-band never speaks a passed mark; its track-length cache moved by #1758.
- `634-track-type-conditional-emission.md` — **Track-type-conditional pit entry** (#634): reuse an event but branch the edge the diff emits it on by track type (dirt-oval drive-in vs approach zone); extended by #650, refined by #1728.
- `650-re-entry-cooldown-on-the-approaching.md` — **Approaching-pits re-entry cooldown** (#650): extends #634 — a time window keeps one physical approach that bounces its edge from re-announcing; refined by #1728.
- `1728-pit-entries-confirmed.md` — **Confirmed pit entries** (#1728): an ambiguous edge opens an episode; refines #622/#634/#650, extends #943/#1756; extended by #2034.
- `639-capability-gated-callout.md` — **Capability-gated limiter callouts** (#639): gate on a car capability read from the PRESENCE of a `dc*` field; the wording problem was later solved by #1051's second family.
- `1051-pit-limiter-pit-speed-two-families.md` — **Pit limiter / pit speed families** (#1051): a gate on wording becomes a second family split by remedy; a negated fail-safe predicate fails loud; corrected by #1407, #1548; refined by #2157.
- `1407-limiter-dropped-ends-at-the-pit.md` — **Limiter dropped ends at pit exit** (#1407): corrects #1051 — `endsOn` ends a line only true while a state holds; a frame's `cut` tail abandons it audibly; extended by #2034.
- `1548-a-gate-reads-the-signal-its.md` — **Limiter gates read the engaged bit** (#1548): corrects #1051 — a gate reads the signal its trigger's emitter reads (`EngineWarnings.PitSpeedLimiter`); extended by #1742.
- `2157-an-urgent-line-out-of-a-recap.md` — **Limiter reminder out of the readback** (#2157): refines #476/#1051/#1869 — an urgent step gets its own contract, one below the flags with `interrupt`; check what used to wait behind the long line; extended by #2034.
- `2034-a-call-taken-back-when-you-stay-out.md` — **Pit entry taken back** (#2034): extends #1407/#1728/#2157 — a call made on a guess ends on its own event, silent after a finished line; a frame of its own gives the cut its own words.
- `1108-tire-wear-report-after-a-pit.md` — **Tire wear after a stop** (#1108): read a box-only value at its settled tick, gate on how the car reached the stall, publish behind another event on the same tick; refined by #1185, extended by #1211.
- `1180-empty-pit-stop-release.md` — **Empty pit stop release** (#1180): infer a state the sim never reports, bounded to the captured shape; hold a line on the consumer so a one-tick state goes unsaid.

## Fuel

- `838-laps-of-fuel-left-estimation-callouts.md` — **Laps of fuel left** (#838): a continuous estimate as once-per-stint crossings with a margin and refuel re-arm; a numeric setting read through a live closure; refined by #866, #934, extended by #1702.
- `866-estimate-vs-race-length-gating-on.md` — **Fuel vs race length** (#866): refines #838 — suppress a pit call the race can't use, layered by what each format knows; its post-margin comparison superseded by #1405; extended by #880, #1702.
- `880-timed-race-coverage-estimate-positive-reassurance.md` — **Timed-race coverage + reassurance** (#880): estimate laps the sim doesn't give; speak a suppression as one positive line; leader bound superseded by #1405; refined by #934, extended by #936, #1702.
- `1405-fuel-race-coverage-at-the-finish.md` — **Fuel coverage at the finish** (#1405): refines #866/#880 — one end-of-race crossing model with each consumer's own fallback; coverage judged on the raw tank; extended by #1702.
- `1702-the-fuel-countdown-in-every-session.md` — **Fuel countdown in every session** (#1702): extends #838 — the first user-selectable session filter, on the Race Engineer side, and a qualifier field on `SessionClass`.
- `934-oval-pit-wording.md` — **"Pit" on ovals** (#934): refines #838, #880 — wording by track is a script `if` on `track.isOval`, not a contract.

## Incidents and damage

- `489-damage.md` — **Damage** (#489): a single-subject family with debounced rising-edge detection in the diff; later made queueable with a speak-time gate (see #1211).
- `776-beyond-counted-laps-suppression-on-the.md` — **Beyond-counted-laps invalidation** (#776): extends #567 — keep a raw-telemetry distinction a clamped snapshot field would collapse, and gate on it fail-open.
- `922-value-driven-point-count-clause-on.md` — **Incident point-count clause** (#922): refines #530 — speak the detected value in an optional var clause, never a constant baked into wording; value source corrected by #938.
- `938-incident-value-announcements.md` — **Incident value announcements** (#938): validate the sim model with a full-rate capture, then speak the authoritative table value instead of reconstructing deltas; refined by #1122.
- `1122-the-incident-count-bounds-the-incident.md` — **Incident count bounds the type** (#1122): refines #938 — a signal that cannot lie (the count) checks one that can (the type byte); extended by #1211.
- `1211-incident-and-damage-lines-wait-for.md` — **Incident and damage lines wait** (#1211, #1288): one-shot edges queue, a speak-time freshness gate per kind of news, order from a translator hold plus `queueBehind`; refined by #1185.
- `1979-incident-ahead.md` — **Incident ahead** (#1979): when a name inside a sentence may be missing, branch on whether the voice recorded it (`recordedBases`).

## Scheduling and delivery: weights, interrupts, the queue and speak-time gates

- `651-interpreter-scheduled-imperative-engine-exclusive-focus.md` — **Spotter engine + focus floor** (#651): an imperative engine the interpreter schedules, a focus floor held while a car is alongside; `pool:` clips since #1718; refined by #867, extended by #1999.
- `652-weighted-interpreter-scheduling.md` — **Weighted scheduling** (#652): a tunable `weight` with named bands, `interrupt` / `queueable` instead of priority/preempt, a focus weight floor; pending slot replaced by #1185; refined by #867.
- `867-proximity-weight-band.md` — **PROXIMITY weight band** (#867): refines #651/#652 — a band above CRITICAL for a call that must always be heard, urgency split across two scenarios of one engine; extended by #923.
- `646-terse-time-sensitive-callout-that-must.md` — **SUPERSEDED: count-in vs readback** (#646): superseded by #758, which reversed the pairing; only `queueable: false` on the count-in survives — do not copy its weights.
- `758-countdown-outranks-the-readback-resume-from.md` — **Countdown outranks the readback** (#758): reverses #646 — `resumable` continues a cut fire mid-sequence; `pendingHoldMs` stops a displaced line stuttering into gaps; refined by #1681.
- `1138-a-contract-level-speak-time-gate.md` — **Contract-level speak-time gate** (#1138, #1137): whether to speak at all is the contract's `speakGate`, not a script `if`; a cooldown claim commits only where the line will play.
- `1185-a-bounded-queue-replaces-the-one.md` — **Bounded queue** (#1185, #1288): replaces #652's pending slot — replacement by `supersedeGroup`, not weight, a max wait, a clear on session change; lists the groups in use; refined by #1681.
- `1681-a-cut-line-keeps-its-due.md` — **A cut line keeps its due time** (#1681): refines #1185/#758 — one clock for expiry, order and cap; an expired newcomer refused; `dropWhenCut` for a summary that must not replay.
- `1869-a-line-that-corrects-a-long.md` — **A correction waits out the line it corrects** (#1869): refines #474 — a heavier line takes the max wait of the lighter one it follows, and a `speakGate` keeps it from going stale; refined by #2157.
- `1999-hold-routine-lines-before-a-coming-call.md` — **Lines held before a coming call** (#1999): extends #651/#1113 — a neutral "it is near" event, a kind of bus hold with a limit, exceptions through `passes`; extended by #1996.
- `1996-quiet-while-another-voice-talks.md` — **Quiet while another voice talks** (#1996): extends #1999 — a timed hold no weight clears that also cuts the playing line, and keeps a flag that is not `queueable` (`waitsFrom`).
- `1998-a-cut-waits-for-the-last-words.md` — **A cut waits for the last words** (#1998): refines #652/#867 — a third answer to "may it cut", a place ahead of the queue, and words settled when the call starts.

## Code-owned audio: SFX cues, key presses and acknowledgments

- `912-first-sfx-cue.md` — **Pit speeding tick** (#912): a cue that is not a scenario — an imperative repeating tick on a channel chosen by what contends with it, a level-driven episode that must always end.
- `1161-a-one-shot-code-owned-cue.md` — **Pit exit beep** (#1161): a one-shot code-owned cue on its own channel, gated by positive reads of the edge's own tick, with none of #912's episode machinery; mirrored by #1272.
- `1272-one-signal-out-of-a-shared.md` — **Limiter-on beep** (#1272): mirrors #1161 — move one signal out of a shared silent seed rather than widen an exception; silence only the window that is noisy.
- `466-telemetry-readout-on-a-key-press.md` — **Telemetry readout on a key press** (#466): a deck action publishes a bus event instead of `fire(id)`, gated on the master alone; contract options chosen by reading the scheduler.
- `554-ui-side-acknowledgment-race-engineer-toggle.md` — **Race Engineer toggle ack** (#554): a deck button speaks its own confirmation outside the scenario engine, bypassing the master gate in flight; since #1698 via the engine.
- `554-sdk-connection-ack-telemetry-connect-radio.md` — **Telemetry-connect radio check** (#554): a non-bus signal (SDK connection) drives a one-shot line, deduped across action instances; since #1696 via the engine.
- `1696-a-code-owned-line-played-by.md` — **Code-owned line through the engine** (#1696): refines #554 — a line played by path goes through the engine's `playClips`, so the scheduler sees it and a brief cannot cut it; refined by #1698.
- `1698-a-key-press-acknowledgment-cuts-in.md` — **Key-press ack cuts in** (#1698): refines #554/#1696 — an ack interrupts through the scheduler; no plugin-played Voice line is left beside the engine.

## Voice packs, scripts and clips

- `1064-callout-scripts-move-into-the-voice.md` — **Scripts move into the voice pack** (#1064): the contract/script split along the axis each half changes on, `case` for a multi-way choice, the frame as a contract field; extended by #1065, #1138.
- `1065-migrate-the-whole-callout-catalog-to.md` — **Whole catalog to pack scripts** (#1065): finish a half-migration — one shape, one procedure, a within-pack coverage check replacing one the format invalidated; extended by #1138.
- `1066-document-the-voice-pack-format.md` — **Voice-pack format documented** (#1066): generate the half of the reference that would drift, hand-write the half that decides; the harness as the audition path; `lint:pack`.
- `1187-temperature-figures-recorded-with-the-word.md` — **Temperatures recorded with "degrees"** (#1187): delete a clip join rather than tune it — each figure is one clip carrying its unit word, leaving one conditioned seam.
- `2178-one-take-per-driver-name.md` — **One take per driver name** (#2178): reword the line so one recording of an open-ended value fits everywhere; an opener inside its value's `optional`; one list for sounds the same, another for close enough.

## Adding an entry

Every new callout, and every change that establishes a new pattern, adds in the same change one file `docs/race-engineer-callout-examples/<issue>-<slug>.md` (no leading zero, then lowercase words joined by single hyphens) and one line in one group above; when no heading fits, add one named for the kind of change. The file is `# <title>`, a blank line, the pointer line `` A point-in-time worked precedent, indexed in `.claude/skills/callout/examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or the `callout` skill, those win; a *Later* line below names the entries that refined, corrected or superseded it. ``, a blank line, then the entry: the issue, the pattern it established and the reusable lesson. The index line is `` - `<file>` — **<short name>** (#<issue>): <the pattern, in one clause or sentence>. ``, kept under about 250 characters; it names any entry it refines, corrects, supersedes or extends, and the older entry gets a note pointing at it in two places: its index line (`refined by #<n>`, `corrected by #<n>`, …) and one last paragraph of its file, `` *Later:* #<n> refined this — see `<file>`. `` (several as `` *Later:* #<n> refined this (`<file>`); #<m> corrected its <part> (`<file>`). ``), extended when the next one lands. `scripts/claude-on-demand-load.test.mjs` checks that this index and the folder match. Never put the entries under `.claude/rules/`, which loads whole.
