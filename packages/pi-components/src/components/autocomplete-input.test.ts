// @vitest-environment jsdom
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import type { AutocompleteInput } from "./autocomplete-input.js";
// Registers the element; the type import alone is erased.
import "./autocomplete-input.js";

const GROUPS = [
  { label: "Generic", items: [{ value: "driver", label: "Driver" }] },
  {
    label: "Names",
    items: ["Adam", "Marcus", "Mark", "Rich", "Rickybobby"].map((label) => ({ value: label.toLowerCase(), label })),
  },
];

let field: AutocompleteInput;
let changed: Mock<() => void>;

function mount(options: { pickOnly: boolean }): void {
  document.body.replaceChildren();
  field = document.createElement("ird-autocomplete") as AutocompleteInput;
  field.pickOnly = options.pickOnly;
  document.body.appendChild(field);
  changed = vi.fn<() => void>();
  field.addEventListener("change", changed);
}

const input = (): HTMLInputElement => field.querySelector("input")!;
const panel = (): HTMLElement => field.querySelector(".ird-ac-panel")!;
const isOpen = (): boolean => !panel().hidden;
const rows = (): HTMLElement[] => Array.from(field.querySelectorAll<HTMLElement>('[role="option"]'));
const texts = (): string[] => rows().map((row) => row.textContent!);
const highlighted = (): string | undefined =>
  rows().find((row) => row.getAttribute("aria-selected") === "true")?.textContent ?? undefined;
const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  input().dispatchEvent(event);

  return event;
};
const type = (text: string): void => {
  input().focus();
  input().value = text;
  input().dispatchEvent(new Event("input", { bubbles: true }));
};
const row = (text: string): HTMLElement => rows().find((el) => el.textContent === text)!;
const movePointer = (el: HTMLElement, x: number, y: number): void =>
  void el.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: x, clientY: y }));

describe("ird-autocomplete, pick only", () => {
  beforeEach(() => {
    mount({ pickOnly: true });
    field.setGroups(GROUPS);
    field.value = "marcus";
  });

  it("shows the current row's text while closed", () => {
    expect(input().value).toBe("Marcus");
    expect(isOpen()).toBe(false);
  });

  it("opens the whole list at the current row, its text selected", () => {
    input().focus();

    expect(texts()).toEqual(["Driver", "Adam", "Marcus", "Mark", "Rich", "Rickybobby"]);
    expect(highlighted()).toBe("Marcus");
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 6]);
  });

  it("narrows to the rows containing the text and highlights the first that starts with it", () => {
    type("ri");

    expect(texts()).toEqual(["Driver", "Rich", "Rickybobby"]);
    expect(highlighted()).toBe("Rich");
    expect(changed).not.toHaveBeenCalled();
  });

  it("highlights the first match when none starts with the text", () => {
    type("bobby");
    expect(highlighted()).toBe("Rickybobby");
  });

  it("moves over the headings with the arrows and stops at the ends", () => {
    input().focus();
    press("ArrowUp");
    press("ArrowUp");
    expect(highlighted()).toBe("Driver");
    press("ArrowUp");
    expect(highlighted()).toBe("Driver");
    expect(press("ArrowDown").defaultPrevented).toBe(true);
    expect(highlighted()).toBe("Adam");
    press("PageDown");
    expect(highlighted()).toBe("Rickybobby");
    press("ArrowDown");
    expect(highlighted()).toBe("Rickybobby");
    press("PageUp");
    expect(highlighted()).toBe("Driver");
  });

  it("moves ten rows a page", () => {
    field.setSuggestions(Array.from({ length: 30 }, (_, i) => `Row ${i}`));
    field.value = "Row 3";
    input().focus();
    press("PageDown");

    expect(highlighted()).toBe("Row 13");
  });

  it("picks the highlighted row on Enter, once", () => {
    type("ri");
    press("ArrowDown");
    expect(press("Enter").defaultPrevented).toBe(true);
    press("Enter", { repeat: true });

    expect(field.value).toBe("rickybobby");
    expect(input().value).toBe("Rickybobby");
    expect(isOpen()).toBe(false);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("opens again on an arrow key after a pick, at the picked row", () => {
    type("rich");
    press("Enter");
    press("ArrowDown");

    expect(isOpen()).toBe(true);
    expect(highlighted()).toBe("Rich");
  });

  it.each([
    ["a pick", "Enter", "Rich"],
    ["Escape", "Escape", "Marcus"],
  ])("leaves the text selected after %s, so typing starts a new search", (_name, key, text) => {
    type("rich");
    input().setSelectionRange(4, 4);
    press(key);

    expect(input().value).toBe(text);
    expect([input().selectionStart, input().selectionEnd]).toEqual([0, text.length]);
  });

  it("selects the text of a name whose list arrives while the field waits for it", () => {
    mount({ pickOnly: true });
    field.value = "marcus";
    input().focus();
    field.setGroups(GROUPS);

    expect([input().selectionStart, input().selectionEnd]).toEqual([0, 6]);
    expect(highlighted()).toBe("Marcus");
  });

  it("opens and closes from the arrow, whether or not the field has the focus", () => {
    const arrow = field.querySelector<HTMLElement>(".ird-ac-arrow")!;
    arrow.click();
    expect(isOpen()).toBe(true);
    expect(document.activeElement).toBe(input());
    arrow.click();
    expect(isOpen()).toBe(false);
    arrow.click();
    expect(isOpen()).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });

  it("picks a clicked row", () => {
    input().focus();
    row("Adam").click();

    expect(field.value).toBe("adam");
    expect(isOpen()).toBe(false);
    expect(changed).toHaveBeenCalledOnce();
  });

  it("does not pick when it is only opened and Enter pressed", () => {
    input().focus();
    press("Enter");

    expect(isOpen()).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });

  it.each([
    ["Escape", () => void press("Escape")],
    ["leaving the field", () => input().blur()],
  ])("drops the search on %s", (_name, leave) => {
    type("rich");
    leave();

    expect(isOpen()).toBe(false);
    expect(input().value).toBe("Marcus");
    expect(field.value).toBe("marcus");
    expect(changed).not.toHaveBeenCalled();
  });

  it("keeps the keys of an input method", () => {
    type("ri");
    press("Enter", { isComposing: true });

    expect(isOpen()).toBe(true);
    expect(changed).not.toHaveBeenCalled();
  });

  it("shows the no-match line, and Enter keeps the search", () => {
    field.noMatchText = (query) => `Nothing for ${query}`;
    type("xyz ");
    press("Enter");

    expect(panel().textContent).toBe("Nothing for xyz");
    expect(input().value).toBe("xyz ");
    expect(changed).not.toHaveBeenCalled();
  });

  it("lets no event of the search out", () => {
    const seen = vi.fn();
    document.body.addEventListener("input", seen);
    document.body.addEventListener("change", seen);
    type("ri");
    input().dispatchEvent(new Event("change", { bubbles: true }));
    document.body.removeEventListener("input", seen);
    document.body.removeEventListener("change", seen);

    expect(seen).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it("clears the search and not the value", () => {
    type("ri");
    const clear = field.querySelector<HTMLButtonElement>(".ird-ac-clear")!;
    expect(clear.hidden).toBe(false);
    clear.click();

    expect(texts()).toHaveLength(6);
    expect(field.value).toBe("marcus");
    expect(changed).not.toHaveBeenCalled();
  });

  it("does not open because the window got its focus back", () => {
    input().focus();
    // The window loses focus: the field is blurred and stays the active element.
    input().dispatchEvent(new FocusEvent("blur"));
    expect(isOpen()).toBe(false);
    input().dispatchEvent(new FocusEvent("focus"));
    expect(isOpen()).toBe(false);
    input().click();
    expect(isOpen()).toBe(true);
  });

  describe("the pointer", () => {
    beforeEach(() => input().focus());

    it("moves the highlight when it moves", () => {
      movePointer(row("Adam"), 5, 5);
      movePointer(row("Rich"), 5, 60);
      expect(highlighted()).toBe("Rich");
    });

    it("does not when the list scrolls under it", () => {
      movePointer(row("Adam"), 5, 5);
      press("ArrowDown");
      movePointer(row("Rich"), 5, 5);
      expect(highlighted()).toBe("Mark");
    });
  });

  describe("a list published again", () => {
    const more = [...GROUPS, { label: "More", items: [{ value: "ricardo", label: "Ricardo" }] }];

    it("keeps the search and its highlight", () => {
      type("ri");
      press("ArrowDown");
      field.setGroups(more);

      expect(input().value).toBe("ri");
      expect(texts()).toEqual(["Driver", "Rich", "Rickybobby", "Ricardo"]);
      expect(highlighted()).toBe("Rickybobby");
    });

    it("highlights the best match when the highlighted row is gone", () => {
      type("ri");
      field.setGroups([{ items: [{ value: "ricardo", label: "Ricardo" }] }]);
      expect(highlighted()).toBe("Ricardo");
    });

    it("does not open a closed list, nor take the text of a search when the value is set", () => {
      type("rich");
      field.value = "adam";
      expect(input().value).toBe("rich");
      press("Escape");
      expect(input().value).toBe("Adam");
      field.setGroups(more);
      expect(isOpen()).toBe(false);
    });
  });

  it("names its parts for a screen reader", () => {
    field.label = "Your Name";
    input().focus();
    const active = document.getElementById(input().getAttribute("aria-activedescendant")!);
    const group = active!.closest('[role="group"]')!;

    expect(input().getAttribute("role")).toBe("combobox");
    expect(input().getAttribute("aria-label")).toBe("Your Name");
    expect(input().getAttribute("aria-expanded")).toBe("true");
    expect(input().getAttribute("aria-controls")).toBe(panel().id);
    expect(active!.textContent).toBe("Marcus");
    expect(document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent).toBe("Names");

    press("Escape");
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });
});

describe("ird-autocomplete, free text", () => {
  beforeEach(() => {
    mount({ pickOnly: false });
    field.setSuggestions(["Pit Limiter", "Pit Request", "Wipers"]);
  });

  it("reports every edit as the value", () => {
    type("Pi");
    expect(field.value).toBe("Pi");
    expect(changed).toHaveBeenCalledOnce();
    expect(texts()).toEqual(["Pit Limiter", "Pit Request"]);
  });

  it("keeps the typed text on Enter, highlighting nothing", () => {
    type("Pit");
    expect(highlighted()).toBeUndefined();
    press("Enter");

    expect(field.value).toBe("Pit");
    expect(isOpen()).toBe(false);
  });

  it("keeps the typed text on Enter with the pointer resting on a row", () => {
    type("Pit");
    movePointer(row("Pit Limiter"), 5, 5);
    movePointer(row("Pit Request"), 5, 30);
    press("Enter");

    expect(field.value).toBe("Pit");
  });

  it("picks with the arrows and Enter", () => {
    type("Pit");
    press("ArrowDown");
    press("ArrowDown");
    press("Enter");

    expect(field.value).toBe("Pit Request");
    expect(isOpen()).toBe(false);
  });

  it("forgets the arrows once the user types on", () => {
    type("Pi");
    press("ArrowDown");
    type("Pit");
    press("Enter");

    expect(field.value).toBe("Pit");
  });

  it("starts from the last row on Up", () => {
    input().focus();
    press("ArrowUp");
    expect(highlighted()).toBe("Wipers");
  });

  it.each([
    ["Escape", () => void press("Escape")],
    ["leaving the field", () => input().blur()],
  ])("keeps the typed text on %s", (_name, leave) => {
    type("My Role");
    leave();
    expect(field.value).toBe("My Role");
    expect(isOpen()).toBe(false);
  });

  it("closes the list when nothing matches, and says nothing", () => {
    type("xyz");
    expect(isOpen()).toBe(false);
    type("Wip");
    expect(isOpen()).toBe(true);
  });

  it.each([
    ["Down", () => void press("ArrowDown")],
    ["a click", () => input().click()],
  ])("shows the whole list on %s after text that matched nothing", (_name, open) => {
    type("xyz");
    open();
    expect(texts()).toHaveLength(3);
    expect(field.value).toBe("xyz");
  });

  it("shows the whole list on focus whatever the field holds", () => {
    field.value = "Wipers";
    input().focus();
    expect(texts()).toHaveLength(3);
  });

  it("shows suggestions or a status that arrive while the field waits for them", () => {
    mount({ pickOnly: false });
    input().focus();
    expect(isOpen()).toBe(false);
    field.setStatus("SimHub not reachable");
    expect(panel().textContent).toBe("SimHub not reachable");
    field.setSuggestions(["Wipers"]);
    expect(texts()).toEqual(["Wipers"]);
  });

  it("leaves its own × out when told to", () => {
    field.value = "Pit Limiter";
    expect(field.querySelector<HTMLButtonElement>(".ird-ac-clear")!.hidden).toBe(false);

    field.ownClearButton = false;
    field.value = "Wipers";

    expect(field.querySelector<HTMLButtonElement>(".ird-ac-clear")!.hidden).toBe(true);
  });

  it("clears the value", () => {
    field.value = "Wipers";
    field.querySelector<HTMLButtonElement>(".ird-ac-clear")!.click();
    expect(field.value).toBe("");
    expect(changed).toHaveBeenCalledOnce();
  });

  it("stops following the window once it is closed", () => {
    const removed = vi.spyOn(window, "removeEventListener");
    input().focus();
    field.remove();
    expect(removed.mock.calls.map(([name]) => name)).toEqual(expect.arrayContaining(["scroll", "resize"]));
    removed.mockRestore();
  });
});
