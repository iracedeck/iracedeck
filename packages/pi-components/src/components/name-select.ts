/// <reference lib="dom" />
/**
 * Driver Name Select Web Component for Stream Deck Property Inspector
 *
 * A searchable list bound to a plugin-global setting that stores the driver
 * name the engineer addresses the user as (e.g. `"niklas"`, `"oivindl"`).
 * The field is an `ird-autocomplete` in its `pickOnly` mode (#2181), so typing
 * only searches and nothing is saved until a name is picked. The generic names
 * (`GENERIC_DRIVER_NAMES`) are listed first, under their own heading.
 * Options come from a second global setting (a JSON string array of name
 * keys) which the plugin maintains by inspecting `voice/<voice>/names/…`
 * paths in `@iracedeck/audio-assets/manifest.json`.
 *
 * Falls back to the `default` name, else the first available one, when the
 * persisted value is not in the list — and persists that fallback only when
 * there was no persisted value at all, since a name can leave the list
 * because a voice pack was briefly unreadable (#1034; see `voice-select.ts`).
 *
 * A persisted name take (`adam-01`) shows as its base (`adam`) when the list
 * has the base, and nothing is persisted for it (#1173): builds before that
 * listed a pack's name takes as names of their own, and the plugin plays such
 * a choice under its base (`resolveActiveDriverName`), so the dropdown shows
 * what is actually spoken without rewriting what the user picked.
 *
 * Usage:
 * ```html
 * <sdpi-item label="Your Name">
 *   <ird-name-select
 *     setting="driverName"
 *     names="_driverNames"
 *   ></ird-name-select>
 * </sdpi-item>
 * ```
 *
 * Attributes:
 * - setting: Plugin-global setting key holding the chosen name
 *   (default: `driverName`).
 * - names: Plugin-global setting key holding the JSON array of
 *   available name keys (default: `_driverNames`).
 * - default: Preferred fallback name when the persisted value is empty
 *   or missing from the available list. Used in place of the
 *   alphabetically-first option when present in the list. Optional.
 *
 * The plugin populates `names` via
 * `updateGlobalSettings({ [namesKey]: JSON.stringify(list) })`.
 */
import { isGenericDriverName } from "@iracedeck/app-constants";

// Registers the element this one is built on; the type import alone is erased.
import "./autocomplete-input.js";
import type { AutocompleteInput } from "./autocomplete-input.js";
import type { AutocompleteGroup } from "./autocomplete-match.js";
import { SDPI_THEME } from "./key-binding-utils.js";
import { skipUnchanged } from "./settings-change-filter.js";

const DEFAULT_SETTING = "driverName";
const DEFAULT_NAMES_SETTING = "_driverNames";

const FIELD_LABEL = "Your Name";
const PLACEHOLDER = "Type to search...";
const GENERIC_GROUP_LABEL = "Generic callouts";
const NAMES_GROUP_LABEL = "Names";

/**
 * @internal Exported for testing — the `-NN` take suffix, a copy of
 * `TAKE_SUFFIX` in `@iracedeck/callout-script` (the rule the plugin's name
 * list and `resolveActiveDriverName` both fold with, #1173). A copy because
 * this file ships in the PI browser bundle, which resolves only the two
 * dependency-free leaves (`@iracedeck/app-constants`, `@iracedeck/fetch-utils`)
 * — and callout-script would pull `zod` in with it. `name-select.test.ts`
 * pins the copy to the shared rule, so the two cannot drift apart.
 */
export const NAME_TAKE_SUFFIX = /-(\d{2})$/;

function titleCase(s: string): string {
  return s.length === 0 ? s : s.charAt(0).toUpperCase() + s.slice(1);
}

/** The rows under their headings, each group in the order `names` came in; an empty group is left out. */
function groupNames(names: readonly string[]): AutocompleteGroup[] {
  const rows = (listed: readonly string[]) => listed.map((name) => ({ value: name, label: titleCase(name) }));

  return [
    { label: GENERIC_GROUP_LABEL, items: rows(names.filter(isGenericDriverName)) },
    { label: NAMES_GROUP_LABEL, items: rows(names.filter((name) => !isGenericDriverName(name))) },
  ].filter((group) => group.items.length > 0);
}

export class NameSelect extends HTMLElement {
  private field: AutocompleteInput | null = null;
  private names: readonly string[] = [];
  private savedValue = "";
  private saveToStreamDeck: ((value: string) => void) | null = null;

  connectedCallback(): void {
    if (this.field) return;

    this.buildDOM();
    this.hookSettings();
  }

  private buildDOM(): void {
    Object.assign(this.style, {
      display: "flex",
      width: "100%",
      backgroundColor: SDPI_THEME.background,
    });

    const field = document.createElement("ird-autocomplete") as AutocompleteInput;
    field.pickOnly = true;
    field.label = FIELD_LABEL;
    field.placeholder = PLACEHOLDER;
    field.noMatchText = (query) => `No name matches "${query}"`;
    field.addEventListener("change", () => {
      this.savedValue = field.value;
      this.saveToStreamDeck?.(this.savedValue);
      this.dispatchEvent(new Event("change", { bubbles: true }));
    });

    this.field = field;
    this.appendChild(field);
  }

  private hookSettings(): void {
    if (!window.SDPIComponents) return;

    const settingKey = this.getAttribute("setting") ?? DEFAULT_SETTING;
    const namesKey = this.getAttribute("names") ?? DEFAULT_NAMES_SETTING;

    const [, save] = window.SDPIComponents.useGlobalSettings(
      settingKey,
      skipUnchanged((value: string) => {
        const v: unknown = value;
        this.savedValue = v == null ? "" : String(v);
        this.applySavedValue();
      }),
    );
    this.saveToStreamDeck = save;

    window.SDPIComponents.useGlobalSettings(
      namesKey,
      skipUnchanged((value: string) => {
        if (!value) return;

        try {
          const list: unknown = JSON.parse(value);

          if (!Array.isArray(list)) return;

          this.names = list.filter((v): v is string => typeof v === "string" && v.length > 0);
          this.field?.setGroups(groupNames(this.names));
          this.applySavedValue();
        } catch {
          // ignore parse errors; the list keeps its prior rows
        }
      }),
    );
  }

  private applySavedValue(): void {
    // The saved name routinely arrives before the list does, and with no list
    // there is nothing to fall back to: writing then would lose the real choice.
    if (!this.field || this.names.length === 0) return;

    if (this.names.includes(this.savedValue)) {
      this.field.value = this.savedValue;

      return;
    }

    // A stored name take shows as its base, the name the plugin plays it
    // under (#1173). Nothing is persisted: the stored value is the user's
    // choice and still resolves correctly, so rewriting it would buy nothing.
    const base = this.savedValue.replace(NAME_TAKE_SUFFIX, "");

    if (this.names.includes(base)) {
      this.field.value = base;

      return;
    }

    const fallback = this.resolveFallback();
    this.field.value = fallback;

    // Persist the fallback only when there was no choice to lose — see the same
    // rule, and the reasoning behind it, in `voice-select.ts`. Since #1034 this
    // list is derived from the installed voice packs too, so a name can leave it
    // because a pack folder was briefly unreadable, and writing over the user's
    // choice at that moment would be permanent.
    if (this.savedValue === "") {
      this.savedValue = fallback;
      this.saveToStreamDeck?.(fallback);
    }
  }

  private resolveFallback(): string {
    const preferred = this.getAttribute("default") ?? "";

    return this.names.includes(preferred) ? preferred : this.names[0];
  }
}

if (typeof customElements !== "undefined") {
  if (!customElements.get("ird-name-select")) {
    customElements.define("ird-name-select", NameSelect);
  }
}
