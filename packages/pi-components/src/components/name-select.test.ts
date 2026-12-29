// @vitest-environment jsdom
import { stripTakeSuffix, TAKE_SUFFIX } from "@iracedeck/callout-script";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AutocompleteInput } from "./autocomplete-input.js";
// Import the module to trigger custom element registration
import { NAME_TAKE_SUFFIX } from "./name-select.js";

type SettingsCallback = (value: string) => void;

interface MockSDPIState {
  callbacks: Map<string, SettingsCallback>;
  saves: Map<string, ReturnType<typeof vi.fn>>;
}

function installMockSDPI(): MockSDPIState {
  const state: MockSDPIState = { callbacks: new Map(), saves: new Map() };

  const useGlobalSettings = (key: string, callback: SettingsCallback): [() => Promise<string>, unknown] => {
    state.callbacks.set(key, callback);

    const save = vi.fn();
    state.saves.set(key, save);

    return [async () => "", save];
  };

  (window as unknown as Record<string, unknown>).SDPIComponents = { useGlobalSettings };

  return state;
}

describe("ird-name-select", () => {
  let el: HTMLElement;
  let mock: MockSDPIState;

  beforeEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);

    mock = installMockSDPI();
    el = document.createElement("ird-name-select");
    // What the settings window's Race Engineer card sets (`race-engineer-settings.ejs`).
    el.setAttribute("default", "driver");
    document.body.appendChild(el);
  });

  const publishNames = (names: string[]): void => void mock.callbacks.get("_driverNames")?.(JSON.stringify(names));
  const publishChoice = (value: string): void => void mock.callbacks.get("driverName")?.(value);
  const save = (): ReturnType<typeof vi.fn> => mock.saves.get("driverName")!;
  const field = (): AutocompleteInput => el.querySelector("ird-autocomplete") as AutocompleteInput;
  const input = (): HTMLInputElement => el.querySelector("input") as HTMLInputElement;
  const selected = (): string => field().value;
  const type = (text: string): void => {
    input().focus();
    input().value = text;
    input().dispatchEvent(new Event("input", { bubbles: true }));
  };
  const press = (key: string): void => void input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  /** The open list, heading to rows. */
  const listed = (): Record<string, string[]> =>
    Object.fromEntries(
      Array.from(el.querySelectorAll('[role="group"]')).map((group) => [
        group.querySelector(".ird-ac-heading")!.textContent,
        Array.from(group.querySelectorAll('[role="option"]')).map((row) => row.textContent ?? ""),
      ]),
    );

  it("lists the generic names first, then the others, each capitalised", () => {
    publishNames(["adam", "boss", "driver", "niklas"]);
    input().focus();

    expect(Object.keys(listed())).toEqual(["Generic callouts", "Names"]);
    expect(listed()).toEqual({ "Generic callouts": ["Boss", "Driver"], Names: ["Adam", "Niklas"] });
  });

  it("leaves out the heading of a group with no names", () => {
    publishNames(["adam", "niklas"]);
    input().focus();

    expect(listed()).toEqual({ Names: ["Adam", "Niklas"] });
  });

  it("shows the current name, and saves the key of a name picked by keyboard", () => {
    publishChoice("driver");
    publishNames(["driver", "marcus", "niklas"]);
    expect(input().value).toBe("Driver");

    const changed = vi.fn();
    el.addEventListener("change", changed);
    type("nik");
    expect(save()).not.toHaveBeenCalled();
    press("Enter");

    expect(input().value).toBe("Niklas");
    expect(save()).toHaveBeenCalledExactlyOnceWith("niklas");
    expect(changed).toHaveBeenCalledOnce();
  });

  it("says so when no name matches, and saves nothing on Enter or on leaving", () => {
    publishChoice("niklas");
    publishNames(["driver", "niklas"]);
    type("xyz");

    expect(el.querySelector(".ird-ac-message")!.textContent).toBe('No name matches "xyz"');

    press("Enter");
    // Leaving an edited field fires its own change event, which must not read as a pick.
    input().dispatchEvent(new Event("change", { bubbles: true }));
    input().blur();

    expect(input().value).toBe("Niklas");
    expect(save()).not.toHaveBeenCalled();
  });

  it("does not overwrite a choice that left the list when the field is only opened and closed", () => {
    publishChoice("oivindl");
    publishNames(["driver", "niklas"]);
    input().focus();
    press("Enter");
    input().blur();

    expect(save()).not.toHaveBeenCalled();
  });

  it("selects the saved name when it is in the list", () => {
    publishChoice("niklas");
    publishNames(["driver", "niklas"]);

    expect(selected()).toBe("niklas");
    expect(save()).not.toHaveBeenCalled();
  });

  it("seeds the default on a fresh install, where there is no choice to lose", () => {
    publishChoice("");
    publishNames(["adam", "driver", "niklas"]);

    expect(selected()).toBe("driver");
    expect(save()).toHaveBeenCalledWith("driver");
  });

  it("shows the default for a name that left the list, but does NOT overwrite it (#1034)", () => {
    publishChoice("oivindl");
    publishNames(["driver", "niklas"]);

    expect(selected()).toBe("driver");
    expect(save()).not.toHaveBeenCalled();
  });

  describe("a stored name take (#1173)", () => {
    // Before #1173 the list carried a voice pack's name takes (`adam-01`) as
    // names of their own, so a user may have picked one. The list now offers
    // only bases, and the plugin plays such a choice under its base — so the
    // dropdown shows the base, and writes nothing.

    it("shows the base for a take-suffixed stored value, and persists nothing", () => {
      publishChoice("adam-01");
      publishNames(["adam", "driver", "niklas"]);

      expect(selected()).toBe("adam");
      expect(save()).not.toHaveBeenCalled();
    });

    it("keeps showing the base when the list is republished", () => {
      // Every scan (a Rescan press, a pack install) publishes the list again.
      publishChoice("adam-01");
      publishNames(["adam", "driver", "niklas"]);
      publishNames(["adam", "driver", "niklas", "zoe"]);

      expect(selected()).toBe("adam");
      expect(save()).not.toHaveBeenCalled();
    });

    it("still saves a different name the user then picks", () => {
      publishChoice("adam-01");
      publishNames(["adam", "driver", "niklas"]);

      type("niklas");
      press("Enter");

      expect(save()).toHaveBeenCalledExactlyOnceWith("niklas");
    });

    it("prefers an exact match over the base", () => {
      publishChoice("adam-01");
      publishNames(["adam", "adam-01", "driver"]);

      expect(selected()).toBe("adam-01");
      expect(save()).not.toHaveBeenCalled();
    });

    it("falls back without persisting when neither the take nor its base is listed", () => {
      publishChoice("adam-01");
      publishNames(["driver", "niklas"]);

      expect(selected()).toBe("driver");
      expect(save()).not.toHaveBeenCalled();
    });

    it.each([
      ["r2d2", ["driver", "r2d"]],
      ["abc-1", ["abc", "driver"]],
      ["abc-123", ["abc", "abc-1", "driver"]],
    ])("does not read %s as a take", (name, names) => {
      // Only the engine's two-digit take shape folds; a listed prefix of any
      // other name is a different name.
      publishChoice(name);
      publishNames(names);

      expect(selected()).toBe("driver");
      expect(save()).not.toHaveBeenCalled();
    });
  });
});

describe("NAME_TAKE_SUFFIX — the browser copy of the shared take rule (#1173)", () => {
  // The component cannot import `@iracedeck/callout-script` (see the constant's
  // comment), so it keeps a copy. A copy that drifted would show a stored
  // name under a different base from the one the plugin plays.

  it("is the same pattern as callout-script's TAKE_SUFFIX", () => {
    expect(NAME_TAKE_SUFFIX.source).toBe(TAKE_SUFFIX.source);
    expect(NAME_TAKE_SUFFIX.flags).toBe(TAKE_SUFFIX.flags);
  });

  it.each(["adam-01", "adam-99", "adam", "r2d2", "abc-1", "abc-123", "a-01-02", "-01"])(
    "folds %s exactly as stripTakeSuffix does",
    (name) => {
      expect(name.replace(NAME_TAKE_SUFFIX, "")).toBe(stripTakeSuffix(name));
    },
  );
});
