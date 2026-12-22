> **Issue:** [#1969](https://github.com/iracedeck/iracedeck/issues/1969) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Choosing which Stream Decks switch profile automatically

## Problem

The automatic switch by session kind (#1111) acts on every connected deck with a variant of the mapped profile. The plugin cannot tell whether a profile is installed: switching to one that is not makes the Stream Deck app ask to install it. A driver with a second deck for something else gets that prompt at every new session kind, and can only stop it by turning the feature off everywhere.

## Decision

A per-deck switch, stored as the decks that are **left out**.

- **The setting.** One plugin-global key, `profileAutoSwitchExcludedDecks`, declared in `GlobalSettingsSchema`: a list of `{ id, name }`, empty by default. Storing the exclusions rather than the inclusions means a new deck switches, as every deck does today, and no migration is needed. The name is kept so a deck that is unplugged can still be shown and turned back on. A damaged value reads as empty through `.catch`, and only drops this choice. It carries device ids and names, so it is never reported as usage data.
- **The settings window.** The *Automatically switch to profile* card gets one switch per deck, by the deck's name, under the session rows: the connected decks a bundled profile exists for, then any left-out deck that is not connected, marked as such. All are on by default. A deck no bundled profile exists for is not listed, since it never switches.
- **The reactor** (`session-profile-reactor.ts`) drops left-out decks from the pending decks before it records them as handled, so turning a deck back on mid-session switches it at once, as turning the whole feature on does.
- **Turning a deck off mid-session** leaves it on the profile it is on and forgets that the reactor switched it, so iRacing closing does not move it either. That matches what turning the whole feature off does.
- **Everything the driver presses is untouched.** Switch Profile keys and the profile buttons in the settings window work on a left-out deck.

A device id the app changes makes the deck a new one, which is on. That is the safe side: the driver sees the prompt once and turns it off again.

## Alternatives rejected

- **Skip a deck whose profile is not installed.** The Stream Deck SDK does not say which profiles are installed.
- **Ask only once per deck.** The plugin cannot see whether the driver declined the prompt.
- **One deck picked in a dropdown.** Some drivers want two decks to switch and a third left alone.
- **A profile per deck and session kind.** A table of decks by kinds, for a request nobody has made.

## Out of scope

- A different profile for each deck.
- Mirabox and Ulanzi, which have no profiles.
- The Switch Profile action.

## Testing

- Suite: a left-out deck is never switched and never returned; a deck not in the list switches; turning a deck off mid-session stops the return; turning it on applies at once; a damaged value reads as empty; an unplugged left-out deck keeps its entry.
- By hand, on two decks that both have bundled profiles: leave one out, join a session, and see only the other switch, with no install prompt on the first; close iRacing and see only the other return.
