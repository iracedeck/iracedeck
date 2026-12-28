# Class of the car ahead: a part of one line, or a line by itself

A point-in-time worked precedent, indexed in `.claude/skills/callout/examples.md`: it records the code as its issue shipped it. Where it disagrees with today's code or the `callout` skill, those win; a *Later* line below names the entries that refined, corrected or superseded it.

issue #2064, on #1199's introductions. Spec: `docs/superpowers/specs/2026-12-27-issue-2064-class-of-car-ahead.md`. "Slower car ahead" or "Faster car ahead" replaces "Car ahead" while the player is catching a car of another class, and is a line of its own when no introduction will say it. Four patterns are worth copying.

**One function says which line is due.** Three contracts listen to one event. Each asks `lineDue` and speaks only when it is named, at `where:` and again in the gate, so two of them never speak for one offer. It needs the other lines' switches, so the family reads its opt-ins itself.

**An offer stays its line's.** The bus asks the contracts one after another, and the first may take an idle radio and write its state before the next is asked about the same event. So what is remembered is the offer, not only its approach: `lineDue` still names the introduction for the offer that made it.

**A case can tell the gate what was said.** The script decides whether the class is part of a line, and an older pack leaves it out. The resolver writes the key it returned to `ctx.vars`, which an abandoned `optional` clause rolls back, and the gate remembers the class only when it finds one there.

**Two facts, two memories.** The class is remembered apart from the introduction. A cut introduction may come back on a steady gap as "Car ahead"; `readmit` then takes the class back, and the line by itself may follow once.

**A reference lap is not exact.** iRacing gives each car its own, up to 1.9 % apart within one class, and the class's is that of the first car listed. So two classes within `CLASS_PACE_MARGIN` count as the same pace, and the line stays "Car ahead". #1119's faster cars behind keep counting any difference.
