// @vitest-environment jsdom
import { USAGE_PREVIEW_PATH, type UsageDataPreview } from "@iracedeck/app-constants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_WINDOW_FLAG } from "./settings-window-context.js";
import { asUsagePreview, formatUsageDate, PREVIEW_POLL_MS, statusLines, USAGE_DATA_COPY } from "./usage-data.js";

const COLLECTING: UsageDataPreview = {
  status: {
    state: "collecting",
    lastSentDate: "2026-11-27",
    erasePending: false,
    hasId: true,
    resetUnsaved: false,
    additions: [],
  },
  installIds: ["0b6f1c2e-4d3a-4f5b-9c8d-7e6f5a4b3c2d"],
  nextSend: { schema: 1, install: [{ day: "2026-11-28" }], sessions: [] },
  today: { day: "2026-11-29", presses: { "black-box": { "lap-timing": 3 } } },
  lastSent: { date: "2026-11-27", envelope: { schema: 1, sessions: [{ track: "1" }] } },
};

const OFF: UsageDataPreview = {
  status: { state: "off", lastSentDate: null, erasePending: false, hasId: false, resetUnsaved: false, additions: [] },
  installIds: [],
  nextSend: null,
  today: null,
  lastSent: null,
};

/** A preview differing from COLLECTING in its status only. */
const withStatus = (status: Partial<UsageDataPreview["status"]>, rest: Partial<UsageDataPreview> = {}) => ({
  ...COLLECTING,
  ...rest,
  status: { ...COLLECTING.status, ...status },
});

let send: ReturnType<typeof vi.fn>;
let fetchMock: ReturnType<typeof vi.fn>;

function respondWith(body: unknown, ok = true): void {
  fetchMock = vi.fn(async () => ({ ok, json: async () => body }));
  vi.stubGlobal("fetch", fetchMock);
}

/** Let the fetch chain and its render settle. */
const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

async function mount(): Promise<HTMLElement> {
  const el = document.createElement("ird-usage-data");
  document.body.appendChild(el);
  await settle();

  return el;
}

const text = (el: Element) => el.textContent ?? "";
const statusTexts = (el: HTMLElement) => [...el.querySelectorAll(".ird-usage-status")].map(text);
const byClass = (el: HTMLElement, className: string) => el.querySelector<HTMLButtonElement>(`.${className}`);

async function click(el: HTMLElement | null): Promise<void> {
  el?.click();
  await settle();
}

beforeEach(() => {
  (window as unknown as Record<string, unknown>)[SETTINGS_WINDOW_FLAG] = true;
  send = vi.fn().mockResolvedValue(undefined);
  (window as unknown as { SDPIComponents: unknown }).SDPIComponents = { streamDeckClient: { send } };
  respondWith(COLLECTING);
});

afterEach(() => {
  document.body.replaceChildren();
  delete (window as unknown as Record<string, unknown>)[SETTINGS_WINDOW_FLAG];
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ird-usage-data", () => {
  it("asks the plugin's preview route, with no parameters", async () => {
    await mount();

    expect(fetchMock).toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]?.[0]).toBe(USAGE_PREVIEW_PATH);
  });

  it("is inert outside the settings window, where the route does not exist", async () => {
    delete (window as unknown as Record<string, unknown>)[SETTINGS_WINDOW_FLAG];

    const el = await mount();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(el.children).toHaveLength(0);
  });

  describe("the status line", () => {
    it("says when something was last sent, as a day month year date", async () => {
      expect(statusTexts(await mount())).toEqual(["Last sent: 27 Nov 2026"]);
    });

    it("says nothing was sent yet while collecting with no send", async () => {
      respondWith(withStatus({ lastSentDate: null }));

      expect(statusTexts(await mount())).toEqual(["Nothing sent yet"]);
    });

    it("says iracedeck.com paused collection", async () => {
      respondWith(withStatus({ state: "paused" }));

      expect(statusTexts(await mount())).toEqual(["Paused by iracedeck.com until the next update"]);
    });

    it("names a pending deletion, whether or not sharing is on", async () => {
      respondWith({ ...OFF, status: { ...OFF.status, erasePending: true, hasId: true } });

      expect(statusTexts(await mount())).toEqual([
        "Deletion requested: it will be sent when iracedeck.com can be reached.",
      ]);
    });

    it("says when a reset could not be saved yet", async () => {
      respondWith(withStatus({ resetUnsaved: true, lastSentDate: null }));

      expect(statusTexts(await mount())).toEqual([USAGE_DATA_COPY.resetUnsaved, USAGE_DATA_COPY.nothingSent]);
    });

    it("puts a pending deletion above what sharing is doing", async () => {
      respondWith(withStatus({ erasePending: true, lastSentDate: null }));

      expect(statusTexts(await mount())).toEqual([USAGE_DATA_COPY.erasePending, USAGE_DATA_COPY.nothingSent]);
    });

    it("says nothing more while off: the unticked box already says it", async () => {
      respondWith(OFF);

      expect(statusTexts(await mount())).toEqual([]);
    });

    it("shows nothing about additions when there are none", async () => {
      expect((await mount()).querySelector(".ird-usage-added")).toBeNull();
    });

    it.each(["collecting", "paused", "off"] as const)(
      "names what was added since the yes, one line per addition, while the client says %s",
      async (state) => {
        const additions = [
          { version: "3.13.0", text: "The session note says <b>how many</b> incidents you had." },
          { version: "3.12.0", text: "The session note says how many times you refuelled." },
        ];

        respondWith(withStatus({ state, additions }));

        const added = (await mount()).querySelector(".ird-usage-added");

        expect(added?.querySelector("p")?.textContent).toBe("Added to what's shared since you said yes:");
        // Text, never markup.
        expect([...(added?.querySelectorAll("li") ?? [])].map(text)).toEqual([
          "3.13.0: The session note says <b>how many</b> incidents you had.",
          "3.12.0: The session note says how many times you refuelled.",
        ]);
      },
    );

    it.each([undefined, "none", [{ version: "3.12.0" }], [null]])("refuses a preview whose additions are %j", (bad) => {
      expect(asUsagePreview({ ...COLLECTING, status: { ...COLLECTING.status, additions: bad } })).toBeUndefined();
    });

    it("shows no status and no ID actions when the preview cannot be had", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("offline");
        }),
      );

      const el = await mount();

      expect(statusTexts(el)).toEqual([]);
      expect(byClass(el, "ird-usage-reset")).toBeNull();
      expect(byClass(el, "ird-usage-delete")).toBeNull();
    });
  });

  describe("Reset my ID and Delete my data", () => {
    it("offers both while sharing is on and there is an ID", async () => {
      const el = await mount();

      expect(text(byClass(el, "ird-usage-reset")!)).toBe("Reset my ID");
      expect(text(byClass(el, "ird-usage-delete")!)).toBe("Delete my data");
    });

    it("offers neither when there is no ID", async () => {
      respondWith(withStatus({ hasId: false }));

      const el = await mount();

      expect(byClass(el, "ird-usage-reset")).toBeNull();
      expect(byClass(el, "ird-usage-delete")).toBeNull();
    });

    it("offers Delete but not Reset while off with a retired ID", async () => {
      // Off, the install ID is already retired (§5.7): resetting would mint one
      // for nothing, while deleting what was stored under it still matters.
      respondWith({ ...OFF, status: { ...OFF.status, hasId: true } });

      const el = await mount();

      expect(byClass(el, "ird-usage-reset")).toBeNull();
      expect(byClass(el, "ird-usage-delete")).not.toBeNull();
    });

    it("resets at once, with no confirm, naming only the event, and asks again", async () => {
      const el = await mount();
      const before = fetchMock.mock.calls.length;

      await click(byClass(el, "ird-usage-reset"));

      expect(send).toHaveBeenCalledExactlyOnceWith("sendToPlugin", { event: "usageDataReset" });
      expect(el.querySelector(".ird-usage-confirm")).toBeNull();
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    });

    it("asks before deleting, with the spec's words, and sends nothing until confirmed", async () => {
      const el = await mount();

      await click(byClass(el, "ird-usage-delete"));

      expect(send).not.toHaveBeenCalled();
      expect(text(el.querySelector(".ird-usage-confirm-text")!)).toBe(
        "This asks iracedeck.com to delete every daily summary stored under this computer's IDs. Session notes carry no ID, so nothing can find them; they are deleted after 24 months.",
      );
      expect(text(byClass(el, "ird-usage-confirm-delete")!)).toBe("Delete");
      expect(text(byClass(el, "ird-usage-confirm-cancel")!)).toBe("Cancel");
    });

    it("sends nothing on Cancel and closes the question", async () => {
      const el = await mount();

      await click(byClass(el, "ird-usage-delete"));
      await click(byClass(el, "ird-usage-confirm-cancel"));

      expect(send).not.toHaveBeenCalled();
      expect(el.querySelector(".ird-usage-confirm")).toBeNull();
    });

    it("sends the erase on Delete, naming only the event, and asks again", async () => {
      const el = await mount();
      await click(byClass(el, "ird-usage-delete"));
      const before = fetchMock.mock.calls.length;

      await click(byClass(el, "ird-usage-confirm-delete"));

      expect(send).toHaveBeenCalledExactlyOnceWith("sendToPlugin", { event: "usageDataErase" });
      expect(el.querySelector(".ird-usage-confirm")).toBeNull();
      expect(fetchMock.mock.calls.length).toBeGreaterThan(before);
    });
  });

  describe("See exactly what's sent", () => {
    async function openViewer(): Promise<HTMLElement> {
      const el = await mount();
      await click(byClass(el, "ird-usage-see"));

      return el;
    }

    const tab = (el: HTMLElement, name: "next" | "last") =>
      el.querySelector<HTMLButtonElement>(`.ird-usage-tab[data-tab="${name}"]`);
    const panel = (el: HTMLElement) => el.querySelector(".ird-usage-panel")!;
    const blocks = (el: HTMLElement) => [...el.querySelectorAll(".ird-usage-json")].map((pre) => JSON.parse(text(pre)));

    it("is closed until asked, and says so on its button", async () => {
      const el = await mount();
      const see = byClass(el, "ird-usage-see")!;

      expect(text(see)).toBe("See exactly what's sent");
      expect(see.getAttribute("aria-expanded")).toBe("false");
      expect(el.querySelector(".ird-usage-viewer")).toBeNull();

      await click(see);

      expect(byClass(el, "ird-usage-see")!.getAttribute("aria-expanded")).toBe("true");
    });

    it("opens on Next send: what would be sent now, then today's report marked as still collecting", async () => {
      const el = await openViewer();

      expect(tab(el, "next")!.getAttribute("aria-selected")).toBe("true");
      expect([...panel(el).querySelectorAll(".ird-usage-heading")].map(text)).toEqual([
        "Waiting to be sent",
        "Today so far: still being collected, sent after the day ends",
      ]);
      expect(blocks(el)).toEqual([COLLECTING.nextSend, COLLECTING.today]);
    });

    it("pretty-prints the JSON", async () => {
      const el = await openViewer();

      expect(text(el.querySelector(".ird-usage-json")!)).toBe(JSON.stringify(COLLECTING.nextSend, null, 2));
    });

    it("shows the last accepted request and its date on Last sent", async () => {
      const el = await openViewer();

      await click(tab(el, "last"));

      expect(text(panel(el).querySelector(".ird-usage-heading")!)).toBe("Sent 27 Nov 2026");
      expect(blocks(el)).toEqual([COLLECTING.lastSent?.envelope]);
    });

    it("says when nothing is waiting and nothing was sent", async () => {
      respondWith(withStatus({ lastSentDate: null }, { nextSend: null, today: null, lastSent: null }));
      const el = await openViewer();

      expect(text(panel(el))).toBe("Nothing is waiting to be sent.");

      await click(tab(el, "last"));

      expect(text(panel(el))).toBe("Nothing sent yet");
    });

    it("shows only the off note while sharing is off and nothing was sent", async () => {
      respondWith(OFF);
      const el = await openViewer();

      expect(text(el.querySelector(".ird-usage-viewer")!)).toBe("Nothing is collected while sharing is off.");
      expect(el.querySelector(".ird-usage-tab")).toBeNull();
      expect(el.querySelector(".ird-usage-json")).toBeNull();
    });

    it("shows the last sent request, install ID included, under the off note after an opt-out", async () => {
      const envelope = { schema: 1, installId: "0b6f1c2e-4d3a-4f5b-9c8d-7e6f5a4b3c2d", install: [], sessions: [] };
      respondWith({
        ...OFF,
        status: { ...OFF.status, lastSentDate: "2026-11-27", hasId: true },
        lastSent: { date: "2026-11-27", envelope },
      });
      const el = await openViewer();
      const viewer = el.querySelector(".ird-usage-viewer")!;

      expect(text(viewer.querySelector(".ird-usage-note")!)).toBe("Nothing is collected while sharing is off.");
      expect(viewer.firstElementChild?.className).toBe("ird-usage-note");
      expect(text(panel(el).querySelector(".ird-usage-heading")!)).toBe("Sent 27 Nov 2026");
      expect(blocks(el)).toEqual([envelope]);
      expect(text(viewer)).toContain("0b6f1c2e-4d3a-4f5b-9c8d-7e6f5a4b3c2d");
      // No Next send while off: nothing is collected or waiting.
      expect(el.querySelector(".ird-usage-tab")).toBeNull();
    });

    const ids = (el: HTMLElement) => [...el.querySelectorAll(".ird-usage-ids li")].map(text);

    it("still shows the install ID after an opt-out when the last sent request had session notes alone (#1931)", async () => {
      const envelope = { schema: 1, installReports: [], sessionReports: [{ track: "1" }] };
      respondWith({
        ...OFF,
        status: { ...OFF.status, lastSentDate: "2026-11-27", hasId: true },
        installIds: ["0b6f1c2e-4d3a-4f5b-9c8d-7e6f5a4b3c2d"],
        lastSent: { date: "2026-11-27", envelope },
      });
      const el = await openViewer();

      expect(text(el.querySelector(".ird-usage-ids .ird-usage-note")!)).toBe("This computer's ID:");
      expect(ids(el)).toEqual(["0b6f1c2e-4d3a-4f5b-9c8d-7e6f5a4b3c2d"]);
    });

    it("lists the IDs from before a reset too, on either tab, as text", async () => {
      respondWith({ ...COLLECTING, installIds: ["new", "<b>old</b>"] });
      const el = await openViewer();

      expect(text(el.querySelector(".ird-usage-ids .ird-usage-note")!)).toBe("This computer's IDs, past and present:");
      expect(ids(el)).toEqual(["new", "<b>old</b>"]);

      await click(tab(el, "last"));

      expect(ids(el)).toEqual(["new", "<b>old</b>"]);
    });

    it("a poll keeps a selected ID, and catches up once nothing is selected", async () => {
      const el = await openViewer();
      const id = el.querySelector(".ird-usage-ids li")!;
      const poll = () => (el as unknown as { load(): Promise<void> }).load();

      document.getSelection()!.selectAllChildren(id);
      respondWith({ ...COLLECTING, today: { day: "2026-11-30" } });
      await poll();
      expect(id.isConnected).toBe(true);

      document.getSelection()!.removeAllRanges();
      await poll();
      expect(blocks(el)[1]).toEqual({ day: "2026-11-30" });
    });

    it("shows no ID line when there is none", async () => {
      respondWith(OFF);

      expect((await openViewer()).querySelector(".ird-usage-ids")).toBeNull();
    });

    it.each([undefined, "id", [1]])("refuses a preview whose install IDs are %j", (bad) => {
      expect(asUsagePreview({ ...COLLECTING, installIds: bad })).toBeUndefined();
    });

    it("says it cannot show anything when the route fails or answers something else", async () => {
      for (const respond of [() => respondWith({}, false), () => respondWith({ status: { state: "weird" } })]) {
        document.body.replaceChildren();
        respond();

        const el = await openViewer();

        expect(text(el.querySelector(".ird-usage-viewer")!)).toBe("What's sent can't be shown right now.");
      }
    });

    it("renders report values as text, never as markup", async () => {
      respondWith({ ...COLLECTING, nextSend: { name: "<img src=x onerror=alert(1)>" } });
      const el = await openViewer();

      expect(el.querySelector("img")).toBeNull();
      expect(text(el.querySelector(".ird-usage-json")!)).toContain("<img src=x onerror=alert(1)>");
    });
  });

  describe("staying current", () => {
    it("asks again on every poll tick while its pane is open", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      await mount();
      const before = fetchMock.mock.calls.length;

      vi.advanceTimersByTime(PREVIEW_POLL_MS);
      await settle();

      expect(fetchMock.mock.calls.length).toBe(before + 1);
    });

    it("does not ask while its pane is hidden", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const pane = document.createElement("section");
      pane.hidden = true;
      document.body.appendChild(pane);
      const el = document.createElement("ird-usage-data");
      pane.appendChild(el);
      await settle();

      vi.advanceTimersByTime(PREVIEW_POLL_MS * 3);
      await settle();

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("picks up a change on the next tick (the checkbox above it gets no settings echo)", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      respondWith(OFF);
      const el = await mount();

      expect(statusTexts(el)).toEqual([]);

      fetchMock.mockImplementation(async () => ({ ok: true, json: async () => withStatus({ lastSentDate: null }) }));
      vi.advanceTimersByTime(PREVIEW_POLL_MS);
      await settle();

      expect(statusTexts(el)).toEqual(["Nothing sent yet"]);
    });

    it("does not repaint on a poll that changed nothing", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const el = await mount();
      await click(byClass(el, "ird-usage-see"));
      const see = byClass(el, "ird-usage-see");
      const json = el.querySelector(".ird-usage-json");

      vi.advanceTimersByTime(PREVIEW_POLL_MS);
      await settle();

      expect(byClass(el, "ird-usage-see")).toBe(see);
      expect(el.querySelector(".ird-usage-json")).toBe(json);
    });

    describe("does not repaint when only something not on screen changed", () => {
      /** Answer the next poll with `body` and let it land. */
      async function nextPoll(body: unknown): Promise<void> {
        fetchMock.mockImplementation(async () => ({ ok: true, json: async () => body }));
        vi.advanceTimersByTime(PREVIEW_POLL_MS);
        await settle();
      }

      const nodes = (el: HTMLElement) => [...el.querySelectorAll("*")];

      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      });

      it("today's tally changing while the viewer is closed", async () => {
        const el = await mount();
        const before = nodes(el);

        await nextPoll({ ...COLLECTING, today: { day: "2026-11-29", presses: { "black-box": { "lap-timing": 4 } } } });

        expect(nodes(el)).toHaveLength(before.length);
        nodes(el).forEach((node, i) => expect(node).toBe(before[i]));
      });

      it("today's tally and the next send changing while the viewer shows Last sent", async () => {
        const el = await mount();
        await click(byClass(el, "ird-usage-see"));
        await click(el.querySelector<HTMLButtonElement>('.ird-usage-tab[data-tab="last"]'));
        const before = nodes(el);

        await nextPoll({
          ...COLLECTING,
          nextSend: { schema: 1, install: [{ day: "2026-11-29" }], sessions: [] },
          today: { day: "2026-11-30", presses: {} },
        });

        nodes(el).forEach((node, i) => expect(node).toBe(before[i]));
        expect(nodes(el)).toHaveLength(before.length);
      });

      it("the first answer failing while the viewer is closed, which looks the same as waiting for it", async () => {
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => {
            throw new Error("offline");
          }),
        );
        const el = document.createElement("ird-usage-data");
        document.body.appendChild(el);
        // Painted at once, before the first answer: the pending card.
        const before = nodes(el);

        await settle();

        expect(nodes(el)).toHaveLength(before.length);
        nodes(el).forEach((node, i) => expect(node).toBe(before[i]));
      });

      it("control: today's tally changing while the viewer shows Next send does repaint", async () => {
        const el = await mount();
        await click(byClass(el, "ird-usage-see"));
        const json = el.querySelectorAll(".ird-usage-json")[1];
        const today = { day: "2026-11-29", presses: { "black-box": { "lap-timing": 4 } } };

        await nextPoll({ ...COLLECTING, today });

        expect(el.querySelectorAll(".ird-usage-json")[1]).not.toBe(json);
        expect(JSON.parse(el.querySelectorAll(".ird-usage-json")[1]!.textContent ?? "")).toEqual(today);
      });
    });

    it("stops on pagehide, starts again on pageshow, and answers neither once removed", async () => {
      vi.useFakeTimers();
      const el = document.createElement("ird-usage-data");
      document.body.appendChild(el);
      await vi.advanceTimersByTimeAsync(0);

      window.dispatchEvent(new Event("pagehide"));
      fetchMock.mockClear();
      await vi.advanceTimersByTimeAsync(PREVIEW_POLL_MS * 3);
      expect(fetchMock).not.toHaveBeenCalled();

      window.dispatchEvent(new Event("pageshow"));
      await vi.advanceTimersByTimeAsync(PREVIEW_POLL_MS);
      expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);

      el.remove();
      fetchMock.mockClear();
      window.dispatchEvent(new Event("pageshow"));
      await vi.advanceTimersByTimeAsync(PREVIEW_POLL_MS * 2);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("stops polling once removed", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const el = await mount();
      el.remove();
      const before = fetchMock.mock.calls.length;

      vi.advanceTimersByTime(PREVIEW_POLL_MS * 3);
      await settle();

      expect(fetchMock.mock.calls.length).toBe(before);
    });

    describe("an element removed before the page is parsed", () => {
      beforeEach(() => {
        Object.defineProperty(document, "readyState", { value: "loading", configurable: true });
      });

      afterEach(() => {
        delete (document as unknown as Record<string, unknown>).readyState;
      });

      it("builds its card when it is put back after the page is parsed", async () => {
        const el = document.createElement("ird-usage-data");
        document.body.appendChild(el);
        el.remove();

        // The page finishes parsing while the element is out of the document.
        delete (document as unknown as Record<string, unknown>).readyState;
        document.dispatchEvent(new Event("DOMContentLoaded"));
        await settle();

        document.body.appendChild(el);
        await settle();

        expect(el.querySelector(".ird-usage-data")).not.toBeNull();
        expect(fetchMock).toHaveBeenCalled();
        expect(statusTexts(el)).toEqual(["Last sent: 27 Nov 2026"]);
      });

      it("builds one card when it is put back before the page is parsed", async () => {
        const el = document.createElement("ird-usage-data");
        document.body.appendChild(el);
        el.remove();
        document.body.appendChild(el);

        delete (document as unknown as Record<string, unknown>).readyState;
        document.dispatchEvent(new Event("DOMContentLoaded"));
        await settle();

        expect(el.querySelectorAll(".ird-usage-data")).toHaveLength(1);
      });
    });
  });
});

describe("ird-usage-data keeps keyboard focus across a re-render", () => {
  const tab = (el: HTMLElement, name: "next" | "last") =>
    el.querySelector<HTMLButtonElement>(`.ird-usage-tab[data-tab="${name}"]`);

  /** Focus a control the way a keyboard user reaches it, then press it. */
  async function press(el: HTMLElement | null): Promise<void> {
    el?.focus();
    await click(el);
  }

  it("stays on the tab just chosen", async () => {
    const el = await mount();
    await press(byClass(el, "ird-usage-see"));

    await press(tab(el, "last"));

    expect(document.activeElement).toBe(tab(el, "last"));
    expect(tab(el, "last")!.getAttribute("aria-selected")).toBe("true");
  });

  it("stays on the viewer's button as it opens and closes", async () => {
    const el = await mount();

    await press(byClass(el, "ird-usage-see"));
    expect(document.activeElement).toBe(byClass(el, "ird-usage-see"));

    await press(byClass(el, "ird-usage-see"));
    expect(document.activeElement).toBe(byClass(el, "ird-usage-see"));
  });

  it("stays on Delete as its question opens, and goes back to it when the question closes", async () => {
    const el = await mount();

    await press(byClass(el, "ird-usage-delete"));
    expect(document.activeElement).toBe(byClass(el, "ird-usage-delete"));

    await press(byClass(el, "ird-usage-confirm-cancel"));
    expect(el.querySelector(".ird-usage-confirm")).toBeNull();
    expect(document.activeElement).toBe(byClass(el, "ird-usage-delete"));

    await press(byClass(el, "ird-usage-delete"));
    await press(byClass(el, "ird-usage-confirm-delete"));
    expect(document.activeElement).toBe(byClass(el, "ird-usage-delete"));
  });

  it("falls back to the viewer's button when the focused control goes away", async () => {
    const el = await mount();
    await press(byClass(el, "ird-usage-delete"));
    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => withStatus({ hasId: false }) }));

    await press(byClass(el, "ird-usage-confirm-delete"));

    expect(byClass(el, "ird-usage-delete")).toBeNull();
    expect(document.activeElement).toBe(byClass(el, "ird-usage-see"));
  });

  it("stays on a control a changed poll repaints", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const el = await mount();
    byClass(el, "ird-usage-reset")!.focus();

    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => withStatus({ lastSentDate: null }) }));
    vi.advanceTimersByTime(PREVIEW_POLL_MS);
    await settle();

    expect(statusTexts(el)).toEqual(["Nothing sent yet"]);
    expect(document.activeElement).toBe(byClass(el, "ird-usage-reset"));
  });

  it("never takes focus it did not have", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    const el = await mount();
    outside.focus();

    fetchMock.mockImplementation(async () => ({ ok: true, json: async () => withStatus({ lastSentDate: null }) }));
    vi.advanceTimersByTime(PREVIEW_POLL_MS);
    await settle();

    expect(statusTexts(el)).toEqual(["Nothing sent yet"]);
    expect(document.activeElement).toBe(outside);
  });
});

describe("formatUsageDate", () => {
  it.each([
    ["2026-11-27", "27 Nov 2026"],
    ["2026-01-05", "5 Jan 2026"],
    ["2026-12-31", "31 Dec 2026"],
  ])("formats %s as %s, whatever the viewer's time zone", (input, expected) => {
    expect(formatUsageDate(input)).toBe(expected);
  });

  it.each(["2026-13-01", "2026-00-10", "2026-11-00", "27.11.2026", ""])("shows %j as it came", (input) => {
    expect(formatUsageDate(input)).toBe(input);
  });
});

describe("asUsagePreview", () => {
  it("accepts the contract's shape", () => {
    expect(asUsagePreview(COLLECTING)).toEqual(COLLECTING);
    expect(asUsagePreview(OFF)).toEqual(OFF);
  });

  it.each([
    ["null", null],
    ["a string", "off"],
    ["no status", { nextSend: null }],
    ["an unknown state", { ...OFF, status: { ...OFF.status, state: "unavailable" } }],
    ["a non-string date", { ...OFF, status: { ...OFF.status, lastSentDate: 20261127 } }],
    ["a non-boolean flag", { ...OFF, status: { ...OFF.status, hasId: "yes" } }],
    ["a dateless last send", { ...OFF, lastSent: { envelope: {} } }],
  ])("refuses %s", (_label, body) => {
    expect(asUsagePreview(body)).toBeUndefined();
  });

  it("reads absent bodies as nothing", () => {
    expect(asUsagePreview({ status: OFF.status, installIds: [], lastSent: null })).toEqual(OFF);
  });
});

describe("statusLines", () => {
  it("is empty while off with nothing pending", () => {
    expect(statusLines(OFF)).toEqual([]);
  });
});
