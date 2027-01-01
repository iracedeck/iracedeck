/// <reference lib="dom" />
/**
 * Autocomplete Input Web Component for Stream Deck Property Inspector
 *
 * A text field with a list under it that narrows as the user types. The list is
 * worked by mouse or by keyboard (#2181): Up/Down and Page Up/Page Down move
 * the highlight, Enter picks it, Escape closes.
 *
 * It has two modes:
 * - Free text (the default, the SimHub role field): what is typed IS the value,
 *   and the list only suggests. Nothing is highlighted until an arrow key is
 *   pressed, so Enter never replaces typed text with a similar suggestion.
 * - `pickOnly` (the Your Name list): the value is always one of the rows. What
 *   is typed is a search, `change` fires on a pick alone, and leaving the field
 *   puts the current row's text back.
 *
 * Usage:
 * ```typescript
 * const autocomplete = document.createElement("ird-autocomplete") as AutocompleteInput;
 * autocomplete.placeholder = "Type or select...";
 * autocomplete.setSuggestions(["Option A", "Option B"]);
 * autocomplete.addEventListener("change", () => console.log(autocomplete.value));
 * ```
 */
import {
  type AutocompleteGroup,
  type AutocompleteItem,
  bestMatchIndex,
  filterGroups,
  foldForSearch,
} from "./autocomplete-match.js";
import { SDPI_THEME, UI_TEXT } from "./key-binding-utils.js";

const STYLE_ID = "ird-autocomplete-style";
/** Tallest the list gets, in px. */
const PANEL_MAX_HEIGHT = 300;
/** Between the field and its list, and between the list and the window's edge, in px. */
const PANEL_GAP = 2;
const PAGE_STEP = 10;

let nextInstanceId = 1;

function injectStyle(): void {
  if (document.getElementById(STYLE_ID)) return;

  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    ird-autocomplete .ird-ac-input {
      background-color: transparent; color: ${SDPI_THEME.text};
      font-family: ${SDPI_THEME.fontFamily}; font-size: ${SDPI_THEME.fontSize};
      height: ${SDPI_THEME.height}; padding: ${SDPI_THEME.padding};
      border: none; outline: none; box-sizing: border-box; flex: 1; min-width: 0;
      text-overflow: ellipsis;
    }
    ird-autocomplete .ird-ac-input:focus { box-shadow: inset 0 0 1px #969696; }
    ird-autocomplete .ird-ac-clear {
      background: none; border: none; color: #888; cursor: pointer; font-size: 14px;
      padding: 0 4px; flex-shrink: 0; line-height: ${SDPI_THEME.height};
    }
    ird-autocomplete .ird-ac-arrow {
      display: flex; align-items: center; height: ${SDPI_THEME.height}; padding: 0 5px; flex-shrink: 0; cursor: default;
    }
    /* The chevron the browser draws on the dropdowns beside this field. */
    ird-autocomplete .ird-ac-arrow::before {
      content: ""; width: 5px; height: 5px; margin-top: -3px; transform: rotate(45deg);
      border-right: 2px solid ${SDPI_THEME.text}; border-bottom: 2px solid ${SDPI_THEME.text};
    }
    ird-autocomplete .ird-ac-panel {
      position: fixed; z-index: 1001; box-sizing: border-box; overflow-y: auto;
      background-color: #2a2a2a; border: 1px solid #555; border-radius: 4px;
      box-shadow: 0 4px 12px rgba(0,0,0,0.4); font-family: ${SDPI_THEME.fontFamily}; font-size: 11px;
    }
    ird-autocomplete .ird-ac-heading {
      padding: 6px 10px 3px; color: #999; font-weight: 600; cursor: default;
    }
    ird-autocomplete .ird-ac-option {
      padding: 5px 10px; cursor: pointer; color: ${SDPI_THEME.text};
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    ird-autocomplete .ird-ac-option[aria-selected="true"] { background-color: #444; }
    ird-autocomplete .ird-ac-message { padding: 6px 10px; color: #999; font-style: italic; }
    ird-autocomplete .ird-ac-input[hidden], ird-autocomplete .ird-ac-clear[hidden],
    ird-autocomplete .ird-ac-arrow[hidden], ird-autocomplete .ird-ac-panel[hidden] { display: none; }
  `;
  document.head.appendChild(style);
}

/** Whether any part of `el` shows, given the scrolling and clipping boxes around it. */
function isInView(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;

  for (let box = el.parentElement; box; box = box.parentElement) {
    if (box === document.body || box === document.documentElement) break;

    if (getComputedStyle(box).overflowY === "visible") continue;

    const clip = box.getBoundingClientRect();
    top = Math.max(top, clip.top);
    bottom = Math.min(bottom, clip.bottom);
  }

  return rect.bottom >= top && rect.top <= bottom;
}

class AutocompleteInput extends HTMLElement {
  private input: HTMLInputElement | null = null;
  private clearBtn: HTMLButtonElement | null = null;
  private arrow: HTMLSpanElement | null = null;
  private panel: HTMLDivElement | null = null;
  private readonly instanceId = nextInstanceId++;

  private groups: readonly AutocompleteGroup[] = [];
  private statusMessage: string | null = null;
  private placeholderText: string = UI_TEXT.SIMHUB_PLACEHOLDER;
  private labelText = "";
  private isPickOnly = false;
  private hasOwnClearButton = true;
  private noMatch: ((query: string) => string) | null = null;

  /** The value in `pickOnly` mode; in free text it is the field's own text. */
  private picked = "";
  /** The user opened the list. With nothing to list yet the panel stays hidden, and shows once there is. */
  private isOpen = false;
  /** What the open list is narrowed by; "" shows every row. */
  private query = "";
  /** `pickOnly`: the field holds a search rather than the current row's text. */
  private searching = false;
  /** The user has typed, moved the highlight or pointed at a row since the list opened. */
  private touched = false;
  /** Free text: the highlight was placed with the keyboard, so Enter may use it. */
  private steered = false;

  private rows: { item: AutocompleteItem; el: HTMLDivElement }[] = [];
  private highlighted = -1;
  /** Where the pointer was last seen; a list scrolling under a still pointer repeats it. */
  private pointer: { x: number; y: number } | null = null;
  /** The whole window lost focus with the field focused, so its return is not the user opening the list. */
  private windowLeft = false;

  get value(): string {
    if (this.isPickOnly) return this.picked;

    return this.input?.value ?? "";
  }

  set value(val: string) {
    this.picked = val;

    if (!this.isPickOnly) {
      if (this.input) this.input.value = val;
    } else if (!this.searching) {
      this.showPicked();

      if (this.isOpen && !this.touched) this.highlightValue(val);
    }

    this.updateButtons();
  }

  set placeholder(val: string) {
    this.placeholderText = val;

    if (this.input) this.input.placeholder = val;
  }

  /** The field's name for assistive technology. */
  set label(val: string) {
    this.labelText = val;
    this.input?.setAttribute("aria-label", val);
  }

  /** The value must be one of the rows; see the module comment. */
  set pickOnly(val: boolean) {
    this.isPickOnly = val;
    this.updateButtons();
  }

  /** `false` leaves out the field's own ×, for a host with a clear button of its own (`ird-key-binding`). */
  set ownClearButton(val: boolean) {
    this.hasOwnClearButton = val;
    this.updateButtons();
  }

  /** The line shown when nothing matches. Without one, the list closes instead. */
  set noMatchText(val: (query: string) => string) {
    this.noMatch = val;
  }

  connectedCallback(): void {
    if (this.input) return; // Already initialized

    injectStyle();

    Object.assign(this.style, {
      display: "flex",
      alignItems: "center",
      flex: "1",
      minWidth: "0",
      position: "relative",
    });

    this.panel = document.createElement("div");
    this.panel.className = "ird-ac-panel";
    this.panel.id = `ird-ac-${this.instanceId}`;
    this.panel.hidden = true;
    this.panel.setAttribute("role", "listbox");

    this.input = document.createElement("input");
    this.input.type = "text";
    this.input.className = "ird-ac-input";
    this.input.placeholder = this.placeholderText;
    this.input.autocomplete = "off";
    this.input.spellcheck = false;
    this.input.setAttribute("role", "combobox");
    this.input.setAttribute("aria-autocomplete", "list");
    this.input.setAttribute("aria-expanded", "false");
    this.input.setAttribute("aria-controls", this.panel.id);

    if (this.labelText) this.input.setAttribute("aria-label", this.labelText);

    this.clearBtn = document.createElement("button");
    this.clearBtn.type = "button";
    this.clearBtn.className = "ird-ac-clear";
    this.clearBtn.textContent = "×";
    this.clearBtn.title = "Clear";
    this.clearBtn.tabIndex = -1;

    this.arrow = document.createElement("span");
    this.arrow.className = "ird-ac-arrow";
    this.arrow.setAttribute("aria-hidden", "true");

    this.append(this.input, this.clearBtn, this.arrow, this.panel);

    if (this.isPickOnly) this.showPicked();
    else this.input.value = this.picked;

    this.updateButtons();
    this.attachListeners();
  }

  disconnectedCallback(): void {
    this.close();
  }

  /** Set the rows as one group without a heading, each row's text being its value. */
  setSuggestions(items: string[]): void {
    this.setGroups([{ items: items.map((item) => ({ value: item, label: item })) }]);
  }

  /** Set the rows. A search under way keeps its text, and its highlight if that row is still there. */
  setGroups(groups: readonly AutocompleteGroup[]): void {
    this.groups = groups;
    this.statusMessage = null;

    if (this.isPickOnly && !this.searching) this.showPicked();

    if (this.isOpen) {
      const kept = this.rows[this.highlighted]?.item.value;

      this.render();

      if (kept === undefined || !this.highlightValue(kept)) this.highlightInitial();
    }
  }

  /**
   * Set a status message to display instead of suggestions
   * (e.g., "SimHub not reachable").
   */
  setStatus(message: string): void {
    this.statusMessage = message;
    this.groups = [];

    if (this.isOpen) this.render();
  }

  /** Clear the status message without setting suggestions. */
  clearStatus(): void {
    this.statusMessage = null;
  }

  /** Focus the input. */
  focusInput(): void {
    this.input?.focus();
  }

  // --- Events ---

  private attachListeners(): void {
    const input = this.input!;
    const panel = this.panel!;

    input.addEventListener("input", (event) => {
      if (this.isPickOnly) {
        // A search is not a value: nothing outside may read it as one.
        event.stopPropagation();
        this.searching = true;
      }

      this.touched = true;
      this.steered = false;
      this.updateButtons();
      this.open(input.value);

      if (!this.isPickOnly) this.emitChange();
    });

    // The field's own change event, fired on leaving it, would bubble out as a pick.
    input.addEventListener("change", (event) => {
      if (this.isPickOnly) event.stopPropagation();
    });

    input.addEventListener("focus", () => {
      if (this.windowLeft) {
        this.windowLeft = false;

        return;
      }

      this.startBrowsing();
    });

    input.addEventListener("click", () => {
      if (!this.isShowing()) this.startBrowsing();
      // The click that focused the field has placed the caret and dropped the selection.
      else if (!this.searching) this.selectText();
    });

    input.addEventListener("blur", () => {
      this.windowLeft = document.activeElement === input;
      this.cancel();
    });

    input.addEventListener("keydown", (event) => this.handleKey(event));

    this.clearBtn!.addEventListener("mousedown", (event) => event.preventDefault());
    this.clearBtn!.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.clear();
    });

    // Like a dropdown's own arrow: opens the list, and closes it again.
    this.arrow!.addEventListener("mousedown", (event) => event.preventDefault());
    this.arrow!.addEventListener("click", () => {
      if (this.isShowing()) {
        this.cancel();

        return;
      }

      input.focus();

      // Focusing opens the list; a field that already had the focus is not told.
      if (!this.isShowing()) this.startBrowsing();
    });

    // Keeps the focus in the field, on the scrollbar and the headings too.
    panel.addEventListener("mousedown", (event) => event.preventDefault());

    panel.addEventListener("mousemove", (event) => {
      const last = this.pointer;
      this.pointer = { x: event.clientX, y: event.clientY };

      if (!last || (last.x === event.clientX && last.y === event.clientY)) return;

      const index = this.rowIndexOf(event.target);

      if (index === -1) return;

      this.touched = true;
      this.highlight(index, false);
    });

    panel.addEventListener("click", (event) => {
      const index = this.rowIndexOf(event.target);

      if (index !== -1) this.pick(this.rows[index].item);
    });
  }

  private handleKey(event: KeyboardEvent): void {
    // Enter and the arrows belong to an input method while it composes.
    if (event.isComposing) return;

    switch (event.key) {
      case "ArrowDown":
        this.step(1);
        break;
      case "ArrowUp":
        this.step(-1);
        break;
      case "PageDown":
        this.step(PAGE_STEP);
        break;
      case "PageUp":
        this.step(-PAGE_STEP);
        break;
      case "Enter": {
        if (!this.isOpen) return;

        const row = this.rows[this.highlighted];

        if (this.isPickOnly) {
          // With no match there is nothing to pick, and the search stays.
          if (row && this.touched) this.pick(row.item);
          else if (row) this.cancel();
        } else if (row && this.steered) {
          this.pick(row.item);
        } else {
          this.close();
        }

        break;
      }

      case "Escape":
        if (!this.isOpen) return;

        this.cancel();
        event.stopPropagation();
        break;
      default:
        return;
    }

    event.preventDefault();
  }

  // --- Opening, closing, picking ---

  /** Whether there is a list on screen: in free text one with no match is open and hidden. */
  private isShowing(): boolean {
    return this.isOpen && !this.panel!.hidden;
  }

  /** Open the whole list at the current value, with the field's text ready to be replaced. */
  private startBrowsing(): void {
    this.open("");
    this.selectText();
  }

  private open(query: string): void {
    this.query = query;

    if (!this.isOpen) {
      this.isOpen = true;
      this.pointer = null;
      this.touched = this.searching;
      this.steered = false;
      window.addEventListener("scroll", this.handleViewportChange, true);
      window.addEventListener("resize", this.handleViewportChange);
    }

    this.render();
    this.panel!.scrollTop = 0;
    this.highlightInitial();
  }

  private close(): void {
    if (!this.isOpen) return;

    this.isOpen = false;
    window.removeEventListener("scroll", this.handleViewportChange, true);
    window.removeEventListener("resize", this.handleViewportChange);
    this.rows = [];
    this.highlighted = -1;

    if (this.panel) {
      this.panel.hidden = true;
      this.panel.replaceChildren();
    }

    this.input?.setAttribute("aria-expanded", "false");
    this.input?.removeAttribute("aria-activedescendant");
  }

  /** Close without a pick; a search is dropped and the current row's text comes back. */
  private cancel(): void {
    this.close();

    if (!this.isPickOnly) return;

    this.searching = false;
    this.showPicked();
    this.updateButtons();
  }

  private pick(item: AutocompleteItem): void {
    this.picked = item.value;
    this.searching = false;
    this.input!.value = item.label;
    this.selectText();
    this.close();
    this.updateButtons();
    this.emitChange();
  }

  private clear(): void {
    this.input!.value = "";
    this.touched = true;
    this.updateButtons();

    if (!this.isPickOnly) this.emitChange();

    this.input!.focus();
    this.open("");
  }

  // --- The list ---

  private render(): void {
    const panel = this.panel;

    if (!panel) return;

    this.rows = [];
    this.highlighted = -1;
    this.input!.removeAttribute("aria-activedescendant");
    panel.replaceChildren();

    const groups = this.statusMessage === null ? filterGroups(this.groups, this.query) : [];
    const message = this.statusMessage ?? this.emptyMessage(groups);

    if (groups.length === 0 && message === null) {
      panel.hidden = true;
      this.input!.setAttribute("aria-expanded", "false");

      return;
    }

    if (message !== null) panel.appendChild(this.buildMessage(message));

    for (const [index, group] of groups.entries()) panel.appendChild(this.buildGroup(group, index));

    panel.hidden = false;
    this.input!.setAttribute("aria-expanded", "true");
    this.place();
  }

  /** What to say when rows exist and none matches; null when there is nothing to say. */
  private emptyMessage(shown: readonly AutocompleteGroup[]): string | null {
    if (shown.length > 0 || this.groups.length === 0 || foldForSearch(this.query) === "") return null;

    return this.noMatch?.(this.query.trim()) ?? null;
  }

  private buildMessage(message: string): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "ird-ac-message";
    el.textContent = message;

    return el;
  }

  private buildGroup(group: AutocompleteGroup, index: number): HTMLElement | DocumentFragment {
    const rows = group.items.map((item) => this.buildRow(item));

    if (group.label === undefined) {
      const fragment = document.createDocumentFragment();
      fragment.append(...rows);

      return fragment;
    }

    const heading = document.createElement("div");
    heading.className = "ird-ac-heading";
    heading.id = `${this.panel!.id}-g${index}`;
    heading.textContent = group.label;

    const el = document.createElement("div");
    el.setAttribute("role", "group");
    el.setAttribute("aria-labelledby", heading.id);
    el.append(heading, ...rows);

    return el;
  }

  private buildRow(item: AutocompleteItem): HTMLDivElement {
    const el = document.createElement("div");
    el.className = "ird-ac-option";
    el.id = `${this.panel!.id}-o${this.rows.length}`;
    el.dataset.index = String(this.rows.length);
    el.setAttribute("role", "option");
    el.setAttribute("aria-selected", "false");
    el.textContent = item.label;
    this.rows.push({ item, el });

    return el;
  }

  private rowIndexOf(target: EventTarget | null): number {
    const row = target instanceof Element ? target.closest<HTMLElement>(".ird-ac-option") : null;

    return row ? Number(row.dataset.index) : -1;
  }

  // --- Highlight ---

  /** The highlight a freshly drawn list starts with. */
  private highlightInitial(): void {
    if (!this.isPickOnly || this.rows.length === 0) return;

    const index =
      foldForSearch(this.query) === ""
        ? this.rows.findIndex((row) => row.item.value === this.picked)
        : bestMatchIndex(
            this.rows.map((row) => row.item),
            this.query,
          );

    if (index === -1) return;

    this.highlight(index, false);
    this.centerRow(this.rows[index].el);
  }

  private highlightValue(value: string): boolean {
    const index = this.rows.findIndex((row) => row.item.value === value);

    if (index === -1) return false;

    this.highlight(index, true);

    return true;
  }

  private step(by: number): void {
    if (!this.isShowing()) {
      this.startBrowsing();

      if (this.highlighted !== -1) return;
    }

    if (this.rows.length === 0) return;

    this.touched = true;
    this.steered = true;

    if (this.highlighted === -1) {
      if (!this.highlightValue(this.value)) this.highlight(by > 0 ? 0 : this.rows.length - 1, true);

      return;
    }

    this.highlight(Math.min(Math.max(this.highlighted + by, 0), this.rows.length - 1), true);
  }

  private highlight(index: number, scroll: boolean): void {
    this.rows[this.highlighted]?.el.setAttribute("aria-selected", "false");
    this.highlighted = index;

    const row = this.rows[index];

    if (!row) return;

    row.el.setAttribute("aria-selected", "true");
    this.input!.setAttribute("aria-activedescendant", row.el.id);

    if (scroll) this.scrollToRow(row.el);
  }

  /** Scrolls the list alone, never the page, and brings a group's heading along with its first row. */
  private scrollToRow(row: HTMLElement): void {
    const panel = this.panel!;
    const previous = row.previousElementSibling;
    const first = previous instanceof HTMLElement && previous.className === "ird-ac-heading" ? previous : row;
    const bottom = row.offsetTop + row.offsetHeight;

    if (first.offsetTop < panel.scrollTop) panel.scrollTop = first.offsetTop;
    else if (bottom > panel.scrollTop + panel.clientHeight) panel.scrollTop = bottom - panel.clientHeight;
  }

  /** Shows what is on both sides of the row a list starts at: its neighbors are the likely next choice. */
  private centerRow(row: HTMLElement): void {
    const panel = this.panel!;

    panel.scrollTop = row.offsetTop - (panel.clientHeight - row.offsetHeight) / 2;
  }

  // --- Position ---

  private readonly handleViewportChange = (event: Event): void => {
    if (event.target === this.panel || !this.isOpen) return;

    if (isInView(this)) this.place();
    else this.cancel();
  };

  /**
   * Places the list against the window rather than the field's box: the settings
   * window's cards clip whatever sticks out of them. Below the field, or above
   * it when it does not fit below and there is more room there.
   */
  private place(): void {
    const panel = this.panel!;

    if (panel.hidden) return;

    const rect = this.getBoundingClientRect();
    const below = window.innerHeight - rect.bottom - 2 * PANEL_GAP;
    const above = rect.top - 2 * PANEL_GAP;
    const scrollTop = panel.scrollTop;

    panel.style.maxHeight = `${PANEL_MAX_HEIGHT}px`;

    const up = panel.offsetHeight > below && above > below;

    panel.style.maxHeight = `${Math.max(0, Math.min(PANEL_MAX_HEIGHT, up ? above : below))}px`;
    panel.style.left = `${rect.left}px`;
    panel.style.width = `${rect.width}px`;
    panel.style.top = up ? "auto" : `${rect.bottom + PANEL_GAP}px`;
    panel.style.bottom = up ? `${window.innerHeight - rect.top + PANEL_GAP}px` : "auto";
    panel.scrollTop = scrollTop;
  }

  // --- The field ---

  private showPicked(): void {
    if (!this.input) return;

    const item = this.groups.flatMap((group) => group.items).find((row) => row.value === this.picked);

    this.input.value = item?.label ?? "";
    this.selectText();
  }

  /** While the field is in use its text stays selected, so typing starts a new search instead of adding to a name. */
  private selectText(): void {
    if (this.isPickOnly && document.activeElement === this.input) this.input!.select();
  }

  private updateButtons(): void {
    if (!this.clearBtn || !this.arrow) return;

    const clearable = this.input!.value !== "" && (!this.isPickOnly || this.searching);

    this.clearBtn.hidden = !clearable || !this.hasOwnClearButton;
    this.arrow.hidden = !this.isPickOnly || clearable;
  }

  private emitChange(): void {
    this.dispatchEvent(new Event("change"));
  }
}

if (typeof customElements !== "undefined") {
  if (!customElements.get("ird-autocomplete")) {
    customElements.define("ird-autocomplete", AutocompleteInput);
  }
}

export { AutocompleteInput };
