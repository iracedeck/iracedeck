/// <reference lib="dom" />
/**
 * The settings window's Camera Groups card (issue #1653): every camera group
 * name the plugin remembers, with the tracks whose latest camera list holds it
 * and when it was last seen, sorted by name or by last seen, with a Remove per
 * name, Remove unseen (names not seen for a chosen time) and Remove all (#1987).
 *
 * Renders the run-scoped `_cameraCatalog` global (spec decision 4) and writes
 * nothing to it: the catalog lives in `cameras.json`, and Remove sends a
 * COMMAND, `sendToPlugin {event: "cameraCatalogRemove", name}`, which the
 * settings-window command handler checks against the catalog. The row leaves
 * once the plugin republishes the view — and comes back when a track whose file
 * still has the name is loaded, because it is still in that file (decision 7).
 * Removing never touches a key's settings.
 *
 * Remove is the two-step `ird-voice-pack-list` uses: the first press arms the
 * button ("Remove — are you sure?"), the second sends; the arm lapses after
 * {@link CAMERA_CATALOG_REMOVE_ARM_MS}, when another row is armed, or when the
 * name leaves the list. The stakes are lower than a voice pack's — a removed
 * name returns on its next sighting — but a press on the wrong row of a long
 * list is easy, and the shape is the one users already know from that card.
 *
 * Settings-window only: a Property Inspector's `sendToPlugin` goes to its own
 * action, where nothing handles this command (`partials/camera-groups.ejs`).
 *
 * Remove unseen and Remove all (#1987) take the same two presses, and their
 * armed label says how many names will go. They send
 * `{event: "cameraCatalogRemoveUnseen", days}` — an age, `null` for all, never
 * the names: the plugin decides with the same rule the count here uses
 * (`isCameraGroupUnseenSince`). Their arm also lapses when the names it counted
 * change, or the age does. The sort order and the age belong to the open window
 * and are stored nowhere.
 *
 * Every cell is `textContent`: the names come from a camera file a third party
 * wrote.
 */
import {
  CAMERA_CATALOG_KEY,
  CAMERA_GROUP_UNSEEN_DAYS,
  type CameraCatalogView,
  cameraGroupCutoff,
  type CameraGroupUnseenDays,
  DEFAULT_CAMERA_GROUP_UNSEEN_DAYS,
  isCameraGroupUnseenSince,
} from "@iracedeck/app-constants";

import { formatTrackList, parseCameraCatalog, trackNamesOf } from "./camera-groups-view.js";
import { sendToPlugin } from "./sdpi-client.js";
import { skipUnchanged } from "./settings-change-filter.js";

let styleInjected = false;

/** How long a Remove stays armed — the voice-pack list's eight seconds, for the same reasons. */
export const CAMERA_CATALOG_REMOVE_ARM_MS = 8000;

const RESTING_REMOVE_LABEL = "Remove";
const ARMED_REMOVE_LABEL = "Remove — are you sure?";

/** The card's two orders: by name, or most recently seen first. */
export type CameraCatalogSort = "name" | "last-seen";

const SORT_LABELS: Readonly<Record<CameraCatalogSort, string>> = { name: "Name", "last-seen": "Last seen" };

const UNSEEN_LABELS: Readonly<Record<CameraGroupUnseenDays, string>> = {
  30: "30 days",
  90: "90 days",
  180: "6 months",
  365: "1 year",
};

/** The two buttons that remove many names at once. */
type BulkScope = "unseen" | "all";

const BULK_LABELS: Readonly<Record<BulkScope, string>> = { unseen: "Remove unseen", all: "Remove all" };

/** One row of the card. */
export interface CameraCatalogRow {
  name: string;
  /** The tracks whose latest list holds the name, sorted, de-duplicated. */
  tracks: string[];
  /** ISO time the name was last seen, or "" when the view carries none. */
  lastSeen: string;
}

function compareRowNames(a: CameraCatalogRow, b: CameraCatalogRow): number {
  return a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.name < b.name ? -1 : 1);
}

/** Newest first; a missing or unreadable time after every readable one. */
function compareRowTimes(a: CameraCatalogRow, b: CameraCatalogRow): number {
  const seenA = Date.parse(a.lastSeen);
  const seenB = Date.parse(b.lastSeen);

  if (Number.isNaN(seenA) || Number.isNaN(seenB)) return Number(Number.isNaN(seenA)) - Number(Number.isNaN(seenB));

  return seenB - seenA;
}

/**
 * The card's rows: every remembered name, alphabetically ignoring case, or by
 * when it was last seen with ties by name. A row's tracks include the current
 * session's (the card is not about "this track").
 */
export function cameraCatalogRows(
  catalog: CameraCatalogView | null,
  sort: CameraCatalogSort = "name",
): CameraCatalogRow[] {
  if (catalog === null) return [];

  // trackNamesOf leaves the current track out, which is the picker's need; the
  // card lists every track, so it reads them through a view without a session.
  const sessionless: CameraCatalogView = { ...catalog, current: null };

  return catalog.groups
    .map((group) => ({ name: group.name, tracks: trackNamesOf(sessionless, group), lastSeen: group.lastSeen }))
    .sort((a, b) => (sort === "last-seen" ? compareRowTimes(a, b) : 0) || compareRowNames(a, b));
}

/** The names a Remove unseen (`days`) or a Remove all (`null`) pressed at `now` takes: the plugin's own rule. */
export function cameraGroupsToRemove(
  catalog: CameraCatalogView | null,
  days: CameraGroupUnseenDays | null,
  now: Date,
): string[] {
  if (catalog === null) return [];

  const cutoff = cameraGroupCutoff(days, now);
  const keep = new Set(catalog.current?.groups ?? []);

  return catalog.groups.filter((group) => isCameraGroupUnseenSince(group, cutoff, keep)).map((group) => group.name);
}

/** `2026-11-08`, in the viewer's own time zone; "" for a missing or unreadable time. */
export function formatLastSeen(iso: string): string {
  if (iso.length === 0) return "";

  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) return "";

  const pad = (n: number): string => String(n).padStart(2, "0");

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function sameNames(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((name, i) => name === b[i]);
}

export class CameraCatalogList extends HTMLElement {
  private list: HTMLDivElement | null = null;
  private _initialized = false;
  /** The armed name, or null — one name, so arming another row disarms the first. */
  private armed: string | null = null;
  private armedTimer: number | null = null;
  private armedButton: HTMLButtonElement | null = null;
  /** The armed bulk button and the names it counted, or null. Never set together with `armed`. */
  private armedBulk: { scope: BulkScope; names: string[] } | null = null;
  private catalog: CameraCatalogView | null = null;
  private sort: CameraCatalogSort = "name";
  private unseenDays: CameraGroupUnseenDays = DEFAULT_CAMERA_GROUP_UNSEEN_DAYS;
  /** Built once and outside the list, so a push never rebuilds a control in use. */
  private toolbar: HTMLDivElement | null = null;
  private count: HTMLDivElement | null = null;
  private readonly bulkButtons = new Map<BulkScope, HTMLButtonElement>();

  connectedCallback(): void {
    if (this._initialized) return;

    this._initialized = true;

    this.injectStyle();
    this.list = document.createElement("div");
    this.toolbar = this.buildToolbar();
    this.append(this.toolbar, this.list);
    this.render();
    this.hookSettings();
  }

  disconnectedCallback(): void {
    this.clearArmedState();
  }

  private injectStyle(): void {
    if (styleInjected || typeof document === "undefined") return;

    const style = document.createElement("style");
    style.textContent = `
      ird-camera-catalog-list { display: block; }
      ird-camera-catalog-list .ird-cc-toolbar {
        color: #d8d8d8;
        font-size: 9pt;
        font-family: "Segoe UI", Arial, Roboto, Helvetica, sans-serif;
      }
      ird-camera-catalog-list .ird-cc-toolbar[hidden] { display: none; }
      ird-camera-catalog-list .ird-cc-control { display: flex; align-items: center; gap: 8px; padding: 0 0 6px; }
      ird-camera-catalog-list .ird-cc-control label { display: flex; align-items: center; }
      ird-camera-catalog-list .ird-cc-control label span { width: 95px; }
      ird-camera-catalog-list .ird-cc-control select {
        padding: 3px 6px;
        font: inherit;
        color: #d8d8d8;
        background: #3d3d3d;
        border: 1px solid #555;
        border-radius: 3px;
      }
      ird-camera-catalog-list .ird-cc-count { flex: 1 1 auto; color: #969696; font-size: 8pt; }
      ird-camera-catalog-list .ird-cc-row {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 5px 0;
        color: #d8d8d8;
        font-size: 9pt;
        font-family: "Segoe UI", Arial, Roboto, Helvetica, sans-serif;
      }
      ird-camera-catalog-list .ird-cc-row + .ird-cc-row { border-top: 1px solid #3d3d3d; }
      ird-camera-catalog-list .ird-cc-text { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      ird-camera-catalog-list .ird-cc-name { color: #ffffff; overflow-wrap: anywhere; }
      ird-camera-catalog-list .ird-cc-meta { color: #b4b4b4; font-size: 8pt; overflow-wrap: anywhere; }
      ird-camera-catalog-list .ird-cc-empty { color: #969696; font-size: 9pt; padding: 3px 0; }
      ird-camera-catalog-list .ird-cc-remove {
        flex: none;
        padding: 2px 8px;
        font-size: 8pt;
        font-family: "Segoe UI", Arial, Roboto, Helvetica, sans-serif;
        color: #c9c9c9;
        background: transparent;
        border: 1px solid #555;
        border-radius: 3px;
        cursor: pointer;
      }
      ird-camera-catalog-list .ird-cc-remove:disabled { opacity: 0.5; cursor: default; }
      ird-camera-catalog-list .ird-cc-remove:not(:disabled):hover { color: #ffffff; border-color: #e05a5a; background: #3a2426; }
      ird-camera-catalog-list .ird-cc-remove-armed,
      ird-camera-catalog-list .ird-cc-remove-armed:not(:disabled):hover { color: #ffffff; border-color: #e05a5a; background: #6d2a2e; }
    `;
    document.head.appendChild(style);
    styleInjected = true;
  }

  private hookSettings(): void {
    if (!window.SDPIComponents) return;

    const key = this.getAttribute("catalog") ?? CAMERA_CATALOG_KEY;

    const onCatalog = skipUnchanged((value: unknown) => {
      this.catalog = parseCameraCatalog(value);
      this.render();
    });
    const [readCatalog] = window.SDPIComponents.useGlobalSettings(key, onCatalog);

    // sdpi hands a subscription only the pushes after it: one that came before
    // this element connected is not replayed (#1653 review). The hook's getter
    // returns the value sdpi already holds — a local read that sends nothing,
    // resolving once global settings first arrive — and skipUnchanged drops it
    // when a push delivered it first.
    void readCatalog().then(onCatalog);
  }

  /**
   * The button's look and accessible name for its state. The name always
   * carries the group, and the armed one the confirmation the text shows,
   * since an aria-label overrides the text (#1653 review).
   */
  private static dressButton(button: HTMLButtonElement, armed: boolean): void {
    const name = button.dataset.group ?? "";

    button.textContent = armed ? ARMED_REMOVE_LABEL : RESTING_REMOVE_LABEL;
    button.setAttribute("aria-label", armed ? `Remove ${name} — press again to confirm` : `Remove ${name}`);
    button.classList.toggle("ird-cc-remove-armed", armed);
    button.setAttribute("aria-pressed", armed ? "true" : "false");
  }

  private arm(name: string, button: HTMLButtonElement): void {
    this.clearArmedState();
    this.armed = name;
    this.armedButton = button;
    CameraCatalogList.dressButton(button, true);
    this.startArmTimer();
  }

  private startArmTimer(): void {
    this.armedTimer = window.setTimeout(() => {
      this.armedTimer = null;
      this.clearArmedState();
    }, CAMERA_CATALOG_REMOVE_ARM_MS);
  }

  private clearArmedState(): void {
    if (this.armedTimer !== null) window.clearTimeout(this.armedTimer);

    this.armedTimer = null;
    this.armed = null;

    const button = this.armedButton;

    this.armedButton = null;

    if (button !== null) CameraCatalogList.dressButton(button, false);

    if (this.armedBulk !== null) {
      const { scope } = this.armedBulk;

      this.armedBulk = null;
      this.dressBulkButton(scope);
    }
  }

  private buildToolbar(): HTMLDivElement {
    const toolbar = document.createElement("div");
    toolbar.className = "ird-cc-toolbar";

    const sort = this.select("Sort by", Object.entries(SORT_LABELS), this.sort, (value) => {
      this.sort = value === "last-seen" ? "last-seen" : "name";
      this.render();
    });

    const unseen = this.select(
      "Not seen for",
      CAMERA_GROUP_UNSEEN_DAYS.map((days) => [String(days), UNSEEN_LABELS[days]]),
      String(this.unseenDays),
      (value) => {
        this.unseenDays =
          CAMERA_GROUP_UNSEEN_DAYS.find((days) => String(days) === value) ?? DEFAULT_CAMERA_GROUP_UNSEEN_DAYS;
        // The arm confirmed the old age, even when both match the same names.
        this.clearArmedState();
        this.updateBulkButtons();
      },
    );
    unseen.appendChild(this.bulkButton("unseen"));

    // The count and Remove all share the list's own edges, so the armed label
    // grows away from the pointer rather than moving the button from under it.
    const summary = document.createElement("div");
    summary.className = "ird-cc-control";
    this.count = document.createElement("div");
    this.count.className = "ird-cc-count";
    summary.append(this.count, this.bulkButton("all"));

    toolbar.append(sort, unseen, summary);

    return toolbar;
  }

  /** A labelled `<select>` for the open window only: it is bound to no setting. */
  private select(
    text: string,
    options: ReadonlyArray<readonly [value: string, label: string]>,
    value: string,
    onChange: (value: string) => void,
  ): HTMLDivElement {
    const row = document.createElement("div");
    row.className = "ird-cc-control";

    const select = document.createElement("select");

    for (const [optionValue, label] of options) {
      const option = document.createElement("option");
      option.value = optionValue;
      option.textContent = label;
      select.appendChild(option);
    }

    select.value = value;
    select.addEventListener("change", () => onChange(select.value));

    const label = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = text;
    label.append(caption, select);
    row.appendChild(label);

    return row;
  }

  private bulkDays(scope: BulkScope): CameraGroupUnseenDays | null {
    return scope === "all" ? null : this.unseenDays;
  }

  private bulkNames(scope: BulkScope): string[] {
    return cameraGroupsToRemove(this.catalog, this.bulkDays(scope), new Date());
  }

  private bulkButton(scope: BulkScope): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ird-cc-remove";
    button.dataset.scope = scope;
    this.bulkButtons.set(scope, button);
    this.dressBulkButton(scope);

    button.addEventListener("click", () => {
      const names = this.bulkNames(scope);
      // A name can cross the age between the two presses with no push to say
      // so; the press then confirms a count that is no longer true, and shows
      // the new one instead of sending.
      const confirmed = this.armedBulk?.scope === scope && sameNames(this.armedBulk.names, names);

      this.clearArmedState();

      if (confirmed) {
        sendToPlugin({ event: "cameraCatalogRemoveUnseen", days: this.bulkDays(scope) });

        return;
      }

      if (names.length === 0) return;

      this.armedBulk = { scope, names };
      this.dressBulkButton(scope);
      this.startArmTimer();
    });
    CameraCatalogList.ignoreHeldEnter(button);

    return button;
  }

  private dressBulkButton(scope: BulkScope): void {
    const button = this.bulkButtons.get(scope);

    if (button === undefined) return;

    const armed = this.armedBulk?.scope === scope ? this.armedBulk.names.length : null;

    button.textContent =
      armed === null ? BULK_LABELS[scope] : `Remove ${armed} ${armed === 1 ? "group" : "groups"} — are you sure?`;
    button.classList.toggle("ird-cc-remove-armed", armed !== null);
    button.setAttribute("aria-pressed", armed === null ? "false" : "true");
  }

  /** Disable a button that would remove nothing, and drop an arm whose names are no longer the ones it counted. */
  private updateBulkButtons(): void {
    for (const [scope, button] of this.bulkButtons) {
      const names = this.bulkNames(scope);

      if (this.armedBulk?.scope === scope && !sameNames(this.armedBulk.names, names)) this.clearArmedState();

      button.disabled = names.length === 0;
    }
  }

  /**
   * A held Enter repeats its keydown, and each repeat clicks the button: the
   * first would arm it and a repeat confirm the removal before the key is
   * released (#1653 review). Repeats are cancelled, so confirming takes a
   * second, separate press; a pointer click is untouched.
   */
  private static ignoreHeldEnter(button: HTMLButtonElement): void {
    button.addEventListener("keydown", (event: KeyboardEvent) => {
      if (event.key === "Enter" && event.repeat) event.preventDefault();
    });
  }

  private removeButton(name: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "ird-cc-remove";
    // By dataset, not attribute markup: a group may be named anything.
    button.dataset.group = name;
    CameraCatalogList.dressButton(button, false);

    // A push that rebuilt the list mid-confirmation: the armed name's new button
    // is the one to dress and adopt.
    if (this.armed === name) {
      this.armedButton = button;
      CameraCatalogList.dressButton(button, true);
    }

    button.addEventListener("click", () => {
      if (this.armed === name) {
        this.clearArmedState();
        sendToPlugin({ event: "cameraCatalogRemove", name });

        return;
      }

      this.arm(name, button);
    });

    CameraCatalogList.ignoreHeldEnter(button);

    return button;
  }

  private render(): void {
    if (!this.list || !this.toolbar || !this.count) return;

    const rows = cameraCatalogRows(this.catalog, this.sort);

    this.updateBulkButtons();
    this.toolbar.hidden = rows.length === 0;
    this.count.textContent = `${rows.length} remembered ${rows.length === 1 ? "group" : "groups"}`;

    if (this.armed !== null && !rows.some((row) => row.name === this.armed)) this.clearArmedState();

    // A push rebuilds every row, focused Remove button included: the same
    // group's new button takes the focus back, so a keyboard user mid-confirm
    // can still press Enter (#1653 review). A group that left the list takes
    // the focus with it.
    const focusedName = this.focusedRowName();

    this.armedButton = null;
    this.list.textContent = "";

    if (rows.length === 0) {
      const empty = document.createElement("div");
      empty.className = "ird-cc-empty";
      empty.textContent = "No camera groups remembered yet. They are recorded from each session iRacing reports.";
      this.list.appendChild(empty);

      return;
    }

    let refocus: HTMLButtonElement | null = null;

    for (const row of rows) {
      const element = document.createElement("div");
      element.className = "ird-cc-row";
      element.dataset.name = row.name;

      const text = document.createElement("div");
      text.className = "ird-cc-text";

      const name = document.createElement("span");
      name.className = "ird-cc-name";
      name.textContent = row.name;

      const meta = document.createElement("span");
      meta.className = "ird-cc-meta";

      const where = row.tracks.length > 0 ? `On ${formatTrackList(row.tracks)}` : "On no track's current camera file";
      const when = formatLastSeen(row.lastSeen);

      meta.textContent = when.length > 0 ? `${where} · last seen ${when}` : where;

      if (row.tracks.length > 3) meta.title = row.tracks.join(", ");

      text.append(name, meta);

      const remove = this.removeButton(row.name);

      if (row.name === focusedName) refocus = remove;

      element.append(text, remove);
      this.list.appendChild(element);
    }

    refocus?.focus();
  }

  /** The group whose Remove button has the focus, or null. */
  private focusedRowName(): string | null {
    const active = document.activeElement;

    if (!(active instanceof HTMLButtonElement) || !this.list?.contains(active)) return null;

    return active.closest<HTMLElement>(".ird-cc-row")?.dataset.name ?? null;
  }
}

if (typeof customElements !== "undefined" && !customElements.get("ird-camera-catalog-list")) {
  customElements.define("ird-camera-catalog-list", CameraCatalogList);
}
