// @vitest-environment jsdom
import { defaultBindingStoredValue } from "@iracedeck/app-constants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AutocompleteInput } from "./autocomplete-input.js";
import "./autocomplete-input.js";
import { _simHubProbe, type KeyBindingInput } from "./key-binding-input.js";

vi.mock("./simhub-probe.js", () => ({
  probeSimHub: vi.fn(async () => ({ reachable: true, roles: ["Pit Limiter"] })),
  SETTINGS_WINDOW_FLAG: "__irdSettingsWindow",
}));

const SETTING = "blackBoxLapTiming";
const DEFAULT_F1 = defaultBindingStoredValue("F1")!;
const KEY_A = JSON.stringify({ type: "keyboard", key: "a", modifiers: [], code: "KeyA", displayKey: "a" });
/** F1 as the recorder saves it: a default carries no `displayKey`. */
const RECORDED_F1 = JSON.stringify({ type: "keyboard", key: "f1", modifiers: [], code: "F1", displayKey: "F1" });
const ROLE = JSON.stringify({ type: "simhub", role: "Pit Limiter" });

describe("ird-key-binding: Default and Clear (#967)", () => {
  let deliver: (value: string | undefined) => void;
  const save = vi.fn<(value: string) => void>();
  let field: KeyBindingInput;

  beforeEach(() => {
    save.mockReset();
    _simHubProbe.reset();

    const hook = (key: string, onValue: (value: string | undefined) => void) => {
      if (key === SETTING) deliver = onValue;

      return [async () => "", save] as const;
    };

    (window as unknown as Record<string, unknown>).SDPIComponents = { useGlobalSettings: hook, useSettings: hook };
  });

  afterEach(() => {
    document.body.replaceChildren();
    (window as unknown as Record<string, unknown>).SDPIComponents = undefined;
    _simHubProbe.reset();
  });

  function mount(defaultText: string, stored: string | undefined): void {
    document.body.replaceChildren();
    field = document.createElement("ird-key-binding") as KeyBindingInput;
    field.setAttribute("setting", SETTING);
    field.setAttribute("default", defaultText);
    field.setAttribute("global", "");
    document.body.appendChild(field);
    deliver(stored);
  }

  const buttons = () => [...field.querySelectorAll<HTMLButtonElement>(".ird-kb-button")];
  const defaultButton = () => buttons()[0];
  const clearButton = () => buttons()[1];
  const display = () => field.querySelector<HTMLInputElement>("input")!;
  const roleField = () => field.querySelector<AutocompleteInput>("ird-autocomplete")!;
  const isSimHubShown = () => roleField().style.display !== "none";
  const press = (code: string, key: string) =>
    display().dispatchEvent(new KeyboardEvent("keydown", { code, key, bubbles: true, cancelable: true }));

  function chooseMode(label: "Keyboard" | "SimHub"): void {
    const span = [...field.querySelectorAll("span")].find((el) => el.textContent === label)!;
    span.click();
  }

  function enterRole(role: string): void {
    roleField().value = role;
    roleField().dispatchEvent(new Event("change"));
  }

  describe("the cleared-marker attribute (#2279)", () => {
    const MARKER = "_marker";
    let saves: [string, unknown][];
    let deliverMarker: (value: unknown) => void;

    beforeEach(() => {
      saves = [];
      const hook = (key: string, onValue: (value: unknown) => void) => {
        if (key === SETTING) deliver = onValue;

        if (key === MARKER) deliverMarker = onValue;

        return [async () => "", (value: unknown) => saves.push([key, value])] as const;
      };
      (window as unknown as Record<string, unknown>).SDPIComponents = { useGlobalSettings: hook, useSettings: hook };

      document.body.innerHTML = `<ird-key-binding setting="${SETTING}" default="F1" cleared-marker="${MARKER}" global></ird-key-binding>`;
      field = document.body.firstElementChild as KeyBindingInput;
      deliver(KEY_A);
    });

    it("stores the marker before the empty value, and only with an empty one", () => {
      defaultButton().click();
      expect(saves).toEqual([[SETTING, DEFAULT_F1]]);

      clearButton().click();
      expect(saves.slice(1)).toEqual([
        [MARKER, "true"],
        [SETTING, ""],
      ]);
    });

    it("leaves a marker that is stored already, which holds a version", () => {
      deliverMarker("3.14.0");
      clearButton().click();

      expect(saves).toEqual([[SETTING, ""]]);
    });
  });

  describe("what is stored on mount", () => {
    it("saves the default over a binding that was never stored, once", () => {
      mount("F1", undefined);
      expect(save.mock.calls).toEqual([[DEFAULT_F1]]);

      deliver(undefined);
      expect(save.mock.calls).toEqual([[DEFAULT_F1]]);
      expect(display().value).toBe("F1");
    });

    it("leaves a cleared binding cleared, also when mounted again", () => {
      mount("F1", "");
      mount("F1", "");

      expect(save).not.toHaveBeenCalled();
      expect(display().value).toBe("Not set");
      expect(field.value).toBe("");
    });
  });

  describe("Default", () => {
    it.each([
      ["another key", KEY_A],
      ["a cleared binding", ""],
      ["a SimHub role", ROLE],
    ])("from %s saves what the field saves on first use", (_label, stored) => {
      mount("F1", stored);
      defaultButton().click();

      expect(save.mock.calls).toEqual([[DEFAULT_F1]]);
      expect(display().value).toBe("F1");
      expect(isSimHubShown()).toBe(false);
      expect(document.activeElement).toBe(display());
    });

    it("names the default it restores", () => {
      mount("Shift+V", KEY_A);

      expect(defaultButton().title).toBe("Default: Shift+V");
      expect(defaultButton().getAttribute("aria-label")).toBe("Default: Shift+V");
    });

    it("says so when there is none", () => {
      mount("", KEY_A);

      expect(defaultButton().title).toBe("No default");
    });
  });

  describe("Clear", () => {
    it("empties a key, and does not start a recording", () => {
      mount("F1", KEY_A);
      clearButton().click();

      expect(save.mock.calls).toEqual([[""]]);
      expect(display().value).toBe("Not set");
      expect(document.activeElement).toBe(display());
    });

    it("empties a role and stays on SimHub", () => {
      mount("F1", ROLE);
      clearButton().click();

      expect(save.mock.calls).toEqual([[""]]);
      expect(roleField().value).toBe("");
      expect(isSimHubShown()).toBe(true);
    });

    it("is the only × in SimHub mode", () => {
      mount("F1", ROLE);

      expect(field.querySelector<HTMLButtonElement>(".ird-ac-clear")!.hidden).toBe(true);
    });
  });

  it("compares every modifier with the default, in any order", () => {
    const stored = (...modifiers: string[]) =>
      JSON.stringify({ type: "keyboard", key: "v", modifiers, code: "KeyV", displayKey: "V" });

    mount("Ctrl+Shift+V", stored("shift", "ctrl"));
    expect(defaultButton().disabled).toBe(true);

    for (const modifiers of [["ctrl"], ["ctrl", "alt"], ["ctrl", "shift", "alt"], []]) {
      deliver(stored(...modifiers));
      expect(defaultButton().disabled).toBe(false);
    }
  });

  it.each([
    ["the default", "F1", DEFAULT_F1, false, true],
    ["another key", "F1", KEY_A, true, true],
    ["the default key recorded by hand", "F1", RECORDED_F1, false, true],
    ["a cleared binding", "F1", "", true, false],
    ["a SimHub role", "F1", ROLE, true, true],
    ["no default, never stored", "", undefined, false, false],
    ["no default, cleared", "", "", false, false],
    ["no default, a key", "", KEY_A, false, true],
    ["no default, a role", "", ROLE, false, true],
  ])("enables what would do something: %s", (_label, defaultText, stored, canDefault, canClear) => {
    mount(defaultText, stored);

    expect([!defaultButton().disabled, !clearButton().disabled]).toEqual([canDefault, canClear]);
  });

  describe("the mode dropdown", () => {
    it.each([
      ["Keyboard", KEY_A],
      ["SimHub", ROLE],
    ] as const)("does nothing for the current mode, %s", (mode, stored) => {
      mount("F1", stored);
      chooseMode(mode);

      expect(save).not.toHaveBeenCalled();
      expect(field.value).toBe(stored);
    });

    it.each([
      ["a key", KEY_A],
      ["a cleared binding", ""],
    ])("brings %s back from SimHub when no role was chosen", (_label, stored) => {
      mount("F1", stored);
      chooseMode("SimHub");
      expect(defaultButton().disabled).toBe(false);
      chooseMode("Keyboard");

      expect(save).not.toHaveBeenCalled();
      expect(field.value).toBe(stored);
    });

    it("saves nothing for a binding that was never stored and has no default", () => {
      mount("", undefined);
      chooseMode("SimHub");
      chooseMode("Keyboard");

      expect(save).not.toHaveBeenCalled();
    });

    it("restores the default once a role was saved", () => {
      mount("F1", KEY_A);
      chooseMode("SimHub");
      enterRole("Pit Limiter");
      chooseMode("Keyboard");

      expect(save.mock.calls).toEqual([[ROLE], [DEFAULT_F1]]);
      expect(display().value).toBe("F1");
    });

    it("restores the default when a saved role was deleted by typing", () => {
      mount("F1", KEY_A);
      chooseMode("SimHub");
      enterRole("P");
      enterRole("");
      chooseMode("Keyboard");

      expect(save.mock.calls.at(-1)).toEqual([DEFAULT_F1]);
      expect(display().value).toBe("F1");
    });

    it("leaves the binding cleared when the role was cleared with the button", () => {
      mount("F1", ROLE);
      clearButton().click();
      chooseMode("Keyboard");

      expect(save.mock.calls).toEqual([[""]]);
      expect(display().value).toBe("Not set");
    });

    it("does not overwrite the key when only spaces are typed as a role", () => {
      mount("F1", KEY_A);
      chooseMode("SimHub");
      enterRole(" ");
      chooseMode("Keyboard");

      expect(save).not.toHaveBeenCalled();
      expect(field.value).toBe(KEY_A);
    });

    it("can clear the key still stored behind a switch to SimHub", () => {
      mount("F1", KEY_A);
      chooseMode("SimHub");
      clearButton().click();
      expect(clearButton().disabled).toBe(true);
      chooseMode("Keyboard");

      expect(save.mock.calls).toEqual([[""]]);
      expect(display().value).toBe("Not set");
    });
  });

  describe("while a key is being recorded", () => {
    beforeEach(() => {
      mount("F1", KEY_A);
      display().click();
    });

    it("has both buttons disabled, and a click on one does nothing", () => {
      expect(buttons().map((b) => b.disabled)).toEqual([true, true]);

      for (const button of buttons()) {
        button.disabled = false;
        button.click();
      }

      expect(save).not.toHaveBeenCalled();
    });

    // A browser would otherwise end the recording on mousedown and enable the button before mouseup.
    it("keeps recording when the mouse is pressed on a button", () => {
      expect(buttons().map((b) => b.style.pointerEvents)).toEqual(["none", "none"]);

      const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
      buttons()[0].parentElement!.dispatchEvent(mousedown);

      expect(mousedown.defaultPrevented).toBe(true);
    });

    it.each([
      ["Delete", "delete"],
      ["Backspace", "backspace"],
    ])("records %s like any key", (code, key) => {
      press(code, code);

      expect(save).toHaveBeenCalledTimes(1);
      expect(JSON.parse(save.mock.calls[0][0])).toMatchObject({ key, code });
      expect(buttons().map((b) => b.disabled)).toEqual([false, false]);
    });

    it("records Print Screen from its release, the only event Windows gives for it (#2279)", () => {
      const release = (code: string) =>
        display().dispatchEvent(new KeyboardEvent("keyup", { code, key: code, ctrlKey: true, shiftKey: true }));

      release("KeyV");
      expect(save).not.toHaveBeenCalled();

      release("PrintScreen");
      release("PrintScreen");

      expect(save).toHaveBeenCalledTimes(1);
      expect(JSON.parse(save.mock.calls[0][0])).toMatchObject({ code: "PrintScreen", modifiers: ["ctrl", "shift"] });
    });

    /** A key's release at a given time, with the modifiers still held then. */
    const releaseAt = (ms: number, init: KeyboardEventInit): void => {
      const event = new KeyboardEvent("keyup", init);
      Object.defineProperty(event, "timeStamp", { value: ms });
      display().dispatchEvent(event);
    };

    it.each([
      ["just before Print Screen", 1080, ["ctrl", "shift"]],
      ["long before it, so the two are not one chord", 1900, []],
    ])("with modifiers let go %s", (_name, at, modifiers) => {
      releaseAt(1000, { code: "ControlLeft", key: "Control", shiftKey: true });
      releaseAt(1040, { code: "ShiftRight", key: "Shift" });
      releaseAt(at, { code: "PrintScreen", key: "PrintScreen" });

      expect(JSON.parse(save.mock.calls[0][0])).toMatchObject({ code: "PrintScreen", modifiers });
    });

    it("records Alt+Print Screen, whose code a browser may leave empty", () => {
      releaseAt(1000, { code: "", key: "PrintScreen", altKey: true });

      expect(JSON.parse(save.mock.calls[0][0])).toMatchObject({
        key: "printscreen",
        code: "PrintScreen",
        modifiers: ["alt"],
      });
    });

    it("has them back after Escape", () => {
      press("Escape", "Escape");

      expect(buttons().map((b) => b.disabled)).toEqual([false, false]);
      expect(buttons().map((b) => b.style.pointerEvents)).toEqual(["", ""]);
      expect(field.value).toBe(KEY_A);
    });
  });

  describe("a value that arrives from elsewhere", () => {
    it.each(["F1", ""])("empties an open field, with default %j", (defaultText) => {
      mount(defaultText, KEY_A);
      deliver("");

      expect(display().value).toBe("Not set");
      expect(save).not.toHaveBeenCalled();
    });

    it("keeps the mode when a role is cleared", () => {
      mount("F1", ROLE);
      deliver("");

      expect(isSimHubShown()).toBe(true);
      expect(roleField().value).toBe("");
    });

    // The writer of a save gets no echo of it, so the last value it was HANDED is still the old one.
    // The page cannot tell that from a push that crossed the save, so it reads again and is handed it twice.
    it("shows a key restored elsewhere after Clear was pressed here", () => {
      mount("F1", DEFAULT_F1);
      clearButton().click();
      deliver(DEFAULT_F1);
      deliver(DEFAULT_F1);

      expect(display().value).toBe("F1");
    });

    it("shows it at once when another push came in between", () => {
      mount("F1", DEFAULT_F1);
      clearButton().click();
      deliver("");
      deliver(DEFAULT_F1);

      expect(display().value).toBe("F1");
    });

    it("keeps the role field open when a push from before the typed role arrives", () => {
      mount("F1", KEY_A);
      chooseMode("SimHub");
      enterRole("P");
      enterRole("Pi");
      deliver(KEY_A);

      expect(isSimHubShown()).toBe(true);
      expect(roleField().value).toBe("Pi");
    });

    it("leaves a switch to SimHub alone when an unrelated setting is pushed", () => {
      mount("F1", KEY_A);
      chooseMode("SimHub");
      deliver(KEY_A);

      expect(isSimHubShown()).toBe(true);
    });
  });
});
