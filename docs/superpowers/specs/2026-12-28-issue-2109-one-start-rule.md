# One rule for when a line may start

> **Issue:** [#2109](https://github.com/iracedeck/iracedeck/issues/2109) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Why now

Whether a line may start is asked in four places in `scheduler.ts`. Six 3.13 issues would each add a condition of their own, in up to four places each. #1996 and #1999 also design the same thing twice: something that keeps the bus quiet, with exceptions.

## Decisions

1. **A bus has a list of holds.** A hold has an owner, a weight floor and a kind. The spotter's focus floor is the first one. A fire is held when any hold's floor is above its weight, unless the hold is its own (`focusOwner`, as today) or its contract passes that kind. What makes a hold the same hold is its owner and kind, so one owner can have two of different kinds. Each kind states what a pause, a session change and `stopAll` do to it.
2. **One contract field says what a line passes:** `passes`, a list of kinds. It replaces the separate yes-or-no fields planned in #1996 and #1999. A clip played by a key press has no contract, so `PlayClipsOptions` gets the same field.
3. **One function answers for holds.** `heldBy(bus, line, weight)` returns the hold in the way, or nothing. `attemptFire`, the queue's drain, the key-press clips and the preview all ask it, so they cannot disagree. The reason in the log names the hold. The preview and a line with `whenBusy: skip` ask a stricter question as well, whether the bus is wholly free, and read it from the same list.
4. **A pause stays a refusal, not a hold.** Nothing waits for the resume (#1759). `attemptFire` is told `free`, `held` or `refused`, and only it can get `refused`, since key-press clips and the preview play during a pause today and go on doing so. While paused, a line with `playsWhilePaused` also passes every hold, as now. A clip does not.
5. **One function decides a cut by weight,** `mayCut(running, incoming)`, for contracts and clips alike. Today that test is written separately for each, and they differ on a tie: a clip cuts a line of equal weight, a contract does not. Both rules stay, stated in one place. A line replacing an older one of its own family is another matter and stays outside. #1998 adds the answer "when the line ends".
6. **Which buses carry speech is stated once.** Usage data counts a callout as heard when it starts on one of them, instead of on the voice bus by name.
7. **Nothing the driver hears changes here.** There is one hold and one speech bus until the features arrive.

## What the six issues become

| Issue | On top of this |
| --- | --- |
| #1999 | Two holds, and the pit limiter warnings pass their kind |
| #1996 | A hold no weight clears, passed by the spotter's two contracts. Opening it cuts the running line, and a timer ends it |
| #1998 | A third answer from `mayCut`, and the place where that call waits |
| #1995 | Its quiet moment is asked of the queue's drain, beside `heldBy` |
| #2002 | Nothing here: it changes what is said, not when |
| #2001 | A second speech bus. Its rule that a lighter engineer line waits while a spotter clip plays is a hold for that clip's length, with its floor one above the clip's weight |

Order: #1999, #1996, #1998, #1995, #2002, #2001. Their specs are amended to say this.

## Sim boundary

All in `audio-scenarios`, with no sim in it.

## Rejected

- **Letting each issue add its condition.** Six conditions in four places, and the drain already carries a guard against two of them disagreeing.
- **A priority number per exception.** "Clear" weighs less than the flags that must wait for it during a damage report, so weight cannot say it.

## Out of scope

- The holds, the settings and the clips of the six issues.
- Changing any weight.

## Testing

- The scheduler's tests pass unchanged.
- New: two holds of different owners, released in either order; the owner's own line under the other's hold; a line that passes one kind and not the other; a waiting line, a key press and the preview under each; `attemptFire` and the drain agree on every hold; a clip and the preview during a pause; a clip and a contract of equal weight to the running line.
- By hand: none. The scenario harness plays the spotter over a waiting line, as today.
