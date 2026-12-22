/// <reference lib="dom" />
/**
 * `<ird-usage-ask>` — the one-time usage-data ask (issue #1814, spec §6.3): a
 * card at the top of the Settings window's content, above whichever pane
 * opened. Never a modal and never a window of its own.
 *
 * WHETHER it shows is decided ONCE, from the first settings the page receives:
 * `usageDataEnabled` off, `_usageDataAskedVersion` absent, and a load whose
 * fragment is not `#getting-started` (that open is itself the ask, and the
 * fragment covers the moment before the plugin's stamp lands). Once in place
 * it stays until answered: rendering sends `usageDataAskShown`, the plugin
 * stamps the asked marker, and that stamp arrives a moment later as a settings
 * push — re-deciding on it would make the card vanish as it appeared. So the
 * card leaves only on No thanks, or turns into its thanks line once
 * `usageDataEnabled` arrives on.
 *
 * It never writes settings. Yes sends one `enableFeature` frame, exactly as
 * `ird-enable-feature` does, and the plugin writes the toggle (and stamps the
 * marker when it sees it change); No sends only `usageDataAskShown`, which is
 * idempotent. Like `ird-enable-feature` it reads settings on connect and on
 * every push, and NEVER in response to a DOM event (see that file for why).
 *
 * `pi-components.js` is a `<head>` script, so this element connects while
 * the page is still being parsed, when the settings-window bridge may not
 * have installed its client yet (it does so on DOMContentLoaded). With no
 * client then, the subscription and the first read wait for the page to be
 * parsed, as `ird-usage-data` waits; the fragment is still the one read at
 * connect.
 *
 * Usage:
 * ```html
 * <ird-usage-ask></ird-usage-ask>
 * ```
 */
import {
  PRIVACY_PANE,
  USAGE_DATA_ASKED_VERSION_KEY,
  USAGE_DATA_COMMANDS,
  USAGE_DATA_ENABLED_KEY,
} from "@iracedeck/app-constants";

import { ENABLE_FEATURE_COPY } from "./enable-feature.js";
import { getStreamDeckClient, sendToPlugin } from "./sdpi-client.js";

/** The load fragment on which the card never shows: first-run's Getting Started open is the ask. */
const GETTING_STARTED_FRAGMENT = "#getting-started";

/** @internal Exported for testing: every string the card shows. */
export const USAGE_ASK_COPY = Object.freeze({
  title: "Help make iRaceDeck better?",
  text:
    "iRaceDeck can send a small daily summary of how you use it, under a random ID made on this computer, and " +
    "a short anonymous note about each session, such as the track, the car and roughly how long. It helps decide " +
    "what to build and fix. New versions may add to what's shared, and every addition is listed on the Privacy " +
    "page. Never your name, your iRacing account or session IDs, or anything you typed. You can see exactly " +
    "what's sent and turn it off any time.",
  yes: "Yes, share usage data",
  no: "No thanks",
  more: "What's sent? →",
});

type GlobalSettingsHandler = (ev: { payload?: { settings?: Record<string, unknown> } }) => void;

interface SettingsClient {
  getGlobalSettings(): Promise<Record<string, unknown>>;
  didReceiveGlobalSettings: {
    subscribe(fn: GlobalSettingsHandler): void;
    unsubscribe?(fn: GlobalSettingsHandler): void;
  };
}

function settingsClient(): SettingsClient | null {
  const client = getStreamDeckClient() as Partial<SettingsClient> | undefined;

  return client?.getGlobalSettings && client.didReceiveGlobalSettings ? (client as SettingsClient) : null;
}

/** The toggle, read as the plugin's schema reads it (a PI may persist the string form). */
function isOn(value: unknown): boolean {
  return value === true || value === "true";
}

/** The asked marker is a version; anything empty means "never asked". */
function wasAsked(value: unknown): boolean {
  return value !== undefined && value !== null && value !== "";
}

/**
 * - `undecided`: no settings yet; renders nothing.
 * - `hidden`: decided not to ask (or answered No); renders nothing, for good.
 * - `asking`: the card.
 * - `thanks`: answered Yes, and the toggle arrived on.
 */
type Phase = "undecided" | "hidden" | "asking" | "thanks";

export class UsageAsk extends HTMLElement {
  private connected = false;
  private phase: Phase = "undecided";
  /** Captured at connect, which is during the page's parse: the fragment the window was opened with. */
  private loadFragment = "";
  private shownSent = false;
  private container: HTMLDivElement | null = null;
  /** The client subscribed to, so disconnect unsubscribes from that one. */
  private client: SettingsClient | null = null;

  private readonly onGlobalSettings: GlobalSettingsHandler = (ev) => this.apply(ev?.payload?.settings ?? {});
  private readonly onParsed = (): void => this.subscribe();

  connectedCallback(): void {
    if (this.connected) return;

    this.connected = true;
    this.loadFragment = typeof location === "undefined" ? "" : location.hash;
    this.container = document.createElement("div");
    this.appendChild(this.container);

    this.subscribe();

    if (!this.client && document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", this.onParsed, { once: true });
    }

    this.render();
  }

  disconnectedCallback(): void {
    this.connected = false;
    document.removeEventListener("DOMContentLoaded", this.onParsed);
    this.client?.didReceiveGlobalSettings.unsubscribe?.(this.onGlobalSettings);
    this.client = null;
    this.container?.remove();
    this.container = null;
  }

  /** Subscribe to settings pushes and read them once; a no-op with no client yet, or once done. */
  private subscribe(): void {
    if (!this.connected || this.client) return;

    const client = settingsClient();

    if (!client) return;

    this.client = client;
    client.didReceiveGlobalSettings.subscribe(this.onGlobalSettings);
    void client.getGlobalSettings().then((settings) => {
      if (this.connected) this.apply(settings ?? {});
    });
  }

  private apply(settings: Record<string, unknown>): void {
    const enabled = isOn(settings[USAGE_DATA_ENABLED_KEY]);
    const before = this.phase;

    if (this.phase === "undecided") {
      const ask =
        this.loadFragment !== GETTING_STARTED_FRAGMENT && !enabled && !wasAsked(settings[USAGE_DATA_ASKED_VERSION_KEY]);

      this.phase = ask ? "asking" : "hidden";
    } else if (this.phase === "asking" && enabled) {
      // Yes landed (or the toggle below was ticked): say so where the question was.
      this.phase = "thanks";
    } else if (this.phase === "thanks" && !enabled) {
      // Turned off again below: the thanks says it is on. Not asked twice.
      this.phase = "hidden";
    }

    // Only a change of phase repaints. A push that leaves the card asking (the
    // asked stamp answering this card's own frame, often after the user has
    // tabbed to a button) must not rebuild it, which would drop that focus.
    if (this.phase !== before) this.render();
  }

  private render(): void {
    if (!this.container) return;

    this.container.replaceChildren();
    this.container.removeAttribute("role");
    this.container.removeAttribute("aria-label");

    if (this.phase === "thanks") {
      this.container.className = "ird-usage-ask ird-usage-ask-done";

      const done = document.createElement("p");
      done.className = "ird-usage-ask-text";
      done.textContent = ENABLE_FEATURE_COPY["usage-data"]?.done ?? "";
      this.container.appendChild(done);

      return;
    }

    if (this.phase !== "asking") {
      this.container.className = "";

      return;
    }

    this.container.className = "ird-usage-ask";
    this.container.setAttribute("role", "region");
    this.container.setAttribute("aria-label", USAGE_ASK_COPY.title);

    const title = document.createElement("h3");
    title.className = "ird-usage-ask-title";
    title.textContent = USAGE_ASK_COPY.title;

    const text = document.createElement("p");
    text.className = "ird-usage-ask-text";
    text.textContent = USAGE_ASK_COPY.text;

    const actions = document.createElement("div");
    actions.className = "ird-usage-ask-actions";

    const yes = button("ird-usage-ask-yes", USAGE_ASK_COPY.yes);
    // No optimistic flip: the arriving toggle turns the card into its thanks
    // line, so the thanks means the write landed.
    yes.addEventListener("click", () => sendToPlugin({ event: "enableFeature", feature: "usage-data" }));

    const no = button("ird-usage-ask-no", USAGE_ASK_COPY.no);
    no.addEventListener("click", () => {
      sendToPlugin({ event: USAGE_DATA_COMMANDS.askShown });
      this.phase = "hidden";
      this.render();
    });

    // A jump, handled by the page's own `[data-jump]` listener.
    const more = button("ird-usage-ask-more", USAGE_ASK_COPY.more);
    more.dataset.jump = PRIVACY_PANE;

    actions.append(yes, no, more);
    this.container.append(title, text, actions);

    // Rendering is what counts as asked (spec §6.3): closing the window
    // without answering must not bring the card back on the next open.
    if (!this.shownSent) {
      this.shownSent = true;
      sendToPlugin({ event: USAGE_DATA_COMMANDS.askShown });
    }
  }
}

function button(className: string, label: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = label;

  return b;
}

if (typeof customElements !== "undefined" && !customElements.get("ird-usage-ask")) {
  customElements.define("ird-usage-ask", UsageAsk);
}
