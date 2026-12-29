# Review findings are fixed by how likely they are

> **Issue:** [#2212](https://github.com/iracedeck/iracedeck/issues/2212) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Why

The rules ask one question of a finding: is it true? `gates.md` and the `issue-lead` skill then say to fix every finding that holds, nitpicks included, and the #1528 judge rules on the same question. A finding that needs the PC clock set back a day is true, so it gets code and tests.

All 86 findings of CodeRabbit's PR reviews on the 50 newest merged PRs (2026-12-26 to 12-29) were read and sorted by hand, from their text and the replies, without testing each one. 33 were about the app's behaviour: 7 happen in ordinary use, 6 are unusual but will happen to someone, 20 are theoretical. At least 10 of the 20 were fixed.

Niklas, 2026-12-29: "We should assess how likely something is to happen in ordinary use — I bet anything can be broken if really tried."

## Decision

**Two questions, in this order.** Does the finding hold in the code? Then: how would a user run into it? The answer names the steps, and the steps pick the row:

| How likely | What we do |
|---|---|
| **Ordinary use:** a normal race, session or settings change | Fix |
| **Unusual, but someone will hit it:** one ordinary thing at an awkward moment | Fix if small, otherwise decline or propose an issue |
| **Theoretical:** several coincidences at once, an exact value, a changed PC clock, or code nobody calls that way | Decline in one line: no fix, no issue |

"Small" means inside the change's scope and without new state. Between two rows, take the more likely one.

**The exception.** Likelihood is no reason to decline a finding about:

- a security check, such as the settings window's request guard;
- the merge gate or a command guard;
- a release or publish path;
- anything that could lose a user's settings.

The first three can be hit on purpose, or fail with nobody watching. The last cannot be undone. Such a finding can still be declined because it does not hold.

**The judge stays, with the same question.** A finding declined as theoretical goes to the #1528 judge like every other decline. The judge gets the table and the exception, and rules on such a decline by trying to name an ordinary way to reach the problem. It overrules when it finds one, or when the exception applies. It does not overrule because the mechanism is real.

**Wrong text and weak tests are handled as today.** A wrong sentence is wrong for every reader, and a test that cannot fail protects nothing, so likelihood does not apply to either.

**It covers every review:** `/code-review`, the second read, the CodeRabbit CLI and CodeRabbit on the PR.

## Where it lives

- `.claude/skills/review-process/SKILL.md`: the table, the exception and what "small" means, stated once, in *Report only*.
- `.claude/skills/issue-lead/SKILL.md`: step 7's judge brief gains the question. Step 10's "Fix every finding that holds, nitpicks included" becomes a pointer to the table.
- `.claude/skills/issue-lead/gates.md`: the same sentence, the same pointer.
- `.claude/skills/second-read/SKILL.md`, step 5: its two "holds" rows become a pointer to the table. **The reviewer's brief does not change.** It was measured as it stands, and it already reports how far a finding reaches instead of filtering on it, which is what the table needs.
- `REVIEW.md`, *Never report*: a case that takes several coincidences, an exact value or a caller that does not exist, unless it is one of the four exceptions. This reaches `/code-review` and CodeRabbit.

## Alternatives rejected

- **Only tell the reviewers not to report such cases.** They would still slip through, and the rules would still say to fix them.
- **Let the author decline a theoretical finding without the judge.** Cheaper, but calling your own bug theoretical is the easy way out that #1528 closed.
- **Weigh severity instead.** 81 of the 86 findings were Minor and the other five Trivial, the ordinary ones included, so severity separates nothing.
- **File the declined ones as issues.** That moves the work to the backlog, where nobody should do it either.

## Costs

With about 10,000 installs, some of what we call theoretical will happen to someone. The usual result is one missed or repeated call, which we accept.

## Out of scope

- When CodeRabbit reviews a PR again (#2213).
- The review levels, which reviews run, and the second read's brief.
- Open issues that hold leftovers of earlier reviews. They are not re-sorted here.

## Sim boundary

None: instructions only, no code.

## Testing

- The tests that check the instruction files stay green (`pnpm test scripts`).
- **The judge, before the PR.** One fresh judge with the new brief gets six findings from the 86 as if they had been declined as theoretical: two ordinary (the replay speed after a pause from iRacing's own bar, PR 2174; gap calls that go quiet while a gap closes fast, PR 2126), three theoretical (the clock set back, PR 2161; the exact 2 % class pace, PR 2169; both profile switches failing, PR 2053) and one under the exception (the catalog redirect, PR 2103). It has to overrule the two ordinary ones and the exception, and uphold the other three. If it does not, the brief is reworded and run again.
- **After ten PRs,** the `Judged declines` lines show whether theoretical findings are declined and how often the judge overrules.
