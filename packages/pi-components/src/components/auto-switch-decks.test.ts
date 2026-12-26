// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { autoSwitchDeckRows } from "./auto-switch-decks.js";

const XL = { id: "xl", name: "Rig XL", type: 2 };
const PLUS = { id: "plus", name: "Streaming +", type: 7 };
const MINI = { id: "mini", name: "Mini", type: 1 };
const KEY = "profileAutoSwitchExcludedDecks";

const out = ({ id, name }: { id: string; name: string }) => ({ id, name });

describe("autoSwitchDeckRows", () => {
  it("lists connected decks a bundled profile exists for, on unless left out, then the unplugged left-out ones", () => {
    expect(autoSwitchDeckRows([XL, MINI, PLUS], [out(PLUS), { id: "old", name: "Old deck" }], [0, 2, 7])).toEqual([
      { id: "xl", name: "Rig XL", connected: true, on: true },
      { id: "plus", name: "Streaming +", connected: true, on: false },
      { id: "old", name: "Old deck", connected: false, on: false },
    ]);
  });

  it("lists a connected deck once, under the name it has now", () => {
    expect(autoSwitchDeckRows([XL], [{ id: "xl", name: "Former name" }], [2])).toEqual([
      { id: "xl", name: "Rig XL", connected: true, on: false },
    ]);
  });
});

describe("ird-auto-switch-decks", () => {
  type Box = HTMLElement & { value?: unknown };

  const save = vi.fn();
  let callbacks: Record<string, (value: unknown) => void> = {};

  beforeEach(() => {
    document.body.replaceChildren();
    save.mockClear();
    callbacks = {};
    (window as unknown as Record<string, unknown>).SDPIComponents = {
      useGlobalSettings: (key: string, callback: (value: unknown) => void) => {
        callbacks[key] = callback;

        return [async () => undefined, key === KEY ? save : vi.fn()];
      },
    };
  });

  afterEach(() => {
    vi.useRealTimers();
    (window as unknown as Record<string, unknown>).SDPIComponents = undefined;
  });

  function mount(): HTMLElement {
    const el = document.createElement("ird-auto-switch-decks");

    el.setAttribute("device-types", "0,2,7,13");
    document.body.appendChild(el);

    return el;
  }

  /** One settings push, delivered to every subscription as sdpi does. */
  function push(devices: unknown[], excluded: unknown): void {
    callbacks[KEY]!(excluded);
    callbacks._deckDevices!(JSON.stringify(devices));
  }

  const boxes = (el: HTMLElement): Box[] => Array.from(el.querySelectorAll<Box>("sdpi-checkbox"));
  const shown = (el: HTMLElement) => boxes(el).map((box) => [box.getAttribute("label"), box.value]);

  /** What sdpi's checkbox does on a click: set the value, then dispatch `valuechange`. */
  function press(box: Box, value: boolean): void {
    box.value = value;
    box.dispatchEvent(new Event("valuechange"));
  }

  it("shows every deck on by default and writes nothing on its own", () => {
    const el = mount();

    push([XL, PLUS], []);

    expect(shown(el)).toEqual([
      ["Rig XL", true],
      ["Streaming +", true],
    ]);

    for (const box of boxes(el)) box.dispatchEvent(new Event("valuechange"));

    expect(save).not.toHaveBeenCalled();
  });

  it("saves a deck turned off with its id and name, and removes it when turned on", () => {
    const el = mount();

    push([XL, PLUS], []);
    press(boxes(el)[1]!, false);
    expect(save).toHaveBeenLastCalledWith([out(PLUS)]);

    press(boxes(el)[0]!, false);
    expect(save).toHaveBeenLastCalledWith([out(PLUS), out(XL)]);

    press(boxes(el)[1]!, true);
    expect(save).toHaveBeenLastCalledWith([out(XL)]);
  });

  it("keeps the entry of an unplugged left-out deck, shows it as such, and lets it be turned on and off again", () => {
    const el = mount();

    push([XL], [out(PLUS)]);
    expect(shown(el)).toEqual([
      ["Rig XL", true],
      ["Streaming + (not connected)", false],
    ]);

    press(boxes(el)[0]!, false);
    expect(save).toHaveBeenLastCalledWith([out(PLUS), out(XL)]);

    press(boxes(el)[1]!, true);
    push([XL], [out(XL)]);
    expect(shown(el)).toEqual([
      ["Rig XL", false],
      ["Streaming + (not connected)", true],
    ]);

    press(boxes(el)[1]!, false);
    expect(save).toHaveBeenLastCalledWith([out(XL), out(PLUS)]);
  });

  it("follows a change made elsewhere without rebuilding the rows or saving", () => {
    const el = mount();

    push([XL, PLUS], []);
    const before = boxes(el);

    push([XL, PLUS], [out(XL)]);

    expect(boxes(el)).toEqual(before);
    expect(before[0]!.value).toBe(false);
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps a change that pushes of the old list crossed, also in the next save", () => {
    const el = mount();

    push([XL, PLUS], []);
    press(boxes(el)[0]!, false);
    push([XL, PLUS], []);
    push([XL, PLUS], []);
    expect(boxes(el)[0]!.value).toBe(false);

    press(boxes(el)[1]!, false);
    expect(save).toHaveBeenLastCalledWith([out(XL), out(PLUS)]);
  });

  it("follows a push that lacks a change made here a while ago", () => {
    vi.useFakeTimers();

    const el = mount();

    push([XL], []);
    press(boxes(el)[0]!, false);
    vi.advanceTimersByTime(2000);
    push([XL], []);

    expect(boxes(el)[0]!.value).toBe(true);
    expect(save).toHaveBeenCalledOnce();
  });

  it("follows a later change made elsewhere once its own change has been shown", () => {
    const el = mount();

    push([XL], []);
    press(boxes(el)[0]!, false);
    push([XL], [out(XL)]);
    push([XL], []);

    expect(boxes(el)[0]!.value).toBe(true);
  });

  it("shows no deck until the stored list has arrived, so a press cannot drop it", () => {
    const el = mount();

    callbacks._deckDevices!(JSON.stringify([XL]));

    expect(el.children).toHaveLength(0);
  });

  it("says so when no connected deck can switch, and survives damaged lists", () => {
    const el = mount();

    push([MINI], undefined);
    expect(el.textContent).toBe("No connected Stream Deck has a ready-made iRaceDeck profile.");

    callbacks._deckDevices!("{");
    callbacks[KEY]!([null, { id: 1 }]);
    expect(boxes(el)).toHaveLength(0);
  });
});
