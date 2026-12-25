# Settings saves are rebased by the page that sends them

> **Issue:** [#1931](https://github.com/iracedeck/iracedeck/issues/1931) · **Supersedes:** _none_ · **Superseded by:** _none_
>
> Point-in-time design record. The code and `.claude/rules/` are the truth; this is not documentation.

## Problem

sdpi-components saves its whole snapshot of the global settings on every change. A page that has not yet received a change made elsewhere therefore writes the old value back with any unrelated save. For `usageDataEnabled` that undoes a withdrawn consent.

## Decision

The page sends only the keys that differ from the last `didReceiveGlobalSettings` it was handed, and the plugin merges them. One pure module, `pi-components/src/settings-channel/rebase.ts`, does it for the settings window's bridge and for the router every Property Inspector uses.

- What a page sends moves its base, because the plugin never echoes a save to its writer.
- A push that holds another value for a key the page saved since the previous push may have crossed that save. The page then sends one `getGlobalSettings`; the socket keeps order, so the answer is from after the save.
- A save that goes to the deck host stays whole, because a host replaces its copy.

## Rejected

- **Comparing on the server with what it last sent that page.** The server knows what it sent, not what the page had received when the user saved, and that gap is the bug.
- **A single-purpose command for the usage data toggle.** It protects one key and leaves every other setting with the same fault.
- **Echoing every save to its writer.** The echo carries parsed values, which refills a field the user has just cleared while they type (#992).

## Out of scope

- Two pages changing the same setting: the last save still wins.
- Edits made on the deck host fallback path, which the plugin ignores.

## Testing

- Unit tests of the module, the router and the window bridge, among them two windows on one store where the stale one's save leaves the opt-out alone, and a push that crosses a save.
- By hand: with the Settings window and an action's settings page open, switch sharing off in the window, change something on the other page, and see that sharing stays off.
