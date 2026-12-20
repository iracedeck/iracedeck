// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  effectiveValue,
  FIRST_SETTINGS_WAIT_MS,
  hideMovedOptions,
  installHideMovedOptions,
} from "./hide-moved-options.js";

/**
 * The helper is tested against the REAL `sdpi-select`, loaded from the
 * vendored bundle, because what it works around are properties of that
 * component: it offers every light-DOM option, lists its direct children in
 * the order its observer saw them added, reads an optgroup's options only when
 * its own children change, and stores a value only on a user's pick. A stand-in
 * would encode what the helper assumes rather than test it.
 *
 * The bundle keeps one settings store per page, which resolves on the first
 * settings the host sends; the first test runs before that, and connects.
 */

type Frame = { event: string; payload?: unknown };

/** What the page sent to the deck host, in order. */
const sent: Frame[] = [];

/** The socket sdpi opens to the host; it only needs to open and to record. */
class FakeSocket {
  static last: FakeSocket | undefined;

  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;

  constructor() {
    FakeSocket.last = this;
    queueMicrotask(() => this.onopen?.());
  }

  send(data: string): void {
    sent.push(JSON.parse(data) as Frame);
  }
}

type SdpiSelect = HTMLElement & { value?: unknown; updateComplete: Promise<unknown> };

type SdpiWindow = Window & {
  connectElgatoStreamDeckSocket: (
    port: number,
    uuid: string,
    registerEvent: string,
    info: string,
    actionInfo: string,
  ) => void;
};

const ACTION = { action: "com.example.action", context: "ctx", device: "dev" };

const MOVED = 'data-moved-to="replay-control"';

let connected = false;

/** The host's first settings: what resolves sdpi's settings store. */
async function connect(settings: Record<string, unknown>): Promise<void> {
  (window as unknown as SdpiWindow).connectElgatoStreamDeckSocket(
    1,
    "pi",
    "registerPropertyInspector",
    "{}",
    JSON.stringify({ ...ACTION, payload: { settings } }),
  );
  connected = true;
  await settle();
}

/** A settings push from the host, as every sdpi binding on the page receives it. */
async function pushSettings(settings: Record<string, unknown>): Promise<void> {
  FakeSocket.last?.onmessage?.({
    data: JSON.stringify({ ...ACTION, event: "didReceiveSettings", payload: { settings } }),
  });
  await settle();
}

/**
 * Lets everything after a trigger run: the helper's deferred decision and its
 * settings read, the component's observer, its option task and Lit's render.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function saves(): Frame[] {
  return sent.filter((frame) => frame.event === "setSettings");
}

/** An `sdpi-select` built from markup, created as the parser creates one: element first, then its options. */
function makeSelect(setting: string, fallback: string, optionsHtml: string): SdpiSelect {
  const el = document.createElement("sdpi-select") as SdpiSelect;

  el.setAttribute("setting", setting);
  el.setAttribute("label", setting);
  el.setAttribute("default", fallback);

  const template = document.createElement("template");

  template.innerHTML = optionsHtml;

  for (const node of Array.from(template.content.childNodes)) el.appendChild(document.importNode(node, true));

  return el;
}

async function mount(el: SdpiSelect): Promise<SdpiSelect> {
  document.body.appendChild(el);
  await el.updateComplete;
  await settle();

  return el;
}

function inner(el: SdpiSelect): HTMLSelectElement {
  const select = el.shadowRoot?.querySelector("select");

  if (!select) throw new Error("the sdpi-select rendered no select");

  return select;
}

/** The values the dropdown offers, in its order (the "no value" placeholder row excluded). */
function offered(el: SdpiSelect): string[] {
  return Array.from(inner(el).options)
    .map((option) => option.value)
    .filter((value) => value !== "");
}

/** The light-DOM option values, in document order. */
function lightValues(el: SdpiSelect): string[] {
  return Array.from(el.querySelectorAll("option")).map((option) => option.value);
}

/** A user's pick in the dropdown, as the browser delivers one: `input`, then `change`. */
async function pick(el: SdpiSelect, value: string): Promise<void> {
  const select = inner(el);

  select.value = value;
  select.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await settle();
}

const KEY_OPTIONS = `
  <option value="a">A</option>
  <option value="m1" ${MOVED}>M1 (moved to Replay Control)</option>
  <option value="b">B</option>
  <option value="m2" ${MOVED}>M2 (moved to Replay Control)</option>
`;

beforeAll(() => {
  (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;

  // A path, not a `new URL(…)`: under jsdom the global URL is not the one `fileURLToPath` accepts.
  const here = path.dirname(fileURLToPath(import.meta.url));
  const bundle = readFileSync(path.join(here, "../../browser/sdpi-components.js"), "utf-8");

  new Function(bundle)();
});

describe("before the settings arrive", () => {
  it("offers every option but blocks a pick, then decides on the first settings and re-enables", async () => {
    // Declared first: the bundle's settings store resolves once per page.
    expect(connected).toBe(false);

    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    // The render turns run on a fake clock that never reaches FIRST_SETTINGS_WAIT_MS,
    // so a slow run cannot unlock the select before the lock is checked (#1818).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      hideMovedOptions(el);

      for (let turn = 0; turn < 6; turn += 1) await vi.advanceTimersByTimeAsync(0);

      expect(lightValues(el)).toEqual(["a", "m1", "b", "m2"]);
      expect(offered(el)).toEqual(["a", "m1", "b", "m2"]);

      // A moved mode must not be pickable (and saved) while the stored value is unknown.
      expect(el.hasAttribute("disabled")).toBe(true);
      expect(inner(el).disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }

    await connect({ mode: "m2" });

    expect(offered(el)).toEqual(["a", "b", "m2"]);
    expect(el.hasAttribute("disabled")).toBe(false);
    expect(inner(el).disabled).toBe(false);
    expect(saves()).toHaveLength(0);
  });
});

describe("hideMovedOptions against the vendored sdpi-select (#1806)", () => {
  beforeEach(async () => {
    if (!connected) await connect({});

    document.body.replaceChildren();
    await pushSettings({});
    sent.length = 0;
  });

  it("removes every moved option a key does not store", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    hideMovedOptions(el);
    await pushSettings({ mode: "b" });

    expect(offered(el)).toEqual(["a", "b"]);
    expect(inner(el).value).toBe("b");
    expect(saves()).toHaveLength(0);
  });

  it("keeps the moved option a key stores, shown as its value", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    hideMovedOptions(el);
    await pushSettings({ mode: "m1" });

    expect(offered(el)).toEqual(["a", "m1", "b"]);
    expect(inner(el).value).toBe("m1");
    expect(saves()).toHaveLength(0);
  });

  it("decides again on each push, putting a restored option back in its place", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    hideMovedOptions(el);
    await pushSettings({ mode: "m2" });

    expect(offered(el)).toEqual(["a", "b", "m2"]);

    // Added back last, the component would list it after b without the re-insert.
    await pushSettings({ mode: "m1" });

    expect(offered(el)).toEqual(["a", "m1", "b"]);
    expect(lightValues(el)).toEqual(["a", "m1", "b"]);
    expect(inner(el).value).toBe("m1");

    await pushSettings({ mode: "a" });

    expect(offered(el)).toEqual(["a", "b"]);
    expect(saves()).toHaveLength(0);
  });

  it("drops a stored moved option once the user picks another, saving only the pick", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    hideMovedOptions(el);
    await pushSettings({ mode: "m1" });
    await pick(el, "b");

    expect(offered(el)).toEqual(["a", "b"]);
    expect(saves()).toHaveLength(1);
    expect(saves()[0].payload).toEqual({ mode: "b" });
  });

  it("keeps the option an alias stands for", async () => {
    const el = await mount(
      makeSelect(
        "target",
        "change-camera",
        `<option value="change-camera">Change Camera</option>
         <option value="focus-on-leader" ${MOVED}>Focus on Leader (moved to Replay Control)</option>
         <option value="focus-on-most-exciting" ${MOVED}>Focus on Most Exciting (moved to Replay Control)</option>`,
      ),
    );

    hideMovedOptions(el, { aliases: { "focus-on-exiting": "focus-on-most-exciting" } });
    await pushSettings({ target: "focus-on-exiting" });

    expect(offered(el)).toEqual(["change-camera", "focus-on-most-exciting"]);
    expect(saves()).toHaveLength(0);
  });

  it("shows a legacy key's aliased moved option as selected in the Camera Controls Mode select, with the PI script's default switch", async () => {
    const el = await mount(
      makeSelect(
        "target",
        "change-camera",
        `<option value="change-camera">Change Camera</option>
         <option value="focus-on-your-car">Focus on Your Car</option>
         <option value="focus-on-leader" ${MOVED}>Focus on Leader (moved to Replay Control)</option>
         <option value="focus-on-most-exciting" ${MOVED}>Focus on Most Exciting (moved to Replay Control)</option>
         <option value="focus-on-incident">Focus on Incident</option>`,
      ),
    );

    hideMovedOptions(el, { aliases: { "focus-on-exiting": "focus-on-most-exciting" } });
    await pushSettings({ target: "focus-on-exiting" });

    // What the PI script does while the stored value is the legacy spelling.
    el.setAttribute("default", "focus-on-most-exciting");
    await settle();

    expect(offered(el)).toEqual(["change-camera", "focus-on-your-car", "focus-on-most-exciting", "focus-on-incident"]);
    expect(inner(el).value).toBe("focus-on-most-exciting");
    expect(inner(el).selectedOptions[0]?.value).toBe("focus-on-most-exciting");
    expect(saves()).toHaveLength(0);

    // The plugin's migration arrives, and the script switches the default back.
    await pushSettings({ target: "focus-on-most-exciting" });
    el.setAttribute("default", "change-camera");
    await settle();

    expect(offered(el)).toEqual(["change-camera", "focus-on-your-car", "focus-on-most-exciting", "focus-on-incident"]);
    expect(inner(el).value).toBe("focus-on-most-exciting");
    expect(saves()).toHaveLength(0);
  });

  describe("a dial with a dotted key", () => {
    const DIAL_OPTIONS = `
      <option value="camera">Cycle Camera</option>
      <option value="car-number" ${MOVED}>Cycle by Car # (moved to Replay Control)</option>
      <option value="race-position" ${MOVED}>Cycle by Race Position (moved to Replay Control)</option>
    `;

    it("compares against the default while no mode is stored", async () => {
      const el = await mount(makeSelect("dial.mode", "car-number", DIAL_OPTIONS));

      hideMovedOptions(el);
      await pushSettings({ dial: { reverseRotation: true } });

      expect(offered(el)).toEqual(["camera", "car-number"]);
      expect(inner(el).value).toBe("car-number");

      await pushSettings({ dial: { mode: "race-position" } });

      expect(offered(el)).toEqual(["camera", "race-position"]);

      await pushSettings({ dial: { mode: "camera" } });

      expect(offered(el)).toEqual(["camera"]);
      expect(saves()).toHaveLength(0);
    });

    it("reads the default when it decides, so a default set later by script counts", async () => {
      const el = await mount(makeSelect("dial.mode", "car-number", DIAL_OPTIONS));

      hideMovedOptions(el);
      await pushSettings({});

      expect(offered(el)).toEqual(["camera", "car-number"]);

      el.setAttribute("default", "camera");
      await settle();

      expect(offered(el)).toEqual(["camera"]);
      expect(inner(el).value).toBe("camera");

      el.setAttribute("default", "car-number");
      await settle();

      expect(offered(el)).toEqual(["camera", "car-number"]);
      expect(saves()).toHaveLength(0);
    });

    // A Mode saved by a newer build matches no option, so the component draws
    // the default, which the Camera Controls PI sets to the Mode the plugin
    // reports (#1864, decision 7).
    it("reads a stored Mode with no option as the default, keeping the moved option the default names", async () => {
      const el = await mount(makeSelect("dial.mode", "car-number", DIAL_OPTIONS));

      hideMovedOptions(el);
      await pushSettings({ dial: { mode: "future-mode" } });

      expect(offered(el)).toEqual(["camera", "car-number"]);
      expect(inner(el).value).toBe("car-number");
      expect(saves()).toHaveLength(0);
    });

    it("hides every moved option for a stored Mode with no option while the default is not moved", async () => {
      const el = await mount(makeSelect("dial.mode", "camera", DIAL_OPTIONS));

      hideMovedOptions(el);
      await pushSettings({ dial: { mode: "future-mode" } });

      expect(offered(el)).toEqual(["camera"]);
      expect(inner(el).value).toBe("camera");

      // The plugin's report arrives and the PI script sets the default to it.
      el.setAttribute("default", "race-position");
      await settle();

      expect(offered(el)).toEqual(["camera", "race-position"]);
      expect(inner(el).value).toBe("race-position");
      expect(saves()).toHaveLength(0);
    });

    it("still maps an alias to its moved option rather than to the default", async () => {
      const el = await mount(makeSelect("dial.mode", "camera", DIAL_OPTIONS));

      hideMovedOptions(el, { aliases: { car: "car-number" } });
      await pushSettings({ dial: { mode: "car" } });

      expect(offered(el)).toEqual(["camera", "car-number"]);
      expect(saves()).toHaveLength(0);
    });

    it("counts a moved option that is out of the DOM as an option of the select", async () => {
      const el = await mount(makeSelect("dial.mode", "camera", DIAL_OPTIONS));

      hideMovedOptions(el);
      await pushSettings({ dial: { mode: "camera" } });

      expect(offered(el)).toEqual(["camera"]);

      // Both moved options are out; the stored one is still an option, not read as the default.
      await pushSettings({ dial: { mode: "race-position" } });

      expect(offered(el)).toEqual(["camera", "race-position"]);
      expect(saves()).toHaveLength(0);
    });
  });

  it("removes and restores an option inside an optgroup, which the component's observer does not see", async () => {
    const el = await mount(
      makeSelect(
        "mode",
        "a",
        `<option value="a">A</option>
         <optgroup label="Group"><option value="g1">G1</option><option value="m1" ${MOVED}>M1</option><option value="g2">G2</option></optgroup>`,
      ),
    );

    hideMovedOptions(el);
    await pushSettings({ mode: "a" });

    expect(offered(el)).toEqual(["a", "g1", "g2"]);

    await pushSettings({ mode: "m1" });

    expect(offered(el)).toEqual(["a", "g1", "m1", "g2"]);
    expect(saves()).toHaveLength(0);
  });

  it("removes nothing from a select with no setting, or with no settings to read", async () => {
    const unbound = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    unbound.removeAttribute("setting");
    hideMovedOptions(unbound);

    const unread = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    hideMovedOptions(unread, {}, null);
    await pushSettings({ mode: "a" });

    expect(offered(unbound)).toEqual(["a", "m1", "b", "m2"]);
    expect(offered(unread)).toEqual(["a", "m1", "b", "m2"]);
  });

  it("handles a select once, however often it is called", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    hideMovedOptions(el);
    hideMovedOptions(el);
    await pushSettings({ mode: "m1" });

    const placeholders = Array.from(el.childNodes).filter((node) => node.nodeType === Node.COMMENT_NODE);

    expect(placeholders).toHaveLength(2);
    expect(offered(el)).toEqual(["a", "m1", "b"]);
  });
});

describe("the lock while the settings are unknown", () => {
  beforeEach(async () => {
    if (!connected) await connect({});

    document.body.replaceChildren();
  });

  it("restores a select that was disabled before, not enabling it", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));

    el.setAttribute("disabled", "");
    hideMovedOptions(el);
    await pushSettings({ mode: "a" });

    expect(el.hasAttribute("disabled")).toBe(true);
    expect(offered(el)).toEqual(["a", "b"]);
  });

  it("re-enables the select and keeps every option when the first read fails", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));
    const failing = {
      useSettings: () => [() => Promise.reject(new Error("no settings")), () => undefined] as never,
    };

    hideMovedOptions(el, {}, failing);
    expect(el.hasAttribute("disabled")).toBe(true);

    await settle();

    expect(el.hasAttribute("disabled")).toBe(false);
    expect(lightValues(el)).toEqual(["a", "m1", "b", "m2"]);
  });

  it("re-enables the select after the bootstrap wait when the first read never settles, and a late read still decides", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));
    let deliver: (stored: unknown) => void = () => undefined;
    const late = {
      useSettings: () =>
        [
          () =>
            new Promise((resolve) => {
              deliver = resolve;
            }),
          () => undefined,
        ] as never,
    };

    vi.useFakeTimers();

    try {
      hideMovedOptions(el, {}, late);
      vi.advanceTimersByTime(FIRST_SETTINGS_WAIT_MS - 1);
      expect(el.hasAttribute("disabled")).toBe(true);

      vi.advanceTimersByTime(1);
      expect(el.hasAttribute("disabled")).toBe(false);
      expect(lightValues(el)).toEqual(["a", "m1", "b", "m2"]);
    } finally {
      vi.useRealTimers();
    }

    deliver("a");
    await settle();

    expect(el.hasAttribute("disabled")).toBe(false);
    expect(offered(el)).toEqual(["a", "b"]);
  });

  it("re-enables the select and logs when the first decision throws", async () => {
    const el = await mount(makeSelect("mode", "a", KEY_OPTIONS));
    const stored = { useSettings: () => [() => Promise.resolve("a"), () => undefined] as never };
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const m1 = el.querySelector<HTMLOptionElement>('option[value="m1"]');

    // Stored "a" removes the moved options; make the first removal throw.
    if (m1)
      m1.remove = () => {
        throw new Error("boom");
      };

    try {
      hideMovedOptions(el, {}, stored);
      expect(el.hasAttribute("disabled")).toBe(true);

      await settle();

      expect(el.hasAttribute("disabled")).toBe(false);
      expect(error).toHaveBeenCalledOnce();
    } finally {
      error.mockRestore();
    }
  });

  it("leaves a select with no moved option alone", async () => {
    const el = await mount(makeSelect("mode", "a", `<option value="a">A</option>`));

    hideMovedOptions(el);

    expect(el.hasAttribute("disabled")).toBe(false);
  });
});

describe("effectiveValue", () => {
  it("reads nothing stored as the default, and maps an alias", () => {
    expect(effectiveValue(undefined, "car-number")).toBe("car-number");
    expect(effectiveValue("", "car-number")).toBe("car-number");
    expect(effectiveValue(null, null)).toBeNull();
    expect(effectiveValue("camera", "car-number")).toBe("camera");
    expect(effectiveValue("old", "x", { old: "new" })).toBe("new");
    // Own keys only: a value named like an Object method is no alias.
    expect(effectiveValue("constructor", "x", {})).toBe("constructor");
  });

  it("reads a value with no option as the default, after aliases, when the options are given", () => {
    const options = new Set(["camera", "car-number"]);

    expect(effectiveValue("camera", "car-number", {}, options)).toBe("camera");
    expect(effectiveValue("future-mode", "car-number", {}, options)).toBe("car-number");
    expect(effectiveValue("future-mode", null, {}, options)).toBeNull();
    expect(effectiveValue("car", "camera", { car: "car-number" }, options)).toBe("car-number");
    // An alias whose target has no option reads as the default too.
    expect(effectiveValue("old", "camera", { old: "gone" }, options)).toBe("camera");
    expect(effectiveValue(undefined, "camera", {}, options)).toBe("camera");
  });
});

describe("installHideMovedOptions", () => {
  it("exposes the helper once", () => {
    const win: { irdHideMovedOptions?: (select: HTMLElement) => void } = {};

    installHideMovedOptions(win);

    const first = win.irdHideMovedOptions;

    installHideMovedOptions(win);

    expect(typeof first).toBe("function");
    expect(win.irdHideMovedOptions).toBe(first);
  });
});
