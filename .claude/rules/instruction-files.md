---
paths:
  - ".claude/**"
  - "**/CLAUDE.md"
  - "REVIEW.md"
  - "docs/race-engineer-callout-examples/**"
  - "scripts/claude-rules-frontmatter.test.mjs"
  - "scripts/claude-on-demand-load.test.mjs"
  - "scripts/claude-instruction-references.test.mjs"
---

# Where an instruction goes (#2112)

One question decides: when is it needed? Decided in `docs/superpowers/specs/2026-12-28-issue-2112-load-only-needed-instructions.md`.

| Needed | Place |
| --- | --- |
| In every session, or it stops harm no server or test stops | The core: `.claude/CLAUDE.md` and the few rules without `paths` |
| While a kind of file is edited | A path-scoped rule |
| At a step of the work, whatever the file | A skill, with its longer parts in files beside it |
| By a reviewer, on every change | `REVIEW.md` in the root |

- **Each rule is stated in one place**; anywhere else gets a pointer that names the file or the skill.
- **The core is held to 45,000 characters** (`scripts/claude-rules-frontmatter.test.mjs`). When something new belongs there, something else leaves. A limit is never raised to pass.
- **What a task loads on demand is bounded too (#1745).** A path-scoped rule and a package `CLAUDE.md` load whole for every task that touches their files, so neither grows by appending history. A package `CLAUDE.md`, and `scripts/CLAUDE.md`, is an overview with a ceiling of 40k characters: what the package is, its invariants and the traps the code does not show; a decision a spec or the code already records gets a pointer, not a retelling. Worked precedents live in files read on demand, behind an index (`docs/race-engineer-callout-examples/`, indexed beside the `callout` skill). `scripts/claude-on-demand-load.test.mjs` reports each package's load, bounds the Race Engineer path and `iracing-actions`, and holds every file to the ceiling, with no exceptions (#1872).
- One topic per file. A path-scoped rule loads when a matching file is read, written or edited with a tool, a new one included; a shell edit loads nothing.
- Never start a rule with a lone `---`: the loader reads frontmatter up to the next `---` anywhere, table rows included, and silently drops everything in between.
- An imported file (`@path` outside backticks) loads with the file that names it, so it saves nothing. Write a pointer in backticks.
- A file that a rule or a skill names has to exist: `scripts/claude-instruction-references.test.mjs` checks it.
