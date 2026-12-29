# What a review checks

For whoever reviews a change here: `/code-review` and CodeRabbit. How a review is run, and at which level, is the `review-process` skill.

## Check on every change

1. **Sim-agnostic by default** (`.claude/rules/sim-agnostic.md`). New logic, thresholds, learned data and stores sit in a sim-neutral package, and an iRacing package only translates. No shared event payload, setting or stored file carries an iRacing variable name, enum or bit field. Name the package it should move to.
2. **The change does what its spec decided.** The spec is `docs/superpowers/specs/*-issue-<n>-*.md`, with `<n>` from the title. A difference the spec does not record is a finding.
3. **A stored or published shape stays readable.** An action's settings schema, a global setting, an event-bus payload, an action UUID, a manifest entry and a stored file are contracts: old data must still load, and a removed or renamed field needs a migration.
4. **New code has tests, and they can fail.** A test offered as proof of a fix or of new behaviour that passes with the change reverted is a finding; a test that keeps existing behaviour as it was is not.
5. **Every host gets it.** An action, a setting or a PI template reaches Stream Deck, Mirabox and Ulanzi, unless a feature flag or a rule says the host cannot.
6. **A user-facing change is documented in the same change**: the website and a fragment in `changelog.d/`.
7. **No instruction went stale.** A convention, API or workflow that a `CLAUDE.md`, a rule or a skill describes is updated with it.

## What is serious here

Worst first:

- a guard, gate or check that accepts what it should refuse: the settings window's request guard, the merge gate, a release or publish path;
- losing or overwriting a user's settings, replay markers, or learned track and fuel data;
- a crash or a blocked main thread in the plugin, or a key press that sends the sim the wrong command;
- the Race Engineer saying something wrong, or saying it too late. Silence costs less than a wrong call.

## Never report

- Formatting, import order and lint style: Prettier and ESLint own them.
- Type errors: `pnpm typecheck` runs on every pull request.
- Generated files, committed as their generator writes them: `packages/icons/preview/`, `icon-defaults.json`, `action-comms.json`, `pack-reference.json`. A stale one fails a test. Not `pnpm-lock.yaml`: a changed resolution or integrity value with no manifest change behind it is a finding.
- `as any` in a test, which is the repository's declared exception.
- A choice that a spec, a rule or a comment outside the change says is deliberate.
- A problem the change neither introduced nor touched.
- A theoretical case: one that takes several coincidences at once, an exact value only chance produces (not one a user picks, such as zero), a changed PC clock, or a caller that does not exist. Name the steps by which a user gets there, in ordinary use or through one ordinary thing at an awkward moment; if there are none, leave it out. Still report one in a security check, the merge gate or a command guard, a release or publish path, or one that could lose a user's settings.
