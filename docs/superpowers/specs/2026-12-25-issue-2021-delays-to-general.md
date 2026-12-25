> **Issue:** [#2021](https://github.com/iracedeck/iracedeck/issues/2021) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

# Settings window: Chat and Replay on General, no Delays tab

## The problem

The Delays tab holds two cards, Chat and Replay. Replay jump playback is a preference, and so is the Incident markers setting #1854 adds to the same card. The tab's name says neither, so a user looking for automatic replay markers has no reason to open it.

## Decisions

### 1. Both cards move to General and the tab goes

The cards sit after Press Sounds and before Usage data, Replay first, because it holds the settings people choose; the chat delays are for when something misbehaves. The cards keep their titles, contents and partials. No setting key, default or stored value changes, so nothing is migrated.

This changes decision 6 of the #1987 spec in one point: the Replay card no longer stays on a Delays tab. The Cameras tab is untouched and now comes right before SimHub.

Rejected:
- **Renaming the tab.** No one name covers chat timing and replay preferences.
- **A Replay tab, with Chat on General.** A tab for one card of three settings.
- **Replay on the Cameras tab.** That tab is one long, full-width list that matters to few.

The cost is that General grows from five cards to seven.

### 2. The chat card says when to touch it

The Delays tab's line "The defaults suit most machines" goes with the tab, so the Chat card opens with one supporting line: "Timing for sending chat messages. The defaults suit most machines."

### 3. Old website links keep working

The Settings page's Delays section merges into General. An empty `<span id="delays"></span>` stays at the start of the moved text, as `camera-focus.md` does for its retired headings, so an old `#delays` link still lands there. Our own links move to `#general`, and their text names the General tab.

The window needs no such fallback: nothing opens it on `#delays`, and an unknown tab already opens General.

### 4. The screenshot is removed, not recaptured

The tab leaves `SETTINGS_WINDOW_TABS`, and `delays.png` and its `capture.json` entry are deleted, since the manifest check refuses a file for an unlisted tab. The new General screenshot comes from the stable release's capture, as always.

### 5. Order of work

This is built after #1854 merges, because both change the Replay card's documentation. The one changelog fragment goes under Improvements.

## Out of scope

- Any change to the settings themselves, or to #1854's behaviour.
- Reordering General's other cards, or moving cards of other tabs.
- A search field for the Settings window.

## Testing

Unit:
- General contains the Chat and Replay cards once each, in the order above, and no `delays` tab or pane exists; this replaces the #1987 test that pins the Replay card to Delays;
- the tab list matches the built page, and the screenshot manifest check passes.

By hand, on one host: open the Settings window, see both cards on General and no Delays tab, change one Chat and one Replay setting, reopen the window and see both kept. On the website, open the Settings page with `#delays` and land on the moved text.
