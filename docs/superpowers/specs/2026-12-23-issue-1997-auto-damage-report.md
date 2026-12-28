# Auto Damage Report

> **Issue:** [#1997](https://github.com/iracedeck/iracedeck/issues/1997) · **Related:** #489, #612, #1067, #1211, #1288, #1996 · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Sim boundary

**iRacing-only**, all of it: the repair flags it reacts to are already a neutral event, but pressing a key so that iRacing's own spotter speaks has no counterpart to share. It lives in `plugin-runtime` and uses the iRacing key binding. The part that keeps the engineer quiet is #1996's hold, which is neutral.

## Context

`damage.repairNeeded.raised` fires when iRacing's repair bits have been set for 3 seconds, once per episode, and the engineer then says to ask the spotter for details. This presses the key for the driver instead.

What the bits tell us (#1067): they were only ever seen clearing on a repair, so a second hit on a damaged car raises nothing. They can also rise after a light contact such as a cone, where iRacing's spotter may then report no damage. That is harmless: the driver hears the truth from the source.

## Decisions

1. **A subscriber in `plugin-runtime`** on `damage.repairNeeded.raised` taps the existing Damage Report binding through the binding dispatcher. There is no SDK command for it. It is not in `race-engineer-wiring`, because the scenario harness shares that package and must never press keys.
2. **A global setting, `autoDamageReport`, default off.** New Race Engineer calls default to on, but this one sends a key press to the sim that the driver did not make, and it does nothing without a key binding. Checkbox "Auto Damage Report" in the settings window's Race Engineer card, with help text naming the limit: only the first damage, until the car is repaired. A hint shows while Damage Report has no key binding.
3. **It works with the Race Engineer switched off.** The report is iRacing's.
4. **The incident call goes first.** #1211 already publishes the damage event after the incident event of the same crash, so the incident line is starting when the damage event arrives. The press waits until no incident line is playing or waiting, for at most 5 seconds, and is then sent. After that #1996's quiet window opens, if that setting is on.
5. **The engineer's damage line gives way.** Its wording only sends the driver to the spotter. With the setting on and Damage Report bound, `pit-crew.damage-repair-needed` is held back when the event arrives. If the press reports that nothing was sent, the line is fired after all, and is then subject to its own opt-in and its speak-time gate.
6. **Only with the player in the car, on the live sim.** Checked when the press is due, not only at the event. A session change, a replay or getting out drops a waiting press.
7. **Once per event.** No retry and no timer of its own; a repaired car that is hit again reports again.

## Rejected

- **Detecting later hits from the incident count or a jump in speed.** Neither says the car was damaged. The honest limit is better than a report after every touch.
- **Default on.** See decision 2.
- **Keeping both the engineer's line and the report.** "Ask the spotter for details" while the spotter is giving them is the overlap #1996 removes.
- **A mode on the Damage Report key.** The automation belongs to no key and must work without one on the deck.

## Order of work

After #1996, whose quiet window and helper it uses.

## Out of scope

- Splitting mandatory from optional repairs, and rewording the damage line (#1067).
- An automatic report after a repair, or any other automatic report.
- A key that switches this on and off.

## Testing

- Unit, the subscriber: setting off; no binding; sent; not sent (the engineer's line is fired); waiting for the incident line, and the 5 s limit; out of the car, replay and session change while waiting; two events with a repair between them.
- Unit, the damage contract: held back only when the setting is on and the binding exists; a harness fire still plays.
- Settings: default off, `usageMeta` present.
- By hand (Niklas): hit a wall in a test session and hear the incident call, then iRacing's report, with no damage line from the engineer; hit again without a repair and hear nothing; tow, repair, hit again and hear it again; remove the binding and hear the engineer's line. Also check what the automatic press does while the iRacing chat box is open, since it is a real key press.
