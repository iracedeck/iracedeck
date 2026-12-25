/// <reference lib="dom" />
/**
 * `<ird-usage-data>` — the body of the Settings window's Usage data card
 * (issue #1814, spec §6.2), under the ordinary `usageDataEnabled` checkbox the
 * partial (`global-common-usage-data.ejs`) puts above it.
 *
 * It shows what the usage-data client is doing and holds, and offers the two
 * actions that are the client's to perform:
 *
 *  - a status line: "Last sent: <date>", "Nothing sent yet", the paused note,
 *    and the pending-deletion note;
 *  - what was added to the collected data since the user said yes (#1980), one
 *    line per addition with its version, and nothing when nothing was;
 *  - "See exactly what's sent", a read-only viewer with *Next send* and *Last
 *    sent* tabs pretty-printing the JSON of `GET /usage/preview`; while
 *    sharing is off, the off note and, when something was sent, the last
 *    accepted request. Above the JSON, on or off, it names this computer's
 *    install IDs, which the Privacy page asks for in a request for a copy: a
 *    last request with session notes alone carries none (#1931);
 *  - "Reset my ID" (no confirm, spec §6.2) and "Delete my data" (inline
 *    confirm), each one `sendToPlugin` frame naming only its event.
 *
 * Everything it shows comes from the PLUGIN, never from settings: the page
 * cannot know what was sent, what is queued or whether iracedeck.com paused
 * collection. So it reads no global settings at all and needs none of
 * `ird-enable-feature`'s care about reads racing sdpi's debounced writes.
 * Instead it asks the preview route while it is on screen, every
 * {@link PREVIEW_POLL_MS}, and once more straight after each of its own
 * commands. Polling rather than settings pushes is deliberate: the fake host
 * never echoes a write back to the socket that made it (#992), so flipping
 * the checkbox right above this element produces no push here at all, and
 * neither do a send, a reset or an erase, which change no setting.
 *
 * A poll that changed nothing repaints nothing, so a reader's selection
 * survives it. A repaint replaces the card's controls, so it puts keyboard
 * focus back where it was: on the control standing for the same thing (each
 * carries a `data-focus-key`), or, when that one is gone, on the one that
 * opened it (Delete for its question's buttons) and then on "See exactly
 * what's sent", which is always there. Focus outside the card is left alone.
 *
 * Inert outside the settings window: the route exists only on its loopback
 * server. Report bodies are rendered with `textContent` only.
 *
 * Usage:
 * ```html
 * <ird-usage-data></ird-usage-data>
 * ```
 */
import {
  USAGE_DATA_COMMANDS,
  USAGE_PREVIEW_PATH,
  type UsageDataAdditionNotice,
  type UsageDataPreview,
} from "@iracedeck/app-constants";
import { abortAfter } from "@iracedeck/fetch-utils";

import { sendToPlugin } from "./sdpi-client.js";
import { inSettingsWindow } from "./settings-window-context.js";

/** How often the preview is asked for while the card is on screen. */
export const PREVIEW_POLL_MS = 2000;

/** Deadline for one preview request; a loopback answer is immediate, so this only bounds a hung handler. */
const PREVIEW_TIMEOUT_MS = 5000;

/** @internal Exported for testing: every string the card shows. */
export const USAGE_DATA_COPY = Object.freeze({
  lastSent: (date: string) => `Last sent: ${date}`,
  nothingSent: "Nothing sent yet",
  paused: "Paused by iracedeck.com until the next update",
  added: "Added to what's shared since you said yes:",
  addition: (version: string, text: string) => `${version}: ${text}`,
  erasePending: "Deletion requested: it will be sent when iracedeck.com can be reached.",
  resetUnsaved: "Your new ID could not be saved yet. iRaceDeck keeps trying, and sends nothing until it is.",
  see: "See exactly what's sent",
  reset: "Reset my ID",
  delete: "Delete my data",
  confirmText:
    "This asks iracedeck.com to delete every daily summary stored under this computer's IDs. Session notes carry no ID, so nothing can find them; they are deleted after 24 months.",
  confirmDelete: "Delete",
  confirmCancel: "Cancel",
  tabNext: "Next send",
  tabLast: "Last sent",
  off: "Nothing is collected while sharing is off.",
  unavailable: "What's sent can't be shown right now.",
  waiting: "Waiting to be sent",
  today: "Today so far: still being collected, sent after the day ends",
  nothingWaiting: "Nothing is waiting to be sent.",
  sentOn: (date: string) => `Sent ${date}`,
  oneId: "This computer's ID:",
  manyIds: "This computer's IDs, past and present:",
});

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * `2026-11-27` → `27 Nov 2026`, the spec's form. Built by hand rather than
 * through `toLocaleDateString`, which would shift a UTC date by the viewer's
 * time zone and word it differently per machine. Anything else is shown as it
 * came, since an odd date is still more useful than none.
 *
 * @internal Exported for testing.
 */
export function formatUsageDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const month = match ? MONTHS[Number(match[2]) - 1] : undefined;

  if (!match || !month || Number(match[3]) < 1 || Number(match[3]) > 31) return date;

  return `${Number(match[3])} ${month} ${match[1]}`;
}

/**
 * Narrow a response body to the preview's shape. Checked rather than assumed,
 * because rendering happens outside the request's try/catch and a half-shaped
 * body would otherwise throw mid-render.
 *
 * @internal Exported for testing.
 */
export function asUsagePreview(body: unknown): UsageDataPreview | undefined {
  const preview = body as Partial<UsageDataPreview> | null;
  const status = preview?.status as Partial<UsageDataPreview["status"]> | undefined;

  if (!preview || typeof preview !== "object" || !status || typeof status !== "object") return undefined;

  if (status.state !== "off" && status.state !== "collecting" && status.state !== "paused") return undefined;

  if (status.lastSentDate !== null && typeof status.lastSentDate !== "string") return undefined;

  if (typeof status.erasePending !== "boolean" || typeof status.hasId !== "boolean") return undefined;

  if (typeof status.resetUnsaved !== "boolean") return undefined;

  if (!Array.isArray(status.additions) || !status.additions.every(isAdditionNotice)) return undefined;

  if (!Array.isArray(preview.installIds) || !preview.installIds.every((id) => typeof id === "string")) return undefined;

  const lastSent = preview.lastSent as Partial<NonNullable<UsageDataPreview["lastSent"]>> | null | undefined;

  if (lastSent !== null && (typeof lastSent !== "object" || typeof lastSent?.date !== "string")) return undefined;

  return {
    status: {
      state: status.state,
      lastSentDate: status.lastSentDate,
      erasePending: status.erasePending,
      hasId: status.hasId,
      resetUnsaved: status.resetUnsaved,
      additions: status.additions.map(({ version, text }) => ({ version, text })),
    },
    installIds: [...preview.installIds],
    nextSend: preview.nextSend ?? null,
    today: preview.today ?? null,
    lastSent: lastSent ? { date: lastSent.date as string, envelope: lastSent.envelope ?? null } : null,
  };
}

function isAdditionNotice(value: unknown): value is UsageDataAdditionNotice {
  const notice = value as Partial<UsageDataAdditionNotice> | null;

  return typeof notice?.version === "string" && typeof notice.text === "string";
}

type ViewerTab = "next" | "last";

/** The control that always exists: where focus lands when its own control is gone. */
const FOCUS_HOME = "see";

/** Where focus goes when a control disappears in a repaint: the control that opened it. */
const FOCUS_FALLBACK: Readonly<Record<string, string>> = {
  "confirm-delete": "delete",
  "confirm-cancel": "delete",
};

/** What the last request found: a preview, a failure, or nothing asked yet. */
type Loaded = { kind: "preview"; preview: UsageDataPreview } | { kind: "unavailable" } | { kind: "pending" };

export class UsageData extends HTMLElement {
  private initialized = false;
  private timer: ReturnType<typeof setInterval> | undefined;
  private inFlight = false;
  private loaded: Loaded = { kind: "pending" };
  /** What the last paint showed ({@link shownKey}), so a poll that changed nothing on screen does not repaint. */
  private renderedKey = "";
  private viewerOpen = false;
  private viewerTab: ViewerTab = "next";
  private confirming = false;
  private container: HTMLDivElement | null = null;

  // A host may keep a navigated-away page alive with this element still in it
  // (#903): `pagehide` is then the only sign to stop on.
  private pageHidden = false;
  private readonly onPageHide = (): void => {
    this.pageHidden = true;
    this.stopPolling();
  };
  private readonly onPageShow = (): void => {
    this.pageHidden = false;
    this.resume();
  };

  connectedCallback(): void {
    if (this.initialized) {
      // Removed before the page was parsed, the element's one start found it
      // out of the document and built nothing: build now. With a card already
      // built, only the poll needs re-arming.
      if (this.container) this.resume();
      else this.start();

      return;
    }

    this.initialized = true;

    // `pi-components.js` is a <head> script, so this element upgrades while the
    // page is still being parsed, before the settings-window bridge sets its
    // flag on DOMContentLoaded. Same wait as `ird-update-notice`.
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => this.start(), { once: true });

      return;
    }

    this.start();
  }

  disconnectedCallback(): void {
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("pageshow", this.onPageShow);
    this.stopPolling();
  }

  private stopPolling(): void {
    if (this.timer !== undefined) clearInterval(this.timer);

    this.timer = undefined;
  }

  /**
   * Build the card and start polling; idempotent, since a reconnect and the
   * page's DOMContentLoaded may both call it.
   */
  private start(): void {
    if (this.container) {
      this.resume();

      return;
    }

    if (!this.isConnected || !inSettingsWindow()) return;

    this.container = document.createElement("div");
    this.container.className = "ird-usage-data";
    this.appendChild(this.container);
    this.render();
    this.resume();
  }

  /** (Re)arm the poll and ask at once; a no-op until {@link start} has run. */
  private resume(): void {
    if (!this.container) return;

    // A listener already there is not added twice.
    window.addEventListener("pagehide", this.onPageHide);
    window.addEventListener("pageshow", this.onPageShow);

    if (this.pageHidden || this.timer !== undefined) return;

    this.timer = setInterval(() => void this.load(), PREVIEW_POLL_MS);
    void this.load();
  }

  /** Whether the card is on screen: its pane is the open one. */
  private onScreen(): boolean {
    return this.isConnected && this.closest("[hidden]") === null;
  }

  /** Ask the plugin for the preview; single-flight, and skipped while the pane is closed. */
  private async load(force = false): Promise<void> {
    if (this.inFlight || (!force && !this.onScreen())) return;

    this.inFlight = true;

    try {
      const response = await fetch(USAGE_PREVIEW_PATH, { signal: abortAfter(PREVIEW_TIMEOUT_MS), cache: "no-store" });
      const preview = response.ok ? asUsagePreview(await response.json()) : undefined;

      this.loaded = preview ? { kind: "preview", preview } : { kind: "unavailable" };
    } catch {
      this.loaded = { kind: "unavailable" };
    } finally {
      this.inFlight = false;
    }

    // A poll leaves the card alone while text in it is selected: a repaint
    // would drop the ID a reader is about to copy. The next one catches up.
    if (this.isConnected && (force || !this.hasSelection())) this.render();
  }

  private hasSelection(): boolean {
    const selection = document.getSelection();

    return (
      selection !== null &&
      !selection.isCollapsed &&
      this.container !== null &&
      this.container.contains(selection.anchorNode)
    );
  }

  /** Send one usage command, then ask again at once rather than waiting for the next tick. */
  private command(event: string): void {
    sendToPlugin({ event });
    void this.load(true);
  }

  private render(): void {
    if (!this.container) return;

    const key = this.shownKey();

    if (key === this.renderedKey) return;

    this.renderedKey = key;

    const active = document.activeElement;
    const focusKey =
      active instanceof HTMLElement && this.container.contains(active) ? active.dataset.focusKey : undefined;

    this.paint();

    if (focusKey !== undefined) this.restoreFocus(focusKey);
  }

  /**
   * Everything {@link paint} reads, and nothing it does not: the status (the
   * status lines and which buttons there are), the question, and the viewer's
   * content only while it is open, only for the tab it shows. So today's tally
   * growing with the viewer closed or on Last sent, or a failed answer where
   * none had come yet with the viewer closed, repaints nothing.
   */
  private shownKey(): string {
    const preview = this.loaded.kind === "preview" ? this.loaded.preview : undefined;
    let viewer: unknown = null;

    if (this.viewerOpen) {
      if (!preview) {
        viewer = this.loaded.kind;
      } else if (preview.status.state === "off") {
        viewer = { tab: "off", ids: preview.installIds, lastSent: preview.lastSent };
      } else if (this.viewerTab === "next") {
        viewer = { tab: "next", ids: preview.installIds, nextSend: preview.nextSend, today: preview.today };
      } else {
        viewer = { tab: "last", ids: preview.installIds, lastSent: preview.lastSent };
      }
    }

    return JSON.stringify([preview?.status ?? null, this.confirming, this.viewerOpen, viewer]);
  }

  /** Focus the control standing for `focusKey`, or the nearest one still there. */
  private restoreFocus(focusKey: string): void {
    const fallback = FOCUS_FALLBACK[focusKey];

    for (const key of [focusKey, ...(fallback === undefined ? [] : [fallback]), FOCUS_HOME]) {
      const target = this.container?.querySelector<HTMLElement>(`[data-focus-key="${key}"]`);

      if (target) {
        target.focus({ preventScroll: true });

        return;
      }
    }
  }

  private paint(): void {
    if (!this.container) return;

    this.container.replaceChildren();

    const preview = this.loaded.kind === "preview" ? this.loaded.preview : undefined;

    for (const line of preview ? statusLines(preview) : []) {
      const p = document.createElement("p");
      p.className = "ird-usage-status";
      p.textContent = line;
      this.container.appendChild(p);
    }

    if (preview && preview.status.additions.length > 0) this.container.appendChild(additions(preview.status.additions));

    const buttons = document.createElement("div");
    buttons.className = "ird-usage-buttons";

    // One label both ways; aria-expanded carries the open state.
    const see = this.button("ird-usage-see", FOCUS_HOME, USAGE_DATA_COPY.see, () => {
      this.viewerOpen = !this.viewerOpen;
      this.render();

      if (this.viewerOpen) void this.load(true);
    });
    see.setAttribute("aria-expanded", String(this.viewerOpen));
    buttons.appendChild(see);

    // Reset only while sharing is on: off, the install ID is already retired
    // (spec §5.7), and a reset would mint a new one for nothing to use.
    if (preview?.status.hasId && preview.status.state !== "off") {
      buttons.appendChild(
        this.button("ird-usage-reset", "reset", USAGE_DATA_COPY.reset, () => this.command(USAGE_DATA_COMMANDS.reset)),
      );
    }

    // Delete whenever there is an ID, current or retired, on or off (spec §6.2).
    if (preview?.status.hasId) {
      buttons.appendChild(
        this.button("ird-usage-delete", "delete", USAGE_DATA_COPY.delete, () => {
          this.confirming = true;
          this.render();
        }),
      );
    }

    this.container.appendChild(buttons);

    if (this.confirming && preview?.status.hasId) this.container.appendChild(this.renderConfirm());

    if (this.viewerOpen) this.container.appendChild(this.renderViewer());
  }

  private renderConfirm(): HTMLElement {
    const box = document.createElement("div");
    box.className = "ird-usage-confirm";
    box.setAttribute("role", "group");

    const text = document.createElement("p");
    text.className = "ird-usage-confirm-text";
    text.textContent = USAGE_DATA_COPY.confirmText;
    box.appendChild(text);

    box.appendChild(
      this.button("ird-usage-confirm-delete", "confirm-delete", USAGE_DATA_COPY.confirmDelete, () => {
        this.confirming = false;
        this.command(USAGE_DATA_COMMANDS.erase);
        this.render();
      }),
    );
    box.appendChild(
      this.button("ird-usage-confirm-cancel", "confirm-cancel", USAGE_DATA_COPY.confirmCancel, () => {
        this.confirming = false;
        this.render();
      }),
    );

    return box;
  }

  private renderViewer(): HTMLElement {
    const viewer = document.createElement("div");
    viewer.className = "ird-usage-viewer";

    if (this.loaded.kind !== "preview") {
      // Pending renders an empty viewer for the moment the first answer takes.
      if (this.loaded.kind === "unavailable") viewer.appendChild(note(USAGE_DATA_COPY.unavailable));

      return viewer;
    }

    const preview = this.loaded.preview;

    if (preview.status.state === "off") {
      viewer.appendChild(note(USAGE_DATA_COPY.off));

      // Both outlive an opt-out: a user asking for a copy of their data reads
      // the ID here, without switching sharing back on.
      if (preview.installIds.length > 0) viewer.appendChild(installIds(preview.installIds));

      if (preview.lastSent !== null) viewer.appendChild(lastSentPanel(preview.lastSent));

      return viewer;
    }

    if (preview.installIds.length > 0) viewer.appendChild(installIds(preview.installIds));

    const tabs = document.createElement("div");
    tabs.className = "ird-usage-tabs";
    tabs.setAttribute("role", "tablist");

    for (const [tab, label] of [
      ["next", USAGE_DATA_COPY.tabNext],
      ["last", USAGE_DATA_COPY.tabLast],
    ] as const) {
      const button = this.button("ird-usage-tab", `tab-${tab}`, label, () => {
        this.viewerTab = tab;
        this.render();
      });
      button.setAttribute("role", "tab");
      button.setAttribute("aria-selected", String(this.viewerTab === tab));
      button.dataset.tab = tab;
      tabs.appendChild(button);
    }

    viewer.appendChild(tabs);

    const panel = document.createElement("div");
    panel.className = "ird-usage-panel";
    panel.setAttribute("role", "tabpanel");

    if (this.viewerTab === "next") {
      if (preview.nextSend === null && preview.today === null) panel.appendChild(note(USAGE_DATA_COPY.nothingWaiting));

      if (preview.nextSend !== null) panel.append(heading(USAGE_DATA_COPY.waiting), json(preview.nextSend));

      if (preview.today !== null) panel.append(heading(USAGE_DATA_COPY.today), json(preview.today));
    } else if (preview.lastSent === null) {
      panel.appendChild(note(USAGE_DATA_COPY.nothingSent));
    } else {
      panel.append(...lastSentContent(preview.lastSent));
    }

    viewer.appendChild(panel);

    return viewer;
  }

  private button(className: string, focusKey: string, label: string, onClick: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = className;
    button.dataset.focusKey = focusKey;
    button.textContent = label;
    button.addEventListener("click", onClick);

    return button;
  }
}

/**
 * The status lines for a preview, in order: the deletion note whenever one is
 * pending (it outlives the toggle, spec §5.7), then what sharing is doing.
 * Off says nothing more: the unticked box above already says it.
 *
 * @internal Exported for testing.
 */
export function statusLines(preview: UsageDataPreview): string[] {
  const lines: string[] = [];
  const { status } = preview;

  if (status.erasePending) lines.push(USAGE_DATA_COPY.erasePending);

  if (status.resetUnsaved) lines.push(USAGE_DATA_COPY.resetUnsaved);

  if (status.state === "paused") {
    lines.push(USAGE_DATA_COPY.paused);
  } else if (status.state === "collecting") {
    lines.push(
      status.lastSentDate
        ? USAGE_DATA_COPY.lastSent(formatUsageDate(status.lastSentDate))
        : USAGE_DATA_COPY.nothingSent,
    );
  }

  return lines;
}

/** What was added since the user said yes: a lead line, then one item per addition. */
function additions(notices: readonly UsageDataAdditionNotice[]): HTMLDivElement {
  const box = document.createElement("div");
  box.className = "ird-usage-added";

  const lead = document.createElement("p");
  lead.textContent = USAGE_DATA_COPY.added;

  const list = document.createElement("ul");

  for (const { version, text } of notices) {
    const item = document.createElement("li");
    item.textContent = USAGE_DATA_COPY.addition(version, text);
    list.appendChild(item);
  }

  box.append(lead, list);

  return box;
}

/** This computer's install IDs, as text to copy: a lead line, then one per line. */
function installIds(ids: readonly string[]): HTMLDivElement {
  const box = document.createElement("div");
  box.className = "ird-usage-ids";

  const list = document.createElement("ul");

  for (const id of ids) {
    const item = document.createElement("li");
    item.textContent = id;
    list.appendChild(item);
  }

  box.append(note(ids.length === 1 ? USAGE_DATA_COPY.oneId : USAGE_DATA_COPY.manyIds), list);

  return box;
}

function note(text: string): HTMLParagraphElement {
  const p = document.createElement("p");
  p.className = "ird-usage-note";
  p.textContent = text;

  return p;
}

function heading(text: string): HTMLHeadingElement {
  const h = document.createElement("h4");
  h.className = "ird-usage-heading";
  h.textContent = text;

  return h;
}

type LastSent = NonNullable<UsageDataPreview["lastSent"]>;

/** The last accepted request: its date, then its envelope (which carries the install ID). */
function lastSentContent(lastSent: LastSent): [HTMLHeadingElement, HTMLPreElement] {
  return [heading(USAGE_DATA_COPY.sentOn(formatUsageDate(lastSent.date))), json(lastSent.envelope)];
}

/** {@link lastSentContent} in a panel of its own, for the off viewer, which has no tabs. */
function lastSentPanel(lastSent: LastSent): HTMLDivElement {
  const panel = document.createElement("div");
  panel.className = "ird-usage-panel";
  panel.append(...lastSentContent(lastSent));

  return panel;
}

/** A read-only, pretty-printed JSON block; text only, never markup. */
function json(value: unknown): HTMLPreElement {
  const pre = document.createElement("pre");
  pre.className = "ird-usage-json";
  pre.textContent = JSON.stringify(value, null, 2);

  return pre;
}

if (typeof customElements !== "undefined" && !customElements.get("ird-usage-data")) {
  customElements.define("ird-usage-data", UsageData);
}
