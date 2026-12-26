/// <reference lib="dom" />
/**
 * Which decks the automatic profile switch may switch (issue #1969): one
 * `sdpi-checkbox` per deck, by name, on the settings window's *Automatically
 * switch to profile* card. Settings window only.
 *
 * The setting holds the decks that are LEFT OUT, so a deck it does not name is
 * on and a new deck needs no write. The rows are the connected decks
 * (`_deckDevices`, published by the Stream Deck plugin) of a type a bundled
 * profile exists for, then the left-out decks that are not connected, marked as
 * such. An unplugged deck turned back on keeps its row until the window closes,
 * so a wrong press can be undone.
 *
 * The checkboxes carry no `setting`: many of them share one key, so this
 * element reads and writes it. It keeps its own copy of the list, because the
 * window's server never echoes a write back to the page that made it.
 *
 * Usage (rendered by `global-profile-auto-switch.ejs`):
 * ```html
 * <ird-auto-switch-decks device-types="0,2,7,13"></ird-auto-switch-decks>
 * ```
 *
 * Attributes:
 * - `device-types`: the device types a bundled profile exists for.
 */
import { PROFILE_AUTO_SWITCH_EXCLUDED_DECKS_KEY, type ProfileAutoSwitchExcludedDeck } from "@iracedeck/app-constants";

import { parseDeviceTypes } from "./profile-variants.js";

const DEVICES_SETTING = "_deckDevices";
const VALUE_CHANGE_EVENT = "valuechange";
const EMPTY_TEXT = "No connected Stream Deck has a ready-made iRaceDeck profile.";

/** How long a settings push may still be older than a change made here: far more than the loopback needs. */
const CROSSING_MS = 2000;

let styleInjected = false;

type Deck = ProfileAutoSwitchExcludedDeck;
type ConnectedDeck = Deck & { readonly type?: unknown };
type DeckCheckbox = HTMLElement & { value?: unknown };

/** One deck as the card lists it. */
export interface AutoSwitchDeckRow extends Deck {
  readonly connected: boolean;
  readonly on: boolean;
}

/** The entries of a stored or published deck list, whether it arrives as a list or as JSON; anything else is dropped. */
function readDecks(value: unknown): ConnectedDeck[] {
  let list = value;

  if (typeof value === "string") {
    try {
      list = JSON.parse(value);
    } catch {
      return [];
    }
  }

  if (!Array.isArray(list)) return [];

  return list.filter(
    (deck): deck is ConnectedDeck =>
      deck !== null && typeof deck === "object" && typeof deck.id === "string" && typeof deck.name === "string",
  );
}

/** `decks` with one deck left out or, when `on`, no longer left out. */
function withDeck(decks: readonly Deck[], { id, name }: Deck, on: boolean): Deck[] {
  const others = decks.filter((deck) => deck.id !== id);

  return on ? others : [...others, { id, name }];
}

/**
 * The card's rows: connected decks that can switch, then `unplugged` ones.
 *
 * @internal Exported for testing
 */
export function autoSwitchDeckRows(
  connected: readonly ConnectedDeck[],
  excluded: readonly Deck[],
  deviceTypes: readonly number[],
  kept: readonly Deck[] = [],
): AutoSwitchDeckRow[] {
  const leftOut = new Set(excluded.map((deck) => deck.id));
  const plugged = new Set(connected.map((deck) => deck.id));
  const unplugged = new Map([...kept, ...excluded].filter((deck) => !plugged.has(deck.id)).map((d) => [d.id, d.name]));

  return [
    ...connected
      .filter((deck) => typeof deck.type === "number" && deviceTypes.includes(deck.type))
      .map(({ id, name }) => ({ id, name, connected: true, on: !leftOut.has(id) })),
    ...[...unplugged].map(([id, name]) => ({ id, name, connected: false, on: !leftOut.has(id) })),
  ];
}

export class AutoSwitchDecks extends HTMLElement {
  private connected: ConnectedDeck[] = [];
  /** `undefined` until the first push: a write before it would drop the stored decks. */
  private excluded: Deck[] | undefined;
  /** Unplugged decks turned back on in this window. */
  private readonly kept = new Map<string, Deck>();
  /** The user's changes no push has shown yet. */
  private readonly unconfirmed = new Map<string, { deck: Deck; on: boolean; at: number }>();
  private readonly boxes = new Map<string, DeckCheckbox>();
  private rendered: string | undefined;
  private save: ((value: Deck[]) => void) | undefined;
  private _initialized = false;

  connectedCallback(): void {
    if (this._initialized) return;

    this._initialized = true;
    this.injectStyle();
    this.subscribe();
  }

  private subscribe(): void {
    if (!window.SDPIComponents) return;

    // No debounce: a save held back could be overtaken by a push of the old list.
    const [, save] = window.SDPIComponents.useGlobalSettings(
      PROFILE_AUTO_SWITCH_EXCLUDED_DECKS_KEY,
      (value: unknown) => {
        this.excluded = this.withUnconfirmed(readDecks(value).map(({ id, name }) => ({ id, name })));
        this.render();
      },
      null,
    );

    // The hook is typed for strings, but sdpi stores the value it is given as it is.
    this.save = save as unknown as (value: Deck[]) => void;

    window.SDPIComponents.useGlobalSettings(DEVICES_SETTING, (value: unknown) => {
      this.connected = readDecks(value);
      this.render();
    });
  }

  /**
   * A pushed list with the user's latest changes kept. A push that lacks one
   * made a moment ago crossed its save, and the next save would then drop it;
   * the page reads the settings again after such a push
   * (`settings-channel/rebase.ts`). A push that lacks an older one shows a
   * change made elsewhere.
   */
  private withUnconfirmed(pushed: Deck[]): Deck[] {
    let decks = pushed;

    for (const [id, { deck, on, at }] of this.unconfirmed) {
      const shown = pushed.some((entry) => entry.id === id) === !on;

      if (shown || Date.now() - at >= CROSSING_MS) this.unconfirmed.delete(id);
      else decks = withDeck(decks, deck, on);
    }

    return decks;
  }

  private render(): void {
    if (this.excluded === undefined) return;

    const types = parseDeviceTypes(this.getAttribute("device-types"));
    const rows = autoSwitchDeckRows(this.connected, this.excluded, types, [...this.kept.values()]);
    // Every settings push lands here, so the rows are rebuilt only when the
    // decks change; a rebuild would take the focus from a checkbox in use.
    const signature = JSON.stringify(rows.map(({ id, name, connected }) => [id, name, connected]));

    if (signature !== this.rendered) {
      this.rendered = signature;
      this.build(rows);
    }

    for (const { id, on } of rows) {
      const box = this.boxes.get(id);

      if (box && box.value !== on) box.value = on;
    }
  }

  private build(rows: readonly AutoSwitchDeckRow[]): void {
    this.boxes.clear();
    this.replaceChildren();

    if (rows.length === 0) {
      const empty = document.createElement("div");

      empty.className = "ird-auto-switch-decks-empty";
      empty.textContent = EMPTY_TEXT;
      this.appendChild(empty);

      return;
    }

    for (const row of rows) {
      const box = document.createElement("sdpi-checkbox") as DeckCheckbox;

      box.setAttribute("label", row.connected ? row.name : `${row.name} (not connected)`);
      box.value = row.on;
      box.addEventListener(VALUE_CHANGE_EVENT, () => this.setDeck(row, box.value === true));
      this.boxes.set(row.id, box);
      this.appendChild(box);
    }
  }

  private setDeck({ id, name, connected }: AutoSwitchDeckRow, on: boolean): void {
    // `valuechange` also fires when render() sets the value: nothing to save then.
    if (this.excluded === undefined || on === !this.excluded.some((deck) => deck.id === id)) return;

    if (!connected) this.kept.set(id, { id, name });

    this.unconfirmed.set(id, { deck: { id, name }, on, at: Date.now() });
    this.excluded = withDeck(this.excluded, { id, name }, on);
    this.save?.(this.excluded);
  }

  private injectStyle(): void {
    if (styleInjected || typeof document === "undefined") return;

    const style = document.createElement("style");

    style.textContent = `
      ird-auto-switch-decks { display: block; }
      ird-auto-switch-decks sdpi-checkbox { display: block; }
      ird-auto-switch-decks .ird-auto-switch-decks-empty { padding: 6px 0; color: #969696;
        font-family: "Segoe UI", Arial, Roboto, Helvetica, sans-serif; font-size: 9pt; }
    `;
    document.head.appendChild(style);
    styleInjected = true;
  }
}

if (typeof customElements !== "undefined") {
  if (!customElements.get("ird-auto-switch-decks")) {
    customElements.define("ird-auto-switch-decks", AutoSwitchDecks);
  }
}
