> **Issue:** [#2094](https://github.com/iracedeck/iracedeck/issues/2094) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# A replay profile during a live session

## Amended 2026-12-28, after the architecture review

Where this section and the text below differ, this one holds.

1. **Two profiles are remembered, one for each reason,** and never one for both: the profile from before the replay, which decision 6 returns to, and the one from before the first automatic switch, which decision 9 returns to when iRacing closes. Closing during a replay uses the second and forgets the first.

## Amended 2026-12-29, for the camera tool (#2197)

Where this section and the text above or below differ, this one holds. What the driver sees does not change.

1. **One question, not one per reason.** `HostSim` gets `getScreen()`, which answers `"replay"`, a later screen, or `null`, instead of `isReviewingReplay()`. The answer for a replay is worked out exactly as decision 1 says. The camera tool (#2197) becomes the second answer without a new method.
2. **A closed list in `app-constants`,** beside the session kinds, holds each screen's setting key, label, wait and priority. The replay's wait is the 1 s of decision 2.
3. **One rule for coming back.** The reactor keeps the screens it has switched for in order, each with the profile the deck had before it. Leaving the top one returns the deck to that profile, or to the new session's when the session kind changed meanwhile (decision 6). If a lower one ends first, the deck stays, and the one above takes over the profile the lower one remembered. A deck the driver moved by hand stays (decision 7). The profile from before the first automatic switch is still kept apart, for iRacing closing.
4. **Tested** with two screens from the start, the second a made-up one: ended in either order, a session change under both, and iRacing closing under both.

## Problem

The automatic profile switch (#1111) treats only a saved replay as a replay. A driver who opens the replay during a practice, a qualifying or a race stays on that session's profile. #1111 decided that on purpose (its Decision 2): a quick look at an incident would swap the deck twice in a few seconds. Drivers who review a lot want the swap, so it becomes a choice, off by default. That decision stands for everyone who doesn't make it.

## What tells a replay from the garage

iRacing reports `IsReplayPlaying` as true whenever the driver is out of the car, sitting in the garage included. A switch on that flag would show the replay profile at every return to the pits. What does differ is the position: in the garage the view sits at the live edge, the end of the recording, and in a replay being watched it sits further back. #1426 measured this over ten snapshots: `ReplayFrameNumEnd` reads 1 at the live edge and the distance to it when rewound.

## Decision

**The deck switches when the driver goes back in the replay, not when they get out of the car.**

1. **The fact.** `isReviewingReplay` is true when the debounced replay state says a replay is on screen, the session is not a saved replay, and the position is more than `REPLAY_LIVE_EDGE_MAX_FRAMES` (120 frames, 2 s) from the live edge. It becomes false when the driver is back in the car or at the live edge.
2. **It has to last.** The fact must hold for 1 s before the deck switches, and be gone for 1 s before it returns. While a seek is under way the position is unreadable, and the last answer stands. So a jump of the replay never moves the deck, and neither does passing the live edge.
3. **The setting.** One global key, `profileForReplayInSession`: a bundled profile's display name, or `""` for "Do not change the profile", the default, with `.catch("")`. It works only while `profileAutoSwitchEnabled` is on. It is not a sixth session kind: the session is still a race while its replay is watched, and everything else that reads the kind must keep seeing that.
4. **The card.** A row **Replay during a session** under today's Replay row, whose label becomes **Saved replay**. The stored key of that row does not change.
5. **Going there.** Every connected deck that is not left out (#1969) and has a variant of the profile switches to it, on its first page. The deck's profile at that moment is remembered. A deck already on that profile is left alone.
6. **Coming back.** The deck returns to the remembered profile, on the page it was on. If the session kind changed meanwhile, it goes to the new kind's mapped profile instead, or to the remembered one when that row says not to change.
7. **The driver's own switch wins.** If the deck is on another iRaceDeck profile when the replay ends, the driver moved it, and it stays there. A session kind that changes during the replay waits until the replay is left.
8. **Changes during a replay** apply at once, as the other rows do. Turning the feature or a deck off leaves the deck where it is. Choosing "Do not change the profile" while the replay profile is showing returns the deck.
9. **iRacing closing** returns each deck to the profile from before its first automatic switch, as today. A replay switch counts as one.

The plugin can't see the driver's own profiles. A deck on one of those returns to the last iRaceDeck profile the plugin knew, or to iRaceDeck Default. The website says this already for iRacing closing, and says it here too.

## Sim boundary

Neutral: the reactor in the Stream Deck plugin, the setting, the card, and both 1 s waits. They see one new yes/no on `HostSim`, `isReviewingReplay()`, which any sim with a replay can answer.

iRacing-only: how that answer is worked out. It reads the SDK controller's debounced replay state, `SimMode` and the distance to the live edge, and lives in `sim-events-iracing` beside `getSessionKind()`.

## Rejected

- **Switch whenever iRacing says a replay is on screen.** It would switch at every visit to the garage.
- **Switch as soon as the replay opens, before the driver goes back in it.** iRacing's telemetry has no known value that tells the replay screen from the garage. If the capture under Testing finds one, this spec is amended.
- **Reuse the Replay row for both.** Someone who uses it for saved replays today would find their deck switching in the middle of a race.
- **On by default.** #1111, Decision 3.
- **Switch to a page rather than a profile.** The Stream Deck lets a plugin choose a page only while switching to one of its own profiles, and can't tell it which page the driver is on.

## Out of scope

- Mirabox and Ulanzi, which have no profiles.
- The driver's own profiles, which the Stream Deck app doesn't let a plugin switch to.
- A different replay profile per session type or per deck.
- What the iRaceDeck Replay profile contains.

## Testing

- **The fact:** in the car; in the garage at the live edge; rewound; paused while rewound; a saved replay; a seek under way; back at the live edge.
- **The reactor, on a fake clock:** both waits; a replay jump; row empty; feature off; a left-out deck; a deck without a variant; a manual switch during the replay; a session kind that changes during it; iRacing closing during it; a deck connected during it.
- **Settings:** a damaged value reads as empty, and the row and its label match the shared constants.
- **Capture, before the code:** Telemetry Snapshots in the car, in the garage, with the replay just opened, rewound, paused, and at the end again. They confirm rule 1 and look for a value that marks the replay screen.
- **By hand, on a deck:** with the row set, go to the garage in a practice (no switch), rewind (switch), jump between markers (no switch), get back in the car (return). Repeat in a race with the row empty and see nothing switch.
