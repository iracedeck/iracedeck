/// <reference lib="dom" />
/**
 * The orange note on the settings window's Race Engineer Callouts card
 * (#2200): shown while test mode is on, because then every call plays whatever
 * the checkboxes below it say.
 *
 * It reads the card's own checkbox rather than the settings stream, for the
 * reason `ird-auto-switch-note` gives: the window's server never echoes a write
 * back to the page that made it, while sdpi dispatches `valuechange` on the
 * control for the user's click, a change from another window and the initial
 * load alike.
 *
 * Usage (rendered by `race-engineer-callouts.ejs`, after the checkbox):
 * ```html
 * <ird-callout-test-mode-note hidden>…note text…</ird-callout-test-mode-note>
 * ```
 * The checkbox comes first in the card, so it exists when this connects. The
 * look is in `settings-window.ejs`, with the rest of the card's.
 */
import { RACE_ENGINEER_CALLOUT_TEST_MODE_KEY } from "@iracedeck/app-constants";

import { isTicked } from "./keep-one-checked.js";

const VALUE_CHANGE_EVENT = "valuechange";

export class CalloutTestModeNote extends HTMLElement {
  private checkbox: Element | null = null;
  private readonly onChange = (): void => this.update();

  connectedCallback(): void {
    this.checkbox = document.querySelector(`[setting="${RACE_ENGINEER_CALLOUT_TEST_MODE_KEY}"]`);
    this.checkbox?.addEventListener(VALUE_CHANGE_EVENT, this.onChange);
    this.update();
  }

  disconnectedCallback(): void {
    this.checkbox?.removeEventListener(VALUE_CHANGE_EVENT, this.onChange);
    this.checkbox = null;
  }

  private update(): void {
    this.hidden = this.checkbox === null || !isTicked(this.checkbox);
  }
}

if (typeof customElements !== "undefined") {
  if (!customElements.get("ird-callout-test-mode-note")) {
    customElements.define("ird-callout-test-mode-note", CalloutTestModeNote);
  }
}
