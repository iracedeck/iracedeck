/**
 * Phase 11 (#1349; 8 until #1467, 9 until #1112, 10 until #1814): window focus
 * and the mouse pointer, the replay busy indicator's logger, the press sound
 * player, then every action — the shared list, then the host's extras — each
 * handed the deprecation rules of its UUID (#1813), then wrapped to get the
 * sim's state with every event (#714), around that to end what a key holds
 * when it is let go (#2144), around that for its press sounds,
 * around that its per-key window focus (#1654), so the focus comes before the
 * press sounds stamp the press, and outermost its usage counting (#1814), so a
 * press whose focus fails still counts.
 */
import { DEPRECATIONS } from "@iracedeck/app-constants";
import { playPressSound } from "@iracedeck/audio-feedback";
import {
  initMousePointer,
  initPressSounds,
  initWindowFocus,
  withHoldsEnded,
  withPressSounds,
  withSimState,
  withWindowFocus,
} from "@iracedeck/deck-core";
import { type UsageData, usageKeyOf, withUsageCounting } from "@iracedeck/usage-data";

import type { ActionCatalog } from "../product.js";
import type { Core, Input } from "../types.js";

export function registerActions(
  core: Core,
  actions: Pick<ActionCatalog, "registrations" | "beforeRegister">,
  input: Input,
  usage: Pick<UsageData, "recorder">,
): void {
  const { adapter, sim } = core;

  // Initialize window focus service for focusing the sim before any action. All
  // three are the sim's (#2293), which deck-core knows nothing of.
  initWindowFocus(
    adapter.createLogger("WindowFocus"),
    () => input.focusWindow(),
    sim.process.isRunning,
    sim.process.hasElevationMismatch,
  );

  // Initialize the mouse pointer service for the Mouse to Sim mode (#926)
  initMousePointer(adapter.createLogger("MousePointer"), (x, y) => input.movePointer(x, y));

  // What the product's actions need set once, before the first of them is constructed.
  actions.beforeRegister((scope) => adapter.createLogger(scope));

  // Press sounds (#269): deck-core's wrapper decides when a press plays the tap
  // or the long sound and reads the mode and the sim connection itself; it
  // plays through the player installed here, the clips and the Feedback channel that live
  // with the audio code in `audio-feedback`. Installed once, before the first
  // action registers, so no press can reach a wrapper without a player.
  initPressSounds({ play: playPressSound, logger: adapter.createLogger("PressSounds") });

  // The shared list, then what only this host has (#1349). Registration order
  // across distinct UUIDs is not observable; each handler is keyed by its UUID.
  // Every handler is registered wrapped, the extras too, so all three plugins
  // get both behaviours from this one line and no action implements either
  // itself. `withWindowFocus` (#1654) does what the adapter-level focus
  // listeners did before it, but per key: at a key press, dial press and dial
  // rotation it focuses the sim as the key's own `windowFocus` setting says
  // (the global mode for a key left at "Use global setting"), before the
  // handler runs, and it runs every press inside that setting's scope, so the
  // keystrokes the press sends are focused the same way. It sits outside
  // `withPressSounds`: the focus can block for up to a second on a timeout, and
  // `withPressSounds` stamps the press's start and arms its long-press timer
  // before it calls the handler, so a focus inside it would count against the
  // dial long-press threshold (500 ms) and turn a tap into a long press. Out
  // here the focus comes first, the press sounds start once it has returned,
  // and the down sound still plays after the focus. Both wrappers expose only
  // `IDeckActionHandler`'s members, which are all an adapter calls.
  //
  // Before it is wrapped, each instance gets the deprecation rules of the UUID
  // it is registered under (#1813), so its first image is already decided
  // against them. Per instance, not per class: Camera Controls and its legacy
  // Camera Cycle registration are two instances of one class with different
  // rules. deck-core draws the badge; the registry stays out of it.
  //
  // Innermost, `withSimState` puts the sim's state on every event as `ird`
  // (#714): inside the window focus, so a press that waited for the sim's
  // window gets the state of the moment its handler runs.
  //
  // Around it, `withHoldsEnded` (#2144) ends what a key or dial holds when it is
  // let go or leaves the screen, so no action has to.
  //
  // Outermost, usage data counts the press (#1814): synchronously, in its own
  // try/catch and at one boolean read while usage data is off, before it
  // forwards, so a press whose focus fails still counts and the counting
  // cannot move the press-sound timing above. The action is reported under
  // the key its UUID derives (`usageKeyOf`), never a declared one, with the
  // descriptor its registration must carry.
  for (const action of [...actions.registrations, ...(core.host.extension?.extraActions ?? [])]) {
    const instance = action.create(adapter.createLogger(action.scope));

    instance.setDeprecations(DEPRECATIONS.filter((rule) => rule.actionUuids.includes(action.uuid)));
    adapter.registerAction(
      action.uuid,
      withUsageCounting(
        withWindowFocus(withPressSounds(withHoldsEnded(withSimState(instance)))),
        { key: usageKeyOf(action.uuid), ...action.usage },
        usage.recorder,
      ),
    );
  }
}
