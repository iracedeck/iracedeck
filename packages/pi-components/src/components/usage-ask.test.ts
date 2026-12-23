// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { USAGE_ASK_COPY } from "./usage-ask.js";

type Handler = (ev: { payload: { settings: Record<string, unknown> } }) => void;

let settings: Record<string, unknown> = {};
let handlers: Handler[] = [];
let send: ReturnType<typeof vi.fn>;

beforeEach(() => {
  settings = { usageDataEnabled: false };
  handlers = [];
  send = vi.fn().mockResolvedValue(undefined);
  history.replaceState(null, "", "#general");

  (window as unknown as { SDPIComponents: unknown }).SDPIComponents = {
    streamDeckClient: {
      send,
      getGlobalSettings: () => Promise.resolve(settings),
      didReceiveGlobalSettings: {
        subscribe: (fn: Handler) => handlers.push(fn),
        unsubscribe: (fn: Handler) => (handlers = handlers.filter((h) => h !== fn)),
      },
    },
  };
});

afterEach(() => {
  document.body.replaceChildren();
  history.replaceState(null, "", "#");
  vi.restoreAllMocks();
});

/** Mount the card and let the getGlobalSettings() promise settle. */
async function mount(): Promise<HTMLElement> {
  const el = document.createElement("ird-usage-ask");
  document.body.appendChild(el);
  await Promise.resolve();
  await Promise.resolve();

  return el;
}

const push = (next: Record<string, unknown>) => handlers.forEach((fn) => fn({ payload: { settings: next } }));
const card = (el: HTMLElement) => el.querySelector(".ird-usage-ask-title");
const byClass = (el: HTMLElement, className: string) => el.querySelector<HTMLButtonElement>(`.${className}`);
const askShownFrames = () => send.mock.calls.filter(([, payload]) => payload?.event === "usageDataAskShown");

describe("ird-usage-ask", () => {
  describe("when it asks", () => {
    it("asks while usage data is off and the user was never asked", async () => {
      const el = await mount();

      expect(card(el)?.textContent).toBe("Help make iRaceDeck better?");
      expect(el.querySelector(".ird-usage-ask-text")?.textContent).toBe(
        "iRaceDeck can send a small daily summary of how you use it, under a random ID made on this computer, and a short anonymous note about each session, such as the track, the car and roughly how long. It helps decide what to build and fix. New versions may add to what's shared, and every addition is listed on the Privacy page. Never your name, your iRacing account or session IDs, or anything you typed. You can see exactly what's sent and turn it off any time.",
      );
      expect(byClass(el, "ird-usage-ask-yes")?.textContent).toBe("Yes, share usage data");
      expect(byClass(el, "ird-usage-ask-no")?.textContent).toBe("No thanks");
      expect(byClass(el, "ird-usage-ask-more")?.textContent).toBe("What's sent? →");
    });

    it("treats an absent toggle as off", async () => {
      settings = {};

      expect(card(await mount())).not.toBeNull();
    });

    it("never asks somebody already asked", async () => {
      settings = { usageDataEnabled: false, _usageDataAskedVersion: "3.11.0" };

      expect(card(await mount())).toBeNull();
      expect(send).not.toHaveBeenCalled();
    });

    it("never asks somebody already sharing, in either stored form", async () => {
      for (const value of [true, "true"]) {
        document.body.replaceChildren();
        settings = { usageDataEnabled: value };

        expect(card(await mount()), String(value)).toBeNull();
      }

      expect(send).not.toHaveBeenCalled();
    });

    it("never asks on a window opened on Getting Started, whose block is the ask", async () => {
      history.replaceState(null, "", "#getting-started");

      expect(card(await mount())).toBeNull();
      expect(send).not.toHaveBeenCalled();
    });

    it("reads the fragment the window was opened with, not a later one", async () => {
      history.replaceState(null, "", "#getting-started");
      const el = document.createElement("ird-usage-ask");
      document.body.appendChild(el);
      history.replaceState(null, "", "#general");
      await Promise.resolve();
      await Promise.resolve();

      expect(card(el)).toBeNull();
    });

    it("renders nothing until settings arrive, rather than flashing a question", () => {
      const el = document.createElement("ird-usage-ask");
      document.body.appendChild(el);

      expect(card(el)).toBeNull();
      expect(send).not.toHaveBeenCalled();
    });

    it("is a card in the page, never a dialog", async () => {
      const el = await mount();

      expect(el.querySelector("dialog")).toBeNull();
      expect(el.querySelector('[role="dialog"]')).toBeNull();
      expect(el.querySelector('[aria-modal="true"]')).toBeNull();
    });
  });

  describe("counting as asked", () => {
    it("tells the plugin it was shown, once, as soon as it renders", async () => {
      await mount();

      expect(send).toHaveBeenCalledExactlyOnceWith("sendToPlugin", { event: "usageDataAskShown" });
    });

    it("stays on screen when the plugin's asked stamp arrives", async () => {
      // The stamp is the plugin answering THIS card's own frame; re-deciding on
      // it would make the question vanish the moment it appeared.
      const el = await mount();

      push({ usageDataEnabled: false, _usageDataAskedVersion: "3.11.0" });

      expect(card(el)).not.toBeNull();
      expect(askShownFrames()).toHaveLength(1);
    });

    it("keeps keyboard focus on a button when a push leaves the card asking", async () => {
      // The asked stamp lands a moment after the card renders, often after the
      // user tabbed to Yes: rebuilding the card on it would drop that focus.
      const el = await mount();
      const yes = byClass(el, "ird-usage-ask-yes");
      yes?.focus();

      push({ usageDataEnabled: false, _usageDataAskedVersion: "3.11.0" });

      expect(byClass(el, "ird-usage-ask-yes")).toBe(yes);
      expect(document.activeElement).toBe(yes);
    });

    it("never writes settings itself", async () => {
      const el = await mount();

      byClass(el, "ird-usage-ask-yes")?.click();
      byClass(el, "ird-usage-ask-no")?.click();

      expect(send.mock.calls.every(([event]) => event === "sendToPlugin")).toBe(true);
    });
  });

  describe("the answers", () => {
    it("Yes asks the plugin to turn usage data on, exactly as the Getting Started button does", async () => {
      const el = await mount();
      send.mockClear();

      byClass(el, "ird-usage-ask-yes")?.click();

      expect(send).toHaveBeenCalledExactlyOnceWith("sendToPlugin", { event: "enableFeature", feature: "usage-data" });
    });

    it("Yes does not flip the card itself; the arriving toggle turns it into its thanks", async () => {
      const el = await mount();

      byClass(el, "ird-usage-ask-yes")?.click();

      expect(card(el)).not.toBeNull();

      push({ usageDataEnabled: true, _usageDataAskedVersion: "3.11.0" });

      expect(card(el)).toBeNull();
      expect(el.textContent).toBe("Thanks. Usage data is on; see or change it under General → Usage data.");
    });

    it("its thanks goes when sharing is turned off again, and the question does not come back", async () => {
      const el = await mount();

      push({ usageDataEnabled: true });
      push({ usageDataEnabled: true, somethingElse: 1 });
      expect(el.querySelector(".ird-usage-ask-done")).not.toBeNull();

      push({ usageDataEnabled: false });

      expect(el.querySelector(".ird-usage-ask-done")).toBeNull();
      expect(byClass(el, "ird-usage-ask-yes")).toBeNull();
    });

    it("No sends only that it was shown, enables nothing and goes for good", async () => {
      const el = await mount();
      send.mockClear();

      byClass(el, "ird-usage-ask-no")?.click();

      expect(send).toHaveBeenCalledExactlyOnceWith("sendToPlugin", { event: "usageDataAskShown" });
      expect(card(el)).toBeNull();

      push({ usageDataEnabled: false });

      expect(card(el)).toBeNull();
    });

    it("What's sent? jumps to the Privacy pane through the page's own jump", async () => {
      const el = await mount();

      expect(byClass(el, "ird-usage-ask-more")?.dataset.jump).toBe("privacy");
    });
  });

  describe("a client that is not there while the page is parsed", () => {
    let client: unknown;

    beforeEach(() => {
      // pi-components.js runs in <head>: the element upgrades mid-parse,
      // before the settings-window bridge has installed its client.
      Object.defineProperty(document, "readyState", { value: "loading", configurable: true });
      const sdpi = (window as unknown as { SDPIComponents: { streamDeckClient?: unknown } }).SDPIComponents;
      client = sdpi.streamDeckClient;
      delete sdpi.streamDeckClient;
    });

    afterEach(() => {
      delete (document as unknown as Record<string, unknown>).readyState;
    });

    const installClient = () => {
      (window as unknown as { SDPIComponents: { streamDeckClient?: unknown } }).SDPIComponents.streamDeckClient =
        client;
    };

    it("subscribes and reads once the page is parsed and the client is there", async () => {
      const el = document.createElement("ird-usage-ask");
      document.body.appendChild(el);
      await Promise.resolve();

      expect(card(el)).toBeNull();

      installClient();
      document.dispatchEvent(new Event("DOMContentLoaded"));
      await Promise.resolve();
      await Promise.resolve();

      expect(card(el)).not.toBeNull();
      expect(handlers).toHaveLength(1);
      expect(askShownFrames()).toHaveLength(1);
    });

    it("reads the fragment it was opened with, even though it reads settings later", async () => {
      history.replaceState(null, "", "#getting-started");
      const el = document.createElement("ird-usage-ask");
      document.body.appendChild(el);
      history.replaceState(null, "", "#general");

      installClient();
      document.dispatchEvent(new Event("DOMContentLoaded"));
      await Promise.resolve();
      await Promise.resolve();

      expect(card(el)).toBeNull();
    });

    it("gives up the wait when removed before the page is parsed", async () => {
      const el = document.createElement("ird-usage-ask");
      document.body.appendChild(el);
      el.remove();

      installClient();
      document.dispatchEvent(new Event("DOMContentLoaded"));
      await Promise.resolve();
      await Promise.resolve();

      expect(handlers).toHaveLength(0);
      expect(send).not.toHaveBeenCalled();
    });
  });

  it("subscribes once, whatever the page's state when it connects", async () => {
    await mount();

    expect(handlers).toHaveLength(1);
  });

  it("drops its content and its subscription when removed", async () => {
    const el = await mount();

    el.remove();

    expect(el.children).toHaveLength(0);
    expect(handlers).toHaveLength(0);
  });

  it("keeps its strings in one place", () => {
    expect(Object.keys(USAGE_ASK_COPY).sort()).toEqual(["more", "no", "text", "title", "yes"]);
  });
});
