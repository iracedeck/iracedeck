# Tests that stay green under full-suite load

> **Issue:** [#1818](https://github.com/iracedeck/iracedeck/issues/1818) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Context

The full `pnpm test` runs about 880 files in parallel, often while other sessions build on the same machine. Six tests that pass alone every time failed in such runs on 2026-11-28/29. #1647 fixed five earlier ones one at a time. Diagnosis of this batch (measured alone, with every git process counted through `GIT_TRACE2_EVENT`) found three causes. None of them needs a bigger timeout.

1. **Whole-tree work inside a test body.** `cross-package-reach`, `website-icon-gallery`, `no-control-bytes`, `turbo-inputs` and four generator tests walk or parse the tree inside an `it`. That takes 0.5–1.7 s alone and reached 4.9 s of the 5 s default in a loaded run.
2. **Git fixtures built from chains of synchronous spawns.** On Windows each git spawn costs 30–60 ms alone and several times that under contention, and every `git commit` also starts a detached `git maintenance run --auto` child.
   - `merge-gate-reads`: 33–60 processes per `replayRebase` test.
   - `voice-pack-tag-catalog-workflow`: 162 in its origins `beforeAll`.
   - `integration-build`: 17 per test in a top-level `beforeEach` that also runs for its 40+ tests that never touch git, and 94–107 in its slowest tests.
3. **A real clock inside a scheduling assertion.** In `context-event-order` ("an input behind an appear does not wait for the input ahead of it"), the code keeps the real `performance.now()` gap between two `enqueue` calls. A ≥1 ms deschedule between them defers press 2 onto a `setTimeout(gap)` that fires after the test's `setTimeout(0)` flush. This was reproduced deterministically with an injected 1 ms gap.

## Decision

1. **Whole-tree work runs once, in a `beforeAll` with its own timeout** (60 s, as `deck-image-funnel.test.mjs` already does for #1670), and the tests assert against the stored result. That covers a positive control's planted variant too: precompute it in the hook, keyed by the control, whenever the control walks the whole tree. Work at module or `describe` scope is left alone, since no timeout covers it.
2. **Git fixtures are built once and copied.** A small test-support module, `scripts/lib/git-fixture.mjs`, offers three things:
   - The environment and config for a fixture repo: `maintenance.auto=false`, `gc.auto=0` and fixed author and committer dates.
   - A writer that builds a history (commits with files, branches, tags) in one `git fast-import` stream and returns the shas from its marks.
   - A copy of a template repo into a test's own folder. A remote URL in the copy is rewritten through the file system.

   Each file builds its template in a `beforeAll` and copies it per test. A remote is made with `clone --bare --local`, not push and clone. Setup that a describe's tests never use moves out of the top-level hooks and into the describes that use it. The spawns left in a test are the code under test's own.
3. **Scheduling assertions use a fake clock.** A test that asserts an order the code derives from elapsed time fakes `performance` and the timers, and advances them explicitly (`vi.advanceTimersByTimeAsync`). It never relies on `setTimeout(0)` racing a real timer.
4. **A larger bound only where the work is the test's own subject and cannot be shared.** One example is a test that spawns the generator it checks. The bound is the spawn's own timeout plus a margin, or a measured alone-duration times a stated factor, written next to it.

`.claude/rules/testing.md` gains a short section stating 1–3.

## Alternatives rejected

- **Raise `testTimeout` / `hookTimeout` globally.** This hides the next slow test as well as this batch, and leaves the work and its load on the machine as they are.
- **`retry` on the flaky files.** A retry turns a real defect into a slow green. #1084 showed this repo cannot tell a flake from a defect after the fact.
- **Run the scripts tests in a serial pool.** That lengthens every run to protect a few tests, and does not touch cause 3, which is not about time at all.
- **Keep each file's own fixture code and only turn maintenance off.** This removes one process per commit but leaves the 11–17-spawn chains rebuilt in every test.

## Out of scope

- #1655: `turbo-inputs` reading the typecheck guard's live probe, a race between two guards, not load.
- Any CPU-saturation load test. It froze the machine once. Load is simulated with parallel `tsc` and slow I/O only.
- Tests that are slow but sit at module or `describe` scope, or already carry an explicit bound derived from their work (`typecheck-script-coverage`'s probe, `release-hooks`, `format-staged`).

## Testing

- Each changed file passes alone with the same test count. Each moved positive control still goes red when its plant is undone.
- Per-test durations before and after, alone and in full-suite runs.
- The `qa` agent runs the full suite several times under parallel-`tsc` load and under slow-I/O load. No test in the changed files fails, and none comes within half of its bound.
- `git-fixture.mjs` has its own unit tests: deterministic shas, branches and tags as asked, maintenance off in the copy, and a remote URL rewritten.
- `context-event-order`: with the fake clock, the test passes with a 15 ms real-time gap injected between the two enqueues. On `master` that gap makes it fail.
