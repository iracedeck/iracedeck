// @vitest-environment jsdom
import { normalizeCameraGroupName } from "@iracedeck/app-constants";
import { CAMERA_CATALOG_KEY, type CameraCatalogView, STANDARD_CAMERA_GROUP_OPTIONS } from "@iracedeck/app-constants";
import { CAMERA_GROUP_NAME_MAX_LENGTH as RECORDED_NAME_MAX_LENGTH } from "@iracedeck/deck-iracing";
import { MAX_SWITCH_POSITION } from "@iracedeck/deck-iracing/car-picks";
import { partialsDir, piTemplatePlugin } from "@iracedeck/pi-components/build";
import {
  CAMERA_GROUP_HELPERS,
  CAMERA_GROUP_NAME_MAX_LENGTH,
  LEGACY_CAMERA_GROUP_NAMES,
} from "@iracedeck/pi-components/testing";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AUTO_GROUP_DEFAULT_GROUPS } from "../camera-controls/auto-group-pick.js";
import { CAMERA_DIAL_DEFAULT_SINCE, defaultDialMode, storedDialMode } from "../camera-controls/camera-dial-default.js";
import { DIAL_MODES } from "../camera-controls/camera-dial-settings.js";
import {
  CHANGE_CAMERA_GROUPS,
  DEFAULT_CAMERA_GROUPS,
  DEFAULT_ENABLED_GROUPS,
} from "../camera-controls/camera-groups.js";

/**
 * The PI runs in a browser context and cannot import action code, so it keeps
 * hand copies of the camera-group lists (#958). A stale copy fails as a missing
 * checkbox or a dead dropdown entry rather than as a red test — these hold it.
 *
 * Since #1653 the Change Camera picker is `ird-camera-group-select`, which takes
 * its standard groups from `STANDARD_CAMERA_GROUP_OPTIONS` in app-constants —
 * the copy held here to `CHANGE_CAMERA_GROUPS` — and the Cycle Camera grids
 * gain a Remembered groups section drawn from `window.irdCameraGroups`.
 */
// Read by path: under jsdom the global URL is the DOM's, which node:fs does not take.
const template = readFileSync(join(import.meta.dirname, "camera-focus.ejs"), "utf-8");

/** The quoted strings of a `var NAME = [ … ];` array literal, comments stripped. */
function readStringArray(name: string): string[] {
  const match = template.match(new RegExp(`var ${name} = \\[([\\s\\S]*?)\\];`));

  if (!match) throw new Error(`var ${name} not found in camera-focus.ejs`);

  const body = match[1].replace(/\/\/[^\n]*/g, "");

  return [...body.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
}

function readGroupSections(): { heading: string; start: number; end: number }[] {
  const match = template.match(/var GROUP_SECTIONS = \[([\s\S]*?)\];/);

  if (!match) throw new Error("var GROUP_SECTIONS not found in camera-focus.ejs");

  return [...match[1].matchAll(/heading: "([^"]+)", start: (\d+), end: (\d+)/g)].map((m) => ({
    heading: m[1],
    start: Number(m[2]),
    end: Number(m[3]),
  }));
}

describe("camera-focus PI camera-group lists", () => {
  const allGroups = readStringArray("ALL_GROUPS");

  it("lists exactly the action's camera groups, each once", () => {
    expect(allGroups).toHaveLength(DEFAULT_CAMERA_GROUPS.length);
    expect(new Set(allGroups)).toEqual(new Set(DEFAULT_CAMERA_GROUPS));
  });

  it("enables the same groups by default as the action", () => {
    expect(readStringArray("DEFAULT_ENABLED")).toEqual(DEFAULT_ENABLED_GROUPS);
  });

  it("ticks the same groups on a fresh Auto Group list as the action (#1656)", () => {
    expect(readStringArray("AUTO_GROUP_DEFAULT_ENABLED")).toEqual(AUTO_GROUP_DEFAULT_GROUPS);
  });

  it("covers every listed group with exactly one contiguous section", () => {
    const sections = readGroupSections();

    expect(sections.map((s) => s.heading)).toEqual(["Car", "Chase", "Track", "Aerial"]);
    expect(sections[0].start).toBe(0);

    for (let i = 1; i < sections.length; i++) {
      expect(sections[i].start).toBe(sections[i - 1].end);
    }

    expect(sections[sections.length - 1].end).toBe(allGroups.length);
  });

  it("puts the five groups added in #958 in the Track section", () => {
    const track = readGroupSections().find((s) => s.heading === "Track");
    const trackGroups = allGroups.slice(track?.start, track?.end);

    for (const name of ["TV Static", "TV Mixed", "TV4", "Spotter", "Spectator"]) {
      expect(trackGroups).toContain(name);
    }
  });

  it("folds the same legacy group spellings as the action", () => {
    const match = template.match(/var LEGACY_NAMES = (\{[^}]*\});/);

    expect(match).not.toBeNull();

    const legacy = JSON.parse(match?.[1] ?? "{}") as Record<string, string>;

    expect(Object.keys(legacy).length).toBeGreaterThan(0);

    for (const [variant, canonical] of Object.entries(legacy)) {
      expect(normalizeCameraGroupName(variant)).toBe(canonical);
    }
  });

  it("offers Icon Shows for Cycle Camera keys, defaulting to the next camera", () => {
    const section = template.match(/<div id="camera-groups-section"[\s\S]*?<\/div>/);

    expect(section?.[0]).toContain('<sdpi-select setting="cycleIconMode" default="next">');
    expect(section?.[0]).toContain('<option value="current">');
  });
});

describe("the picker's standard groups (STANDARD_CAMERA_GROUP_OPTIONS, #1653)", () => {
  // The picker's suspension labels spell the group out; every other label is the group name.
  const CHANGE_CAMERA_LABELS: Record<string, string> = {
    "Suspension - Left Front": "LF Susp",
    "Suspension - Right Front": "RF Susp",
    "Suspension - Left Rear": "LR Susp",
    "Suspension - Right Rear": "RR Susp",
  };

  it("offers every Change Camera value from 1 to the number of groups, each once", () => {
    const values = STANDARD_CAMERA_GROUP_OPTIONS.map((o) => o.value);

    expect([...values].sort((a, b) => a - b)).toEqual(
      Array.from({ length: DEFAULT_CAMERA_GROUPS.length }, (_, i) => i + 1),
    );
    expect(Object.keys(CHANGE_CAMERA_GROUPS)).toHaveLength(STANDARD_CAMERA_GROUP_OPTIONS.length);
  });

  it("names every value with the group the action switches to", () => {
    for (const { value, name } of STANDARD_CAMERA_GROUP_OPTIONS) {
      expect(name, `option ${value}`).toBe(CHANGE_CAMERA_GROUPS[value]);
    }
  });

  it("labels every value with its group", () => {
    for (const { value, label, name } of STANDARD_CAMERA_GROUP_OPTIONS) {
      expect(CHANGE_CAMERA_LABELS[label] ?? label, `option ${value}`).toBe(name);
    }
  });

  it("uses the grid's section headings, in its order, each holding the same groups", () => {
    const allGroups = readStringArray("ALL_GROUPS");
    const sections = readGroupSections();
    const pickerHeadings = [...new Set(STANDARD_CAMERA_GROUP_OPTIONS.map((o) => o.section))];

    expect(pickerHeadings).toEqual(sections.map((s) => s.heading));

    for (const section of sections) {
      const picker = STANDARD_CAMERA_GROUP_OPTIONS.filter((o) => o.section === section.heading).map((o) => o.name);

      expect(new Set(picker), section.heading).toEqual(new Set(allGroups.slice(section.start, section.end)));
    }
  });

  it("keeps each section contiguous, so the picker's optgroups follow the list's order", () => {
    const order = STANDARD_CAMERA_GROUP_OPTIONS.map((o) => o.section);

    for (let i = 1; i < order.length; i++) {
      if (order[i] !== order[i - 1]) expect(order.slice(0, i), order[i]).not.toContain(order[i]);
    }
  });

  it("folds the same legacy spellings as the action, in the components bundle too", () => {
    expect(LEGACY_CAMERA_GROUP_NAMES.size).toBeGreaterThan(0);

    for (const [variant, canonical] of LEGACY_CAMERA_GROUP_NAMES) {
      expect(normalizeCameraGroupName(variant)).toBe(canonical);
    }
  });

  it("accepts names as long as the ones the plugin records, and no longer", () => {
    expect(CAMERA_GROUP_NAME_MAX_LENGTH).toBe(RECORDED_NAME_MAX_LENGTH);
  });
});

describe("the Change Camera picker in the template (#1653)", () => {
  const item = template.match(/<sdpi-item label="Camera Group" id="camera-group-item"[^>]*>([\s\S]*?)<\/sdpi-item>/);

  it("keeps the item's label and id, which the visibility toggle finds it by", () => {
    expect(item).not.toBeNull();
    expect(template).toContain('document.getElementById("camera-group-item")');
  });

  it("is the ird-camera-group-select, bound to the name, the number and the catalog", () => {
    const element = item?.[1].match(/<ird-camera-group-select ([^>]*)><\/ird-camera-group-select>/)?.[1] ?? "";

    expect(element).toContain('setting="cameraGroupName"');
    expect(element).toContain('number-setting="cameraGroup"');
    expect(element).toContain(`catalog="${CAMERA_CATALOG_KEY}"`);
  });

  it("falls back to the action's default group, Cockpit", () => {
    const fallback = item?.[1].match(/default="(\d+)"/)?.[1];

    expect(CHANGE_CAMERA_GROUPS[Number(fallback)]).toBe("Cockpit");
  });

  it("no longer binds cameraGroup through an sdpi-select", () => {
    expect(template).not.toMatch(/<sdpi-select[^>]*setting="cameraGroup"/);
  });
});

describe("the Auto Group settings in the template (#1656)", () => {
  /** The `<sdpi-select>` bound to `setting`, and its option values in order. */
  function select(setting: string): { tag: string; values: string[]; body: string } {
    const escaped = setting.replace(/\./g, "\\.");
    const match = template.match(
      new RegExp(`(<sdpi-select\\b[^>]*\\bsetting="${escaped}"[^>]*>)([\\s\\S]*?)<\\/sdpi-select>`),
    );

    if (!match) throw new Error(`no sdpi-select for ${setting}`);

    return {
      tag: match[1],
      body: match[2],
      values: [...match[2].matchAll(/<option\b[^>]*\bvalue="([^"]+)"/g)].map((m) => m[1]),
    };
  }

  it("offers the keypad mode as Auto Group on Car Change", () => {
    expect(select("target").body).toContain('<option value="auto-group">Auto Group on Car Change</option>');
  });

  it.each(["autoGroupPick", "dial.autoGroupPick"])("offers %s as In order, the default, or Random", (setting) => {
    const pick = select(setting);

    expect(pick.tag).toContain('default="in-order"');
    expect(pick.values).toEqual(["in-order", "random"]);
    expect(pick.body).toContain('<option value="in-order">In order</option>');
    expect(pick.body).toContain('<option value="random">Random</option>');
  });

  it.each(["dial.pressAction", "dial.longPressAction", "dial.tapAction", "dial.longTouchAction"])(
    "offers Auto Group on/off last in %s, which still defaults to None",
    (setting) => {
      const gesture = select(setting);

      expect(gesture.tag).toContain('default="none"');
      expect(gesture.values.at(-1)).toBe("auto-group");
      expect(gesture.body).toContain('<option value="auto-group">Auto Group on/off</option>');
    },
  );

  it("keeps the key's Pick inside the section the Mode shows, and the dial's inside the dial's", () => {
    const keypad = template.slice(
      template.indexOf('<div id="auto-group-section"'),
      template.indexOf("<!-- Dial settings"),
    );
    const dial = template.slice(template.indexOf('<div id="dial-auto-group-section"'));

    expect(keypad).toContain('setting="autoGroupPick"');
    expect(keypad).toContain('id="auto-group-grid"');
    expect(dial).toContain('setting="dial.autoGroupPick"');
    expect(dial).toContain('id="dial-auto-group-grid"');
  });
});

describe("camera-focus PI Car Number field (#1353)", () => {
  const field = template.match(/<sdpi-textfield[^>]*setting="carNumber"[^>]*>/)?.[0];

  it("hands the field it declares to the shared digits-only filter", () => {
    const id = field?.match(/id="([^"]+)"/)?.[1];

    expect(id).toBeDefined();

    const lookup = template.match(new RegExp(`var (\\w+) = document\\.getElementById\\("${id}"\\);`));

    expect(lookup).not.toBeNull();
    expect(template).toContain(`window.irdDigitsOnly(${lookup?.[1]})`);
  });

  it("limits the field to the four characters a raw number can have", () => {
    expect(field).toContain('maxlength="4"');
  });

  it("filters nothing inline: the inner input is the shared filter's to rewrite", () => {
    expect(template).not.toContain(".replace(/[^0-9]/g");
  });
});

describe("camera-focus PI Position field (#1840)", () => {
  it("keeps the position to digits, five at most, above the highest the press sends", () => {
    const field = template.match(/<sdpi-textfield[^>]*setting="position"[^>]*>/)?.[0];

    // sdpi-textfield reads no type, min or max: the digits filter and maxlength are what hold.
    expect(field).toContain('id="position-field"');
    expect(field).toContain('maxlength="5"');
    expect(field).not.toMatch(/\b(min|max|type)=/);
    expect(String(MAX_SWITCH_POSITION)).toHaveLength(5);
    expect(template).toMatch(
      /var positionField = document\.getElementById\("position-field"\);\s*if \(positionField\) window\.irdDigitsOnly\(positionField\);/,
    );
  });
});

describe("camera-focus PI modes moved to Replay Control (#1806)", () => {
  const MOVED_TEXT = " (moved to Replay Control)";
  const GESTURE_MOVED = ["focus-my-car", "focus-on-leader", "focus-on-incident", "focus-on-most-exciting"];

  /** Each option of the select bound to `setting`: its value, whether it is marked moved, and its text. */
  function optionsOf(setting: string): { value: string; moved: boolean; text: string }[] {
    const select = template.match(
      new RegExp(`<sdpi-select\\b[^>]*\\bsetting="${setting.replace(".", "\\.")}"[^>]*>([\\s\\S]*?)</sdpi-select>`),
    );

    if (!select) throw new Error(`no sdpi-select on ${setting}`);

    return [...select[1].matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)].map((m) => ({
      value: m[1].match(/\bvalue="([^"]+)"/)?.[1] ?? "",
      moved: /\sdata-moved-to="replay-control"/.test(m[1]),
      text: m[2],
    }));
  }

  it.each([
    [
      "target",
      [
        "cycle-car",
        "cycle-track-order",
        "focus-your-car",
        "focus-on-leader",
        "focus-on-incident",
        "focus-on-most-exciting",
        "focus-select-car",
        "switch-by-position",
        "switch-by-car-number",
      ],
    ],
    ["dial.mode", ["car-number", "race-position", "track-order"]],
    ["dial.pressAction", GESTURE_MOVED],
    ["dial.longPressAction", GESTURE_MOVED],
    ["dial.tapAction", GESTURE_MOVED],
    ["dial.longTouchAction", GESTURE_MOVED],
  ])("marks exactly the car picks of %s, each saying where it went", (setting, moved) => {
    const options = optionsOf(setting);

    expect(options.filter((o) => o.moved).map((o) => o.value)).toEqual(moved);

    for (const option of options) {
      if (option.moved) {
        expect(option.text, option.value).toMatch(/\S \(moved to Replay Control\)$/);
      } else {
        expect(option.text, option.value).not.toContain(MOVED_TEXT);
      }
    }
  });

  it("keeps the camera modes a new key or dial is offered", () => {
    expect(
      optionsOf("target")
        .filter((o) => !o.moved)
        .map((o) => o.value),
    ).toEqual([
      "change-camera",
      "cycle-camera",
      "cycle-sub-camera",
      "cycle-driving",
      "set-camera-state",
      "auto-group",
    ]);
    expect(
      optionsOf("dial.mode")
        .filter((o) => !o.moved)
        .map((o) => o.value),
    ).toEqual([
      "camera",
      "sub-camera",
      "driving",
    ]);
    expect(
      optionsOf("dial.pressAction")
        .filter((o) => !o.moved)
        .map((o) => o.value),
    ).toEqual([
      "none",
      "change-camera",
      "auto-group",
    ]);
  });

  it("keeps Focus Car (pick from grid) behind its platform gate, marked", () => {
    expect(template).toMatch(
      /<% if \(showFocusSelectCar\) \{ %>\s*<option value="focus-select-car" data-moved-to="replay-control">/,
    );
  });
});

/** The one shape of a jsdom element these tests touch. */
interface DomElement {
  id: string;
  className: string;
  textContent: string | null;
  title: string;
  checked: boolean;
  /** An `sdpi-select`'s value, which sdpi sets as a property. */
  value?: string;
  classList: { contains(name: string): boolean };
  dataset: Record<string, string | undefined>;
  children: ArrayLike<DomElement>;
  querySelector(selector: string): DomElement | null;
  dispatchEvent(event: unknown): boolean;
  click(): void;
  focus(): void;
}

/** The jsdom globals these tests use, typed here: the package compiles without the DOM lib. */
const dom = globalThis as unknown as {
  window: Record<string, unknown>;
  document: {
    body: { innerHTML: string };
    activeElement: DomElement | null;
    getElementById(id: string): DomElement | null;
    querySelector(selector: string): DomElement | null;
  };
  customElements: { get(name: string): unknown; define(name: string, constructor: unknown): void };
  HTMLElement: new () => object;
  Event: new (type: string) => unknown;
};

/** The template's one inline script. */
const script = template.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? "";

/**
 * What the grid script needs on the page: the four grids and their buttons,
 * the keypad Mode select, and the dial's gesture selects and the two Auto
 * Group sections whose visibility they drive (#1656), and the dial Mode
 * select the moved-options helper is handed (#1806).
 */
const SKELETON = `
  <div id="camera-groups-grid"></div>
  <button id="btn-select-all"></button><button id="btn-clear"></button>
  <div id="dial-camera-groups-grid"></div>
  <button id="dial-btn-select-all"></button><button id="dial-btn-clear"></button>
  <sdpi-select id="target-select" setting="target"></sdpi-select>
  <div id="camera-groups-section" class="hidden"></div>
  <div id="auto-group-section" class="hidden">
    <div id="auto-group-grid"></div>
    <button id="auto-group-btn-select-all"></button><button id="auto-group-btn-clear"></button>
  </div>
  <sdpi-select setting="dial.pressAction"></sdpi-select>
  <sdpi-select setting="dial.longPressAction"></sdpi-select>
  <sdpi-select setting="dial.tapAction"></sdpi-select>
  <sdpi-select setting="dial.longTouchAction"></sdpi-select>
  <sdpi-select id="dial-mode-select" setting="dial.mode"></sdpi-select>
  <div id="dial-auto-group-section" class="hidden">
    <div id="dial-auto-group-grid"></div>
    <button id="dial-auto-group-btn-select-all"></button><button id="dial-auto-group-btn-clear"></button>
  </div>
`;

const STANDARD = STANDARD_CAMERA_GROUP_OPTIONS.map((o) => o.name);

const CATALOG: CameraCatalogView = {
  version: 1,
  tracks: [
    { id: 1, name: "Spa", config: "" },
    { id: 2, name: "Monza", config: "" },
  ],
  groups: [
    { name: "TV1", tracks: [0, 1], lastSeen: "" },
    { name: "Zulu", tracks: [0], lastSeen: "" },
    { name: "Alpha", tracks: [], lastSeen: "" },
    { name: "SpeedCam", tracks: [1], lastSeen: "" },
    { name: "DynamicTV", tracks: [1], lastSeen: "" },
  ],
  // The sim's order puts SpeedCam before DynamicTV.
  current: { trackId: 2, groups: ["TV1", "SpeedCam", "Nose", "DynamicTV"] },
};

describe("camera-focus PI Cycle Camera grids: the Remembered groups section (#1653)", () => {
  let perKey: Map<string, (value: unknown) => void>;
  let global: Map<string, ((value: unknown) => void)[]>;
  let keypadSave: ReturnType<typeof vi.fn>;
  let dialSave: ReturnType<typeof vi.fn>;
  /** The save of every other per-key setting the script binds (the Auto Group lists, #1656), by key. */
  let otherSaves: Map<string, ReturnType<typeof vi.fn>>;
  /** What the script handed `irdPoll`, run by `poll()`. */
  let polls: (() => void)[];
  /**
   * The values sdpi already holds, which a hook's getter returns; a promise
   * stands for a getter that resolves later.
   */
  let storedGlobals: Map<string, unknown>;
  let storedPerKey: Map<string, unknown>;
  /** Each select the script handed `irdHideMovedOptions` (#1806), by its setting, with the options. */
  let movedHelperCalls: { setting: string | null; options: unknown }[];

  /** Builds the page and runs the template's script, letting initializePI run to its end. */
  async function load(): Promise<void> {
    dom.document.body.innerHTML = SKELETON;
    // Pushes reach only this load's subscriptions: an earlier run's selectors
    // look their grids up by id, so they would draw into this page too.
    perKey.clear();
    global.clear();
    polls = [];
    new Function(script)();

    // initializePI awaits whenDefined("sdpi-select"); let it, and the getter
    // reads it starts, run to their end.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }

  beforeAll(() => {
    // The script waits for sdpi-select before it wires anything.
    if (!dom.customElements.get("sdpi-select")) {
      dom.customElements.define("sdpi-select", class extends dom.HTMLElement {});
    }
  });

  beforeEach(async () => {
    perKey = new Map();
    global = new Map();
    keypadSave = vi.fn();
    dialSave = vi.fn();
    otherSaves = new Map();
    polls = [];
    storedGlobals = new Map();
    storedPerKey = new Map();
    movedHelperCalls = [];

    Object.assign(dom.window, {
      SDPIComponents: {
        useSettings: (key: string, callback: (value: unknown) => void) => {
          perKey.set(key, callback);

          return [
            async () => (await storedPerKey.get(key)) ?? "",
            key === "cameraGroupSubset" ? keypadSave : saveOf(key),
          ];
        },
        useGlobalSettings: (key: string, callback: (value: unknown) => void) => {
          global.set(key, [...(global.get(key) ?? []), callback]);

          return [async () => (await storedGlobals.get(key)) ?? "", dialSave];
        },
      },
      irdCameraGroups: CAMERA_GROUP_HELPERS,
      irdPoll: (fn: () => void) => polls.push(fn),
      irdDigitsOnly: () => {},
      irdHideMovedOptions: (select: { getAttribute(name: string): string | null }, options?: unknown) =>
        movedHelperCalls.push({ setting: select.getAttribute("setting"), options }),
      irdResolveController: async () => "Keypad",
      irdApplyDialView: () => {},
    });

    await load();
  });

  /** The save the per-key hook of `key` returns; one per key, made on first use. */
  function saveOf(key: string): ReturnType<typeof vi.fn> {
    let save = otherSaves.get(key);

    if (!save) {
      save = vi.fn();
      otherSaves.set(key, save);
    }

    return save;
  }

  /** One global push, delivered the way sdpi delivers: to every subscription of the key. */
  function pushGlobal(key: string, value: unknown): void {
    for (const callback of global.get(key) ?? []) callback(value);
  }

  const pushCatalog = (view: unknown): void => pushGlobal(CAMERA_CATALOG_KEY, JSON.stringify(view));
  const pushKeypadSubset = (groups: Record<string, boolean>): void =>
    perKey.get("cameraGroupSubset")?.(JSON.stringify({ groups }));

  function grid(id: string): DomElement {
    const element = dom.document.getElementById(id);

    if (!element) throw new Error(`#${id} missing`);

    return element;
  }

  /** The grid's headings and entries, in order. */
  function read(id: string): { headings: string[]; entries: { name: string; checked: boolean; dimmed: boolean }[] } {
    const children = Array.from(grid(id).children);

    return {
      headings: children.filter((c) => c.className === "group-heading").map((c) => c.textContent ?? ""),
      entries: children
        .filter((c) => c.className !== "group-heading")
        .map((c) => {
          const box = c.querySelector("input") as DomElement;

          return { name: box.dataset.group ?? "", checked: box.checked, dimmed: c.className === "dimmed" };
        }),
    };
  }

  function remembered(id: string): { name: string; checked: boolean; dimmed: boolean }[] {
    return read(id).entries.filter((e) => !STANDARD.includes(e.name));
  }

  /** The checkbox of `name` in a grid, or null. */
  function checkbox(id: string, name: string): DomElement | null {
    return (
      Array.from(grid(id).children)
        .map((c) => c.querySelector("input"))
        .find((b) => b?.dataset.group === name) ?? null
    );
  }

  function toggle(id: string, name: string): void {
    const box = checkbox(id, name);

    if (!box) throw new Error(`${name} not in #${id}`);

    box.click();
  }

  function lastSaved(save: ReturnType<typeof vi.fn>): Record<string, boolean> {
    return (JSON.parse(save.mock.calls.at(-1)?.[0] as string) as { groups: Record<string, boolean> }).groups;
  }

  it("hands the key Mode, the dial Mode and every gesture select to the moved-options helper (#1806)", () => {
    expect(movedHelperCalls.map((call) => call.setting)).toEqual([
      "target",
      "dial.mode",
      "dial.pressAction",
      "dial.longPressAction",
      "dial.tapAction",
      "dial.longTouchAction",
    ]);
    // The legacy value the plugin rewrites on appear keeps Most Exciting shown until it does.
    expect(movedHelperCalls[0].options).toEqual({ aliases: { "focus-on-exiting": "focus-on-most-exciting" } });
    // A dial storing the legacy "car" runs Cycle by Car #, so that option stays shown for it.
    expect(movedHelperCalls[1].options).toEqual({ aliases: { car: "car-number" } });
  });

  it("draws no Remembered section while the catalog holds no custom group", () => {
    pushKeypadSubset({});

    expect(read("camera-groups-grid").headings).toEqual(["Car", "Chase", "Track", "Aerial"]);
  });

  it("adds it after Aerial: this track's custom groups in the sim's order, then the rest alphabetically and dimmed", () => {
    pushKeypadSubset({});
    pushCatalog(CATALOG);

    expect(read("camera-groups-grid").headings).toEqual(["Car", "Chase", "Track", "Aerial", "Remembered groups"]);
    expect(remembered("camera-groups-grid")).toEqual([
      { name: "SpeedCam", checked: false, dimmed: false },
      { name: "DynamicTV", checked: false, dimmed: false },
      { name: "Alpha", checked: false, dimmed: true },
      { name: "Zulu", checked: false, dimmed: true },
    ]);
  });

  it("shows a custom name the stored subset ticks, even when the catalog no longer has it", () => {
    pushKeypadSubset({ Nose: true, Removed: true });
    pushCatalog(CATALOG);

    expect(remembered("camera-groups-grid")).toContainEqual({ name: "Removed", checked: true, dimmed: true });
  });

  it("draws the same section on the dial's grid, from the global subset", () => {
    pushGlobal("cameraGroupSubset", JSON.stringify({ groups: { Zulu: true } }));
    pushCatalog(CATALOG);

    expect(remembered("dial-camera-groups-grid").map((e) => [e.name, e.checked])).toEqual([
      ["SpeedCam", false],
      ["DynamicTV", false],
      ["Alpha", false],
      ["Zulu", true],
    ]);
  });

  it("stores a custom group only once it is ticked, beside the standard fill-in", () => {
    pushKeypadSubset({});
    pushCatalog(CATALOG);
    toggle("camera-groups-grid", "Gearbox");

    // The fill-in writes the standard 25 and nothing else.
    expect(Object.keys(lastSaved(keypadSave)).sort()).toEqual([...STANDARD].sort());

    toggle("camera-groups-grid", "SpeedCam");

    expect(lastSaved(keypadSave)).toEqual(expect.objectContaining({ SpeedCam: true, Gearbox: true }));
    expect(Object.keys(lastSaved(keypadSave))).toHaveLength(STANDARD.length + 1);
  });

  it("drops a custom group from the map when it is unticked", () => {
    pushKeypadSubset({ SpeedCam: true });
    pushCatalog(CATALOG);
    toggle("camera-groups-grid", "SpeedCam");

    expect(lastSaved(keypadSave)).not.toHaveProperty("SpeedCam");
  });

  it("Select All ticks the standard groups and this track's custom ones, leaving the others alone", () => {
    pushKeypadSubset({ Zulu: false });
    pushCatalog(CATALOG);
    grid("btn-select-all").click();

    const saved = lastSaved(keypadSave);

    for (const name of STANDARD) expect(saved[name], name).toBe(true);

    expect(saved.SpeedCam).toBe(true);
    expect(saved.DynamicTV).toBe(true);
    expect(saved).not.toHaveProperty("Alpha");
    expect(saved.Zulu).toBe(false);
  });

  it("Clear unticks every group and drops the custom ones from the map", () => {
    pushKeypadSubset({ Nose: true, SpeedCam: true, Removed: true });
    pushCatalog(CATALOG);
    grid("btn-clear").click();

    const saved = lastSaved(keypadSave);

    expect(Object.keys(saved).sort()).toEqual([...STANDARD].sort());
    expect(Object.values(saved).every((v) => v === false)).toBe(true);
  });

  it("draws the catalog sdpi already held when the grids subscribed (#1653 review)", async () => {
    // The push that brought it came before initializePI subscribed, and sdpi
    // does not replay one; only the hook's getter still has it.
    storedGlobals.set(CAMERA_CATALOG_KEY, JSON.stringify(CATALOG));
    await load();

    expect(remembered("camera-groups-grid").map((e) => e.name)).toEqual(["SpeedCam", "DynamicTV", "Alpha", "Zulu"]);
    expect(remembered("dial-camera-groups-grid").map((e) => e.name)).toEqual([
      "SpeedCam",
      "DynamicTV",
      "Alpha",
      "Zulu",
    ]);
    expect(keypadSave).not.toHaveBeenCalled();
    expect(dialSave).not.toHaveBeenCalled();
  });

  describe("the subsets sdpi held before the grids subscribed (#1653 review)", () => {
    const SUBSET_KEY = "cameraGroupSubset";
    const subset = (groups: Record<string, boolean>): string => JSON.stringify({ groups });

    beforeEach(() => {
      storedGlobals.set(CAMERA_CATALOG_KEY, JSON.stringify(CATALOG));
    });

    it("shows their custom ticks, and a toggle then saves them", async () => {
      storedPerKey.set(SUBSET_KEY, subset({ Nose: true, SpeedCam: true }));
      storedGlobals.set(SUBSET_KEY, subset({ Zulu: true }));
      await load();

      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(true);
      expect(checkbox("dial-camera-groups-grid", "Zulu")?.checked).toBe(true);
      expect(keypadSave).not.toHaveBeenCalled();
      expect(dialSave).not.toHaveBeenCalled();

      toggle("camera-groups-grid", "DynamicTV");
      expect(lastSaved(keypadSave)).toMatchObject({ Nose: true, SpeedCam: true, DynamicTV: true });

      toggle("dial-camera-groups-grid", "Alpha");
      expect(lastSaved(dialSave)).toMatchObject({ Zulu: true, Alpha: true });
    });

    it("falls back to the held global subset for a key that stores none", async () => {
      storedGlobals.set(SUBSET_KEY, subset({ SpeedCam: true }));
      await load();

      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(true);
    });

    it("applies a push over the held value that resolves after it", async () => {
      let releaseKeypad: (value: string) => void = () => {};
      let releaseGlobal: (value: string) => void = () => {};
      storedPerKey.set(SUBSET_KEY, new Promise<string>((resolve) => (releaseKeypad = resolve)));
      storedGlobals.set(SUBSET_KEY, new Promise<string>((resolve) => (releaseGlobal = resolve)));
      await load();

      pushKeypadSubset({ DynamicTV: true });
      pushGlobal(SUBSET_KEY, subset({ Alpha: true }));
      releaseKeypad(subset({ SpeedCam: true }));
      releaseGlobal(subset({ Zulu: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(checkbox("camera-groups-grid", "DynamicTV")?.checked).toBe(true);
      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(false);
      expect(checkbox("dial-camera-groups-grid", "Alpha")?.checked).toBe(true);
      expect(checkbox("dial-camera-groups-grid", "Zulu")?.checked).toBe(false);
      expect(keypadSave).not.toHaveBeenCalled();
      expect(dialSave).not.toHaveBeenCalled();
    });

    it("applies a valid held keypad subset without waiting for global settings, and a toggle saves it", async () => {
      storedPerKey.set(SUBSET_KEY, subset({ Nose: true, SpeedCam: true }));
      storedGlobals.set(SUBSET_KEY, new Promise<string>(() => {})); // global settings never arrive
      await load();

      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(true);

      toggle("camera-groups-grid", "Gearbox");
      expect(lastSaved(keypadSave)).toMatchObject({ Nose: true, SpeedCam: true, Gearbox: true });
    });

    it("takes no choice again once a push clears the key's own subset before the fallback is known", async () => {
      let releaseGlobal: (value: string) => void = () => {};
      storedGlobals.set(SUBSET_KEY, new Promise<string>((resolve) => (releaseGlobal = resolve)));
      await load();

      pushKeypadSubset({ SpeedCam: true });
      toggle("camera-groups-grid", "Gearbox");
      expect(keypadSave).toHaveBeenCalledTimes(1);

      // The key's subset is cleared: the defaults show only provisionally.
      perKey.get(SUBSET_KEY)?.("");
      toggle("camera-groups-grid", "Cockpit");
      grid("btn-select-all").click();
      expect(keypadSave).toHaveBeenCalledTimes(1);

      releaseGlobal(subset({ Zulu: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(checkbox("camera-groups-grid", "Zulu")?.checked).toBe(true);
      toggle("camera-groups-grid", "Gearbox");
      expect(lastSaved(keypadSave)).toMatchObject({ Zulu: true });
    });

    it("takes no choice until the subset that applies is known", async () => {
      let releaseKeypad: (value: string) => void = () => {};
      let releaseGlobal: (value: string) => void = () => {};
      storedPerKey.set(SUBSET_KEY, new Promise<string>((resolve) => (releaseKeypad = resolve)));
      storedGlobals.set(SUBSET_KEY, new Promise<string>((resolve) => (releaseGlobal = resolve)));
      await load();

      toggle("camera-groups-grid", "Gearbox");
      grid("btn-select-all").click();
      grid("dial-btn-clear").click();

      // The key has no subset of its own: it waits for the global fallback.
      releaseKeypad("");
      await new Promise((resolve) => setTimeout(resolve, 0));
      toggle("camera-groups-grid", "Gearbox");

      expect(keypadSave).not.toHaveBeenCalled();
      expect(dialSave).not.toHaveBeenCalled();

      releaseGlobal(subset({ Zulu: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(checkbox("camera-groups-grid", "Zulu")?.checked).toBe(true);
      expect(checkbox("dial-camera-groups-grid", "Zulu")?.checked).toBe(true);

      toggle("camera-groups-grid", "Gearbox");
      expect(lastSaved(keypadSave)).toMatchObject({ Zulu: true, Gearbox: true });
    });
  });

  describe("subsets in the forms the action reads (#1653 review)", () => {
    const SUBSET_KEY = "cameraGroupSubset";
    const subset = (groups: unknown): string => JSON.stringify({ groups });

    beforeEach(() => {
      storedGlobals.set(CAMERA_CATALOG_KEY, JSON.stringify(CATALOG));
    });

    it("reads a subset stored as an object, as well as one stored as JSON", async () => {
      storedPerKey.set(SUBSET_KEY, { groups: { DynamicTV: true } });
      storedGlobals.set(SUBSET_KEY, { groups: { Zulu: true } });
      await load();

      expect(checkbox("camera-groups-grid", "DynamicTV")?.checked).toBe(true);
      expect(checkbox("dial-camera-groups-grid", "Zulu")?.checked).toBe(true);
    });

    it("falls back to the global subset for a key whose groups are no map", async () => {
      storedPerKey.set(SUBSET_KEY, subset([]));
      storedGlobals.set(SUBSET_KEY, subset({ SpeedCam: true }));
      await load();

      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(true);
    });

    it("shows an explicit empty map as an empty subset, not the defaults or the fallback", async () => {
      storedPerKey.set(SUBSET_KEY, subset({}));
      storedGlobals.set(SUBSET_KEY, subset({ SpeedCam: true }));
      await load();

      expect(read("camera-groups-grid").entries.filter((e) => e.checked)).toEqual([]);
    });

    it("shows only the groups a stored map turns on", async () => {
      storedPerKey.set(SUBSET_KEY, subset({ DynamicTV: true }));
      await load();

      expect(
        read("camera-groups-grid")
          .entries.filter((e) => e.checked)
          .map((e) => e.name),
      ).toEqual(["DynamicTV"]);
    });
  });

  describe("a push that repeats a subset while an edit's save is pending (#1653 review)", () => {
    const SUBSET_KEY = "cameraGroupSubset";
    const subset = (groups: Record<string, boolean>): string => JSON.stringify({ groups });
    const updatedCatalog = { ...CATALOG, current: { trackId: 2, groups: ["TV1", "SpeedCam", "DynamicTV", "Zulu"] } };

    beforeEach(async () => {
      storedGlobals.set(CAMERA_CATALOG_KEY, JSON.stringify(CATALOG));
      storedGlobals.set(SUBSET_KEY, subset({ Nose: true }));
      storedPerKey.set(SUBSET_KEY, subset({ Nose: true }));
      await load();
    });

    it("keeps the dial's edits when a catalog push re-delivers the old global subset", () => {
      toggle("dial-camera-groups-grid", "SpeedCam");
      // A camera-file update: the whole global snapshot, the subset still as it was.
      pushGlobal(SUBSET_KEY, subset({ Nose: true }));
      pushCatalog(updatedCatalog);
      toggle("dial-camera-groups-grid", "DynamicTV");

      expect(lastSaved(dialSave)).toMatchObject({ Nose: true, SpeedCam: true, DynamicTV: true });
    });

    it("keeps the keypad's edits when a push re-delivers the key's old subset", () => {
      toggle("camera-groups-grid", "SpeedCam");
      pushKeypadSubset({ Nose: true });
      pushGlobal(SUBSET_KEY, subset({ Nose: true }));
      toggle("camera-groups-grid", "DynamicTV");

      expect(lastSaved(keypadSave)).toMatchObject({ Nose: true, SpeedCam: true, DynamicTV: true });
    });

    it("keeps the dial's newer edit when the echo of an earlier save arrives", () => {
      toggle("dial-camera-groups-grid", "SpeedCam");
      const firstSave = dialSave.mock.calls.at(-1)?.[0] as string;
      toggle("dial-camera-groups-grid", "DynamicTV");
      // The plugin's push carrying the first save, while the second is unsaved.
      pushGlobal(SUBSET_KEY, firstSave);

      expect(checkbox("dial-camera-groups-grid", "DynamicTV")?.checked).toBe(true);
      toggle("dial-camera-groups-grid", "Alpha");
      expect(lastSaved(dialSave)).toMatchObject({ Nose: true, SpeedCam: true, DynamicTV: true, Alpha: true });
    });

    it("keeps the keypad's newer edit when the echo of an earlier save arrives", () => {
      toggle("camera-groups-grid", "SpeedCam");
      const firstSave = keypadSave.mock.calls.at(-1)?.[0] as string;
      toggle("camera-groups-grid", "DynamicTV");
      perKey.get(SUBSET_KEY)?.(firstSave);

      expect(checkbox("camera-groups-grid", "DynamicTV")?.checked).toBe(true);
      toggle("camera-groups-grid", "Alpha");
      expect(lastSaved(keypadSave)).toMatchObject({ Nose: true, SpeedCam: true, DynamicTV: true, Alpha: true });
    });

    it("takes a change made elsewhere while an edit is unsaved, and later ones once in sync", () => {
      toggle("dial-camera-groups-grid", "SpeedCam");
      const save = dialSave.mock.calls.at(-1)?.[0] as string;
      pushGlobal(SUBSET_KEY, subset({ Zulu: true })); // another PI changed it

      expect(checkbox("dial-camera-groups-grid", "Zulu")?.checked).toBe(true);
      expect(checkbox("dial-camera-groups-grid", "SpeedCam")?.checked).toBe(false);

      toggle("camera-groups-grid", "SpeedCam");
      const keypad = keypadSave.mock.calls.at(-1)?.[0] as string;
      perKey.get(SUBSET_KEY)?.(keypad); // the echo of its latest save: in sync
      pushKeypadSubset({ Alpha: true }); // then a change made elsewhere

      expect(checkbox("camera-groups-grid", "Alpha")?.checked).toBe(true);
      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(false);
      expect(save).toContain("SpeedCam");
    });

    it("still applies a real change and an explicit clear", () => {
      toggle("dial-camera-groups-grid", "SpeedCam");
      pushGlobal(SUBSET_KEY, subset({ Zulu: true }));

      expect(checkbox("dial-camera-groups-grid", "Zulu")?.checked).toBe(true);
      expect(checkbox("dial-camera-groups-grid", "SpeedCam")?.checked).toBe(false);

      pushGlobal(SUBSET_KEY, "");
      expect(checkbox("dial-camera-groups-grid", "Zulu")?.checked).toBe(false);

      pushKeypadSubset({ Zulu: true });
      expect(checkbox("camera-groups-grid", "Zulu")?.checked).toBe(true);
    });
  });

  describe("the legacy global subset arriving after the key's own empty value (#1653 review)", () => {
    const SUBSET_KEY = "cameraGroupSubset";
    const subset = (groups: Record<string, boolean>): string => JSON.stringify({ groups });

    beforeEach(async () => {
      storedGlobals.set(CAMERA_CATALOG_KEY, JSON.stringify(CATALOG));
      await load();
    });

    it("rebuilds the keypad grid only for a legacy subset that changed", () => {
      perKey.get(SUBSET_KEY)?.("");
      pushGlobal(SUBSET_KEY, subset({ SpeedCam: true }));
      const drawn = checkbox("camera-groups-grid", "SpeedCam");

      // Every global push re-delivers the same fallback.
      pushGlobal(SUBSET_KEY, subset({ SpeedCam: true }));
      pushGlobal(SUBSET_KEY, subset({ SpeedCam: true }));
      expect(checkbox("camera-groups-grid", "SpeedCam")).toBe(drawn);

      pushGlobal(SUBSET_KEY, subset({ Zulu: true }));
      expect(checkbox("camera-groups-grid", "SpeedCam")).not.toBe(drawn);
      expect(checkbox("camera-groups-grid", "Zulu")?.checked).toBe(true);
      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(false);
    });

    it("shows it on a key that stores none, and a toggle then saves it", () => {
      perKey.get(SUBSET_KEY)?.("");
      pushGlobal(SUBSET_KEY, subset({ SpeedCam: true }));

      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(true);
      expect(keypadSave).not.toHaveBeenCalled();

      toggle("camera-groups-grid", "DynamicTV");
      expect(lastSaved(keypadSave)).toMatchObject({ SpeedCam: true, DynamicTV: true });
    });

    it("leaves a key's own stored subset alone", () => {
      perKey.get(SUBSET_KEY)?.(subset({ Nose: true }));
      pushGlobal(SUBSET_KEY, subset({ SpeedCam: true }));

      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(false);
      expect(checkbox("camera-groups-grid", "Nose")?.checked).toBe(true);
    });

    it("leaves a choice made on a key that stores none alone", () => {
      perKey.get(SUBSET_KEY)?.("");
      toggle("camera-groups-grid", "DynamicTV");
      pushGlobal(SUBSET_KEY, subset({ SpeedCam: true }));

      expect(checkbox("camera-groups-grid", "SpeedCam")?.checked).toBe(false);
      expect(checkbox("camera-groups-grid", "DynamicTV")?.checked).toBe(true);
    });
  });

  it("writes nothing when the catalog arrives or changes", () => {
    pushKeypadSubset({});
    pushCatalog(CATALOG);
    pushCatalog({ ...CATALOG, current: null });

    expect(keypadSave).not.toHaveBeenCalled();
    expect(dialSave).not.toHaveBeenCalled();
  });

  it("keeps groups named like Object.prototype members, and saves them as plain JSON", () => {
    // JSON.parse makes `__proto__` an own key; a plain-object copy would drop it.
    perKey.get("cameraGroupSubset")?.('{"groups":{"__proto__":true,"constructor":true,"Nose":true}}');
    pushCatalog({
      ...CATALOG,
      groups: [...CATALOG.groups, { name: "toString", tracks: [0], lastSeen: "" }],
    });

    expect(remembered("camera-groups-grid")).toEqual(
      expect.arrayContaining([
        { name: "__proto__", checked: true, dimmed: true },
        { name: "constructor", checked: true, dimmed: true },
        { name: "toString", checked: false, dimmed: true },
      ]),
    );

    toggle("camera-groups-grid", "Gearbox");

    const raw = keypadSave.mock.calls.at(-1)?.[0] as string;

    expect(raw).toContain('"__proto__":true');
    expect(raw).toContain('"constructor":true');
    expect(raw).not.toContain('"toString"');

    toggle("camera-groups-grid", "toString");
    expect(keypadSave.mock.calls.at(-1)?.[0]).toContain('"toString":true');

    toggle("camera-groups-grid", "__proto__");
    expect(keypadSave.mock.calls.at(-1)?.[0]).not.toContain("__proto__");
  });

  it("Select All and Clear keep and drop them as own keys", () => {
    perKey.get("cameraGroupSubset")?.('{"groups":{}}');
    pushCatalog({ ...CATALOG, current: { trackId: 2, groups: ["TV1", "__proto__", "constructor"] } });
    grid("btn-select-all").click();

    const selected = keypadSave.mock.calls.at(-1)?.[0] as string;

    expect(selected).toContain('"__proto__":true');
    expect(selected).toContain('"constructor":true');

    grid("btn-clear").click();
    expect(keypadSave.mock.calls.at(-1)?.[0]).not.toMatch(/__proto__|constructor/);
  });

  describe("keyboard focus across a catalog push (#1653 review)", () => {
    it.each(["camera-groups-grid", "dial-camera-groups-grid"])(
      "gives focus back to the same group's new checkbox in #%s",
      (id) => {
        pushKeypadSubset({});
        pushGlobal("cameraGroupSubset", JSON.stringify({ groups: {} }));
        pushCatalog(CATALOG);

        for (const name of ["SpeedCam", "Gearbox"]) {
          const before = checkbox(id, name);
          before?.focus();
          expect(dom.document.activeElement).toBe(before);

          pushCatalog({ ...CATALOG, groups: [...CATALOG.groups, { name: `New ${name}`, tracks: [], lastSeen: "" }] });

          const after = checkbox(id, name);
          expect(after).not.toBe(before);
          expect(dom.document.activeElement).toBe(after);
        }
      },
    );

    it("leaves focus alone when the focused group is gone after the push", () => {
      pushKeypadSubset({});
      pushCatalog(CATALOG);
      checkbox("camera-groups-grid", "Zulu")?.focus();

      pushCatalog({ ...CATALOG, groups: CATALOG.groups.filter((g) => g.name !== "Zulu") });

      expect(checkbox("camera-groups-grid", "Zulu")).toBeNull();
      expect(dom.document.activeElement?.dataset?.group).toBeUndefined();
    });

    it("moves no focus into a grid that did not hold it", () => {
      pushKeypadSubset({});
      pushCatalog(CATALOG);
      const button = grid("btn-clear");
      button.focus();

      pushCatalog({ ...CATALOG, current: null });

      expect(dom.document.activeElement).toBe(button);
    });
  });

  describe("the standard groups the loaded camera file lacks (#1988)", () => {
    const ALL_GRIDS = [
      "camera-groups-grid",
      "dial-camera-groups-grid",
      "auto-group-grid",
      "dial-auto-group-grid",
    ] as const;
    /** A file with every standard group but TV Static, and Blimp in another case. */
    const FILE: CameraCatalogView = {
      ...CATALOG,
      current: {
        trackId: 2,
        groups: [...STANDARD.filter((n) => n !== "TV Static" && n !== "Blimp"), "BLIMP", "StaticTV"],
      },
    };

    const dimmedStandard = (id: string): string[] =>
      read(id)
        .entries.filter((e) => STANDARD.includes(e.name) && e.dimmed)
        .map((e) => e.name);

    /** The tooltip of every standard group's label, by name, where there is one. */
    const tooltips = (id: string): Record<string, string> =>
      Object.fromEntries(
        Array.from(grid(id).children)
          .map((c): [string, string] => [c.querySelector("input")?.dataset.group ?? "", c.title])
          .filter(([name, title]) => STANDARD.includes(name) && title !== ""),
      );

    it.each(ALL_GRIDS)("dims only those in #%s, with the tooltip, and keeps the order", (id) => {
      const standardOrder = (): string[] =>
        read(id)
          .entries.map((e) => e.name)
          .filter((n) => STANDARD.includes(n));
      const before = standardOrder();

      pushCatalog(FILE);

      expect(dimmedStandard(id)).toEqual(["TV Static"]);
      expect(tooltips(id)).toEqual({ "TV Static": "Not on this track" });
      expect(standardOrder()).toEqual(before);
    });

    it.each(ALL_GRIDS)("follows the session while the settings are open in #%s, writing nothing", (id) => {
      expect(dimmedStandard(id)).toEqual([]);

      const ticked = read(id).entries.filter((e) => e.checked);

      pushCatalog(FILE);
      checkbox(id, "TV Static")?.focus();
      pushCatalog({ ...FILE, current: { trackId: 1, groups: STANDARD.filter((n) => n !== "TV1") } });

      expect(dimmedStandard(id)).toEqual(["TV1"]);
      expect(dom.document.activeElement).toBe(checkbox(id, "TV Static"));

      pushCatalog({ ...FILE, current: null });

      expect(dimmedStandard(id)).toEqual([]);
      expect(tooltips(id)).toEqual({});
      expect(read(id).entries.filter((e) => e.checked)).toEqual(ticked);

      for (const save of [keypadSave, dialSave, ...otherSaves.values()]) expect(save).not.toHaveBeenCalled();
    });

    it("still takes a tick on a dimmed group, and stores it as any other", () => {
      pushKeypadSubset({});
      pushCatalog(FILE);
      toggle("camera-groups-grid", "TV Static");

      expect(lastSaved(keypadSave)["TV Static"]).toBe(true);

      toggle("camera-groups-grid", "TV Static");

      expect(lastSaved(keypadSave)["TV Static"]).toBe(false);
    });

    it("Select All ticks a dimmed group too", () => {
      pushKeypadSubset({});
      pushCatalog(FILE);
      grid("btn-select-all").click();

      expect(lastSaved(keypadSave)["TV Static"]).toBe(true);
      expect(read("camera-groups-grid").entries).toContainEqual({ name: "TV Static", checked: true, dimmed: true });
    });
  });

  it("subscribes to the catalog under the key the plugin publishes", () => {
    expect(global.has(CAMERA_CATALOG_KEY)).toBe(true);
  });

  describe("the Auto Group lists (#1656)", () => {
    const KEY = "autoGroupSubset";
    const DIAL_KEY = "dial.autoGroupSubset";
    const AUTO_GRIDS = ["auto-group-grid", "dial-auto-group-grid"] as const;
    const subset = (groups: Record<string, boolean>): string => JSON.stringify({ groups });

    /** The standard groups a grid shows ticked, in the grid's order. */
    function tickedStandard(id: string): string[] {
      return read(id)
        .entries.filter((e) => STANDARD.includes(e.name) && e.checked)
        .map((e) => e.name);
    }

    function hidden(id: string): boolean {
      return grid(id).classList.contains("hidden");
    }

    /** Sets an sdpi-select's value the way sdpi does, then fires `event` when given. */
    function choose(selector: string, value: string, event?: string): void {
      const element = dom.document.querySelector(selector);

      if (!element) throw new Error(`${selector} missing`);

      element.value = value;

      if (event) element.dispatchEvent(new dom.Event(event));
    }

    const runPolls = (): void => polls.forEach((fn) => fn());

    it.each(AUTO_GRIDS)("ticks TV1, TV2 and TV3 on a fresh key's #%s", (id) => {
      expect(tickedStandard(id)).toEqual(["TV1", "TV2", "TV3"]);
    });

    it("leaves Cycle Camera's grids on their six defaults", () => {
      expect(tickedStandard("camera-groups-grid")).toEqual(["Nose", "Cockpit", "Chase", "TV1", "TV2", "TV3"]);
      expect(tickedStandard("dial-camera-groups-grid")).toEqual(["Nose", "Cockpit", "Chase", "TV1", "TV2", "TV3"]);
    });

    it("saves the key's list under autoGroupSubset, filling in the three TV groups", () => {
      toggle("auto-group-grid", "Nose");

      const saved = (JSON.parse(saveOf(KEY).mock.calls.at(-1)?.[0] as string) as { groups: Record<string, boolean> })
        .groups;

      expect(Object.keys(saved).sort()).toEqual([...STANDARD].sort());
      expect(Object.keys(saved).filter((name) => saved[name])).toEqual(["Nose", "TV1", "TV2", "TV3"]);
      expect(keypadSave).not.toHaveBeenCalled();
      expect(otherSaves.has(DIAL_KEY) && saveOf(DIAL_KEY).mock.calls.length > 0).toBe(false);
    });

    it("saves the dial's list under dial.autoGroupSubset", () => {
      toggle("dial-auto-group-grid", "TV2");

      const saved = (
        JSON.parse(saveOf(DIAL_KEY).mock.calls.at(-1)?.[0] as string) as { groups: Record<string, boolean> }
      ).groups;

      expect(Object.keys(saved).filter((name) => saved[name])).toEqual(["TV1", "TV3"]);
      expect(dialSave).not.toHaveBeenCalled();
      expect(keypadSave).not.toHaveBeenCalled();
      expect(saveOf(KEY)).not.toHaveBeenCalled();
    });

    it("shows only what a stored list ticks, pushed or held", async () => {
      storedPerKey.set(DIAL_KEY, subset({ Chopper: true }));
      await load();
      perKey.get(KEY)?.(subset({ Nose: true }));

      expect(tickedStandard("auto-group-grid")).toEqual(["Nose"]);
      expect(tickedStandard("dial-auto-group-grid")).toEqual(["Chopper"]);
    });

    it.each(AUTO_GRIDS)("draws the Remembered section on #%s, unticked unless the list ticks it", (id) => {
      perKey.get(id === "auto-group-grid" ? KEY : DIAL_KEY)?.(subset({ TV1: true, DynamicTV: true }));
      pushCatalog(CATALOG);

      expect(read(id).headings).toEqual(["Car", "Chase", "Track", "Aerial", "Remembered groups"]);
      expect(remembered(id).map((e) => [e.name, e.checked])).toEqual([
        ["SpeedCam", false],
        ["DynamicTV", true],
        ["Alpha", false],
        ["Zulu", false],
      ]);
    });

    it("Clear unticks the key's whole list", () => {
      grid("auto-group-btn-clear").click();

      const saved = (JSON.parse(saveOf(KEY).mock.calls.at(-1)?.[0] as string) as { groups: Record<string, boolean> })
        .groups;

      expect(Object.values(saved).every((v) => v === false)).toBe(true);
    });

    it("shows the key's section only while the Mode is Auto Group on Car Change", () => {
      expect(hidden("auto-group-section")).toBe(true);

      choose("#target-select", "auto-group", "change");
      expect(hidden("auto-group-section")).toBe(false);
      expect(hidden("camera-groups-section")).toBe(true);

      choose("#target-select", "cycle-camera", "input");
      expect(hidden("auto-group-section")).toBe(true);
      expect(hidden("camera-groups-section")).toBe(false);
    });

    it("shows the dial's section while any gesture is Auto Group on/off, and hides it otherwise", () => {
      expect(hidden("dial-auto-group-section")).toBe(true);

      choose('sdpi-select[setting="dial.pressAction"]', "auto-group", "change");
      expect(hidden("dial-auto-group-section")).toBe(false);

      choose('sdpi-select[setting="dial.longTouchAction"]', "auto-group", "input");
      choose('sdpi-select[setting="dial.pressAction"]', "focus-my-car", "change");
      expect(hidden("dial-auto-group-section")).toBe(false);

      choose('sdpi-select[setting="dial.longTouchAction"]', "none", "change");
      expect(hidden("dial-auto-group-section")).toBe(true);
    });

    it("catches a gesture sdpi set from stored settings on the next poll", () => {
      choose('sdpi-select[setting="dial.tapAction"]', "auto-group");
      expect(hidden("dial-auto-group-section")).toBe(true);

      runPolls();
      expect(hidden("dial-auto-group-section")).toBe(false);
    });

    it("watches only the gesture slots the build compiled (a knob has Press alone)", async () => {
      dom.document.body.innerHTML = "";
      perKey.clear();
      global.clear();
      polls = [];
      const knobSkeleton = SKELETON.replace(
        /<sdpi-select setting="dial\.(longPress|tap|longTouch)Action"><\/sdpi-select>/g,
        "",
      );

      expect(knobSkeleton).not.toContain("dial.tapAction");

      dom.document.body.innerHTML = knobSkeleton;
      new Function(script)();
      await new Promise((resolve) => setTimeout(resolve, 0));

      choose('sdpi-select[setting="dial.pressAction"]', "auto-group", "change");
      expect(hidden("dial-auto-group-section")).toBe(false);
    });
  });
});

describe("the compiled Camera Controls PI per host (#1656)", () => {
  const outputs = new Map<boolean, string>();

  /** Compiles every action template the way a plugin build does, and keeps camera-focus's page. */
  async function compile(dialExtendedGestures: boolean): Promise<string> {
    const dir = mkdtempSync(join(tmpdir(), "camera-focus-pi-"));

    // The cleanup covers the plugin setup and the generation too: a build that
    // throws after writing some pages leaves no temp folder behind.
    try {
      const plugin = piTemplatePlugin({
        templatesDir: join(import.meta.dirname, ".."),
        outputDir: dir,
        partialsDir,
        version: "0.0.0-test",
        platformFeatures: { features: { dialExtendedGestures } },
      });
      const context = {
        addWatchFile: vi.fn(),
        warn: vi.fn(),
        info: vi.fn(),
        error: (message: string) => {
          throw new Error(message);
        },
      };

      await (plugin.generateBundle as (this: unknown) => unknown).call(context);

      return readFileSync(join(dir, "camera-focus.html"), "utf-8");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  /** Each dial gesture select of a compiled page, by setting, with its option values. */
  function gestures(html: string): Map<string, string[]> {
    const pattern = /<sdpi-select\b[^>]*\bsetting="(dial\.\w+Action)"[^>]*>([\s\S]*?)<\/sdpi-select>/g;

    return new Map(
      [...html.matchAll(pattern)].map((m) => [
        m[1],
        [...m[2].matchAll(/<option\b[^>]*\bvalue="([^"]+)"/g)].map((o) => o[1]),
      ]),
    );
  }

  beforeAll(async () => {
    outputs.set(true, await compile(true));
    outputs.set(false, await compile(false));
  }, 60_000);

  it("offers Auto Group on/off on every press slot of a Stream Deck+ dial", () => {
    const slots = gestures(outputs.get(true) ?? "");

    expect([...slots.keys()]).toEqual([
      "dial.pressAction",
      "dial.longPressAction",
      "dial.tapAction",
      "dial.longTouchAction",
    ]);

    for (const [setting, values] of slots) expect(values, setting).toContain("auto-group");
  });

  it("offers it on Press alone on a Mirabox knob, with the dial's list beside it", () => {
    const html = outputs.get(false) ?? "";
    const slots = gestures(html);

    expect([...slots.keys()]).toEqual(["dial.pressAction"]);
    expect(slots.get("dial.pressAction")).toContain("auto-group");
    expect(html).toContain('id="dial-auto-group-section"');
    expect(html).toContain('setting="dial.autoGroupPick"');
  });

  it("offers the keypad mode on both hosts", () => {
    for (const html of outputs.values()) {
      expect(html).toContain('<option value="auto-group">Auto Group on Car Change</option>');
    }
  });
});

// A new Camera Controls dial starts on Cycle Camera (#1806, spec decision 5):
// a dial that stores no Mode shows the one the plugin resolves, as the dial
// Mode select's default, which the script sets from the settings it receives.
describe("camera-focus PI dial Mode default (#1806)", () => {
  /** The PI's copy of the action's judgement, read out of the template and run. */
  const block = script.match(/\/\/ --- the dial default: [\s\S]*?\/\/ --- end of the dial default ---/)?.[0] ?? "";
  const piCopy = new Function(
    `${block}\nreturn { CAMERA_DIAL_DEFAULT_SINCE, DIAL_MODES, defaultDialMode, storedDialMode, reportedDialMode, drawnDialDefault, drawnDialMode };`,
  )() as {
    CAMERA_DIAL_DEFAULT_SINCE: string;
    DIAL_MODES: string[];
    defaultDialMode(settings: unknown): string;
    storedDialMode(settings: unknown): string | undefined;
    reportedDialMode(values: unknown): string | undefined;
    drawnDialDefault(settings: unknown, remembered?: string, reported?: unknown): string;
    drawnDialMode(value: unknown, defaultValue: string): string;
  };

  describe("the Mode the select draws for its value (#1864)", () => {
    it.each([
      ["a Mode it has an option for", "driving", "driving"],
      ["nothing", "", "camera"],
      ["the legacy car", "car", "camera"],
      ["a Mode from a newer build", "future-mode", "camera"],
      ["no value at all", undefined, "camera"],
    ])("draws %s (%s) as %s", (_name, value, expected) => {
      expect(piCopy.drawnDialMode(value, "camera")).toBe(expected);
    });
  });

  it("keeps the action's threshold", () => {
    expect(piCopy.CAMERA_DIAL_DEFAULT_SINCE).toBe(CAMERA_DIAL_DEFAULT_SINCE);
  });

  it("keeps the action's dial Modes", () => {
    expect(piCopy.DIAL_MODES).toEqual([...DIAL_MODES]);
  });

  it.each([
    ["no settings", undefined],
    ["no dial", { addedWithVersion: "3.10.0" }],
    ["no Mode", { dial: { reverseRotation: true } }],
    ["an empty Mode", { dial: { mode: "" } }],
    ["a known Mode", { dial: { mode: "track-order" } }],
    ["the legacy car", { dial: { mode: "car" } }],
    ["a Mode this build does not know", { dial: { mode: "future-mode" } }],
    ["a dial that is not an object", { dial: "camera" }],
    ["a Mode that is not a string", { dial: { mode: 3 } }],
  ])("reads the stored Mode of %s as the action does", (_case, settings) => {
    expect(piCopy.storedDialMode(settings)).toBe(storedDialMode(settings));
  });

  it.each([
    ["nothing stored", {}],
    ["no settings", undefined],
    ["the release's stamp", { addedWithVersion: "3.10.0" }],
    ["a later stamp", { addedWithVersion: "3.10.1", dial: { reverseRotation: true } }],
    ["a later minor", { addedWithVersion: "3.11.0" }],
    ["a later major", { addedWithVersion: "4.0.0" }],
    ["a later release's pre-release", { addedWithVersion: "3.11.0-dev.1" }],
    ["build metadata", { addedWithVersion: "3.10.0+build.7" }],
    ["an earlier patch", { addedWithVersion: "3.9.9" }],
    ["an earlier major with a larger minor", { addedWithVersion: "2.40.0" }],
    ["the release's own pre-release", { addedWithVersion: "3.10.0-dev.1" }],
    ["its release candidate", { addedWithVersion: "3.10.0-rc.2" }],
    ["no stamp beside other keys", { dial: { reverseRotation: true } }],
    ["an empty stamp beside other keys", { addedWithVersion: "", title: "x" }],
    ["a stamp that is not a version", { addedWithVersion: "soon" }],
    ["a partial version", { addedWithVersion: "3.10" }],
    ["a stamp that is not a string", { addedWithVersion: 310 }],
    ["a numeric pre-release identifier with a leading zero", { addedWithVersion: "3.11.0-01" }],
    ["a numeric pre-release identifier", { addedWithVersion: "3.11.0-1" }],
    ["an alphanumeric pre-release identifier led by zeros", { addedWithVersion: "3.11.0-00a" }],
    ["an empty pre-release identifier", { addedWithVersion: "3.11.0-a..b" }],
    ["an empty pre-release", { addedWithVersion: "3.11.0-" }],
    ["empty build metadata", { addedWithVersion: "3.11.0+" }],
    ["build metadata led by a zero", { addedWithVersion: "3.11.0+01" }],
    ["a v prefix", { addedWithVersion: "v3.11.0" }],
    ["an = prefix", { addedWithVersion: "=3.11.0" }],
    ["surrounding whitespace", { addedWithVersion: " 3.11.0 " }],
    ["a number past the safe integers", { addedWithVersion: "99999999999999999999.0.0" }],
  ])("judges %s as the action does", (_case, settings) => {
    expect(piCopy.defaultDialMode(settings)).toBe(defaultDialMode(settings));
  });

  // The Mode the plugin reports through irdEffectiveSettings (#1864, decision 7).
  describe("the reported Mode", () => {
    it.each([
      ["a known Mode", { "dial.mode": "track-order" }, "track-order"],
      ["another known Mode", { "dial.mode": "sub-camera" }, "sub-camera"],
      ["a key's empty report", {}, undefined],
      ["a Mode this build does not know", { "dial.mode": "future-mode" }, undefined],
      ["the legacy car", { "dial.mode": "car" }, undefined],
      ["a Mode that is not a string", { "dial.mode": 3 }, undefined],
      ["no values", null, undefined],
      ["values that are a list", ["camera"], undefined],
    ])("reads %s", (_case, values, expected) => {
      expect(piCopy.reportedDialMode(values)).toBe(expected);
    });
  });

  describe("drawnDialDefault's precedence (#1864, decision 7)", () => {
    const STAMPED = { addedWithVersion: "3.10.0" };

    it("draws the reported Mode over the version stamp's default", () => {
      expect(piCopy.drawnDialDefault(STAMPED, undefined, "car-number")).toBe("car-number");
      expect(piCopy.drawnDialDefault({ addedWithVersion: "3.9.0" }, undefined, "camera")).toBe("camera");
    });

    it("draws the reported Mode over the legacy car", () => {
      expect(piCopy.drawnDialDefault({ ...STAMPED, dial: { mode: "car" } }, undefined, "track-order")).toBe(
        "track-order",
      );
    });

    it("draws the reported Mode over the PI's remembered Mode", () => {
      expect(piCopy.drawnDialDefault(STAMPED, "driving", "race-position")).toBe("race-position");
    });

    it("draws the reported Mode for a Mode from a newer build", () => {
      expect(piCopy.drawnDialDefault({ ...STAMPED, dial: { mode: "future-mode" } }, undefined, "car-number")).toBe(
        "car-number",
      );
    });

    it("draws the reported Mode before any settings are known", () => {
      expect(piCopy.drawnDialDefault(undefined, undefined, "driving")).toBe("driving");
    });

    it.each([
      ["a Mode it does not know", "future-mode"],
      ["the legacy car", "car"],
      ["no Mode", undefined],
      ["a number", 3],
    ])("ignores a report of %s, keeping the PI's own reading", (_case, reported) => {
      expect(piCopy.drawnDialDefault({ ...STAMPED, dial: { mode: "car" } }, undefined, reported)).toBe("car-number");
      expect(piCopy.drawnDialDefault(STAMPED, "driving", reported)).toBe("driving");
      expect(piCopy.drawnDialDefault(STAMPED, undefined, reported)).toBe("camera");
    });
  });

  describe("on the page", () => {
    /** The page the script runs over: the shared skeleton, both Mode selects with their template defaults. */
    const PAGE = SKELETON.replace(
      '<sdpi-select id="dial-mode-select" setting="dial.mode"></sdpi-select>',
      '<sdpi-select id="dial-mode-select" setting="dial.mode" default="car-number"></sdpi-select>' +
        '<div id="dial-camera-groups-section" class="hidden"></div>',
    ).replace(
      '<sdpi-select id="target-select" setting="target"></sdpi-select>',
      '<sdpi-select id="target-select" setting="target" default="change-camera"></sdpi-select>' +
        '<div id="camera-group-item" class="hidden"></div>',
    );

    let pushSettings: ((ev: unknown) => void)[];

    /** What the script handed `irdPoll`, run by `poll()`. */
    let polls: (() => void)[];
    const poll = () => {
      for (const fn of polls) fn();
    };

    /** Every way the page could write settings: the hooks' setters and the client's own. */
    let writes: ReturnType<typeof vi.fn>[];

    /** The callbacks the script handed `irdEffectiveSettings` (#1864). */
    let listeners: ((values: unknown) => void)[];

    /** The plugin's answer or a later push, as `irdEffectiveSettings` delivers it. */
    const report = (values: unknown) => {
      for (const listener of listeners) listener(values);
    };

    /**
     * Runs the script with the settings the PI connected with, and a client that
     * pushes later ones. `withEffectiveSettings: false` leaves out the
     * `irdEffectiveSettings` helper, as a pi-components bundle from before #1864
     * would.
     */
    async function open(connected: unknown, withClient = true, withEffectiveSettings = true): Promise<void> {
      // A promise stands for settings the connection hands over only once it resolves.
      pushSettings = [];
      polls = [];
      writes = [];
      listeners = [];

      if (withEffectiveSettings) {
        dom.window.irdEffectiveSettings = (onValues: (values: unknown) => void) => {
          listeners.push(onValues);

          return () => {};
        };
      } else {
        delete dom.window.irdEffectiveSettings;
      }

      const writer = () => {
        const write = vi.fn();

        writes.push(write);

        return write;
      };
      const client = {
        getConnectionInfo: async () => ({ actionInfo: { payload: { settings: await connected } } }),
        didReceiveSettings: { subscribe: (fn: (ev: unknown) => void) => pushSettings.push(fn) },
        setSettings: writer(),
        setGlobalSettings: writer(),
      };

      Object.assign(dom.window, {
        SDPIComponents: {
          useSettings: () => [async () => "", writer()],
          useGlobalSettings: () => [async () => "", writer()],
          ...(withClient ? { streamDeckClient: client } : {}),
        },
        irdCameraGroups: CAMERA_GROUP_HELPERS,
        irdPoll: (fn: () => void) => polls.push(fn),
        irdDigitsOnly: () => {},
        irdHideMovedOptions: () => {},
        irdResolveController: async () => "Encoder",
        irdApplyDialView: () => {},
      });

      dom.document.body.innerHTML = PAGE;
      new Function(script)();
      await vi.waitFor(() =>
        expect(dom.document.getElementById("dial-camera-groups-grid")?.children.length).toBeGreaterThan(0),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    const modeSelect = () =>
      dom.document.getElementById("dial-mode-select") as unknown as {
        value?: string;
        getAttribute(name: string): string | null;
      };
    const groupsShown = () => !dom.document.getElementById("dial-camera-groups-section")?.classList.contains("hidden");
    const targetSelect = () =>
      dom.document.getElementById("target-select") as unknown as {
        value?: string;
        getAttribute(name: string): string | null;
      };
    /** Change Camera's group picker: shown only while the key's Mode shows Change Camera. */
    const changeCameraShown = () => !dom.document.getElementById("camera-group-item")?.classList.contains("hidden");

    beforeAll(() => {
      if (!dom.customElements.get("sdpi-select")) {
        dom.customElements.define("sdpi-select", class extends dom.HTMLElement {});
      }
    });

    it("shows Cycle Camera for a dial placed just now, with its camera groups", async () => {
      await open({});

      expect(modeSelect().getAttribute("default")).toBe("camera");
      expect(groupsShown()).toBe(true);
    });

    it("keeps Cycle by Car # for a dial stamped before the release", async () => {
      await open({ addedWithVersion: "3.9.0" });

      expect(modeSelect().getAttribute("default")).toBe("car-number");
      expect(groupsShown()).toBe(false);
    });

    it("follows the settings as they arrive", async () => {
      await open({ addedWithVersion: "3.9.0" });

      for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.10.0" } } });

      expect(modeSelect().getAttribute("default")).toBe("camera");

      for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.10.0-dev.1" } } });

      expect(modeSelect().getAttribute("default")).toBe("car-number");
    });

    it("draws Cycle by Car # for a dial storing the legacy car, even with a stamp from the release on", async () => {
      await open({ addedWithVersion: "3.10.0", dial: { mode: "car" } });

      expect(modeSelect().getAttribute("default")).toBe("car-number");
      expect(groupsShown()).toBe(false);
      // Only the default is drawn: the select's value and the settings stay as they are.
      expect(modeSelect().value).toBeUndefined();

      for (const write of writes) expect(write).not.toHaveBeenCalled();
    });

    it("draws Cycle by Car # for a legacy car pushed after the PI opened", async () => {
      await open({ addedWithVersion: "3.10.0" });

      expect(modeSelect().getAttribute("default")).toBe("camera");

      for (const push of pushSettings)
        push({ payload: { settings: { addedWithVersion: "3.10.0", dial: { mode: "car" } } } });

      expect(modeSelect().getAttribute("default")).toBe("car-number");

      for (const write of writes) expect(write).not.toHaveBeenCalled();
    });

    it("leaves a dial storing car-number to its option, and writes nothing", async () => {
      await open({ addedWithVersion: "3.10.0", dial: { mode: "car-number" } });

      // The stored value has its own option, so the stamp's default is never what shows.
      expect(modeSelect().getAttribute("default")).toBe("camera");

      // As sdpi holds it once the stored value is loaded: a push leaves it alone.
      modeSelect().value = "car-number";

      for (const push of pushSettings) {
        push({ payload: { settings: { addedWithVersion: "3.10.0", dial: { mode: "car-number" } } } });
      }

      expect(modeSelect().value).toBe("car-number");
      expect(modeSelect().getAttribute("default")).toBe("camera");

      for (const write of writes) expect(write).not.toHaveBeenCalled();
    });

    it("leaves the template's default where the PI has no settings client", async () => {
      await open({}, false);

      expect(modeSelect().getAttribute("default")).toBe("car-number");
      expect(targetSelect().getAttribute("default")).toBe("change-camera");
    });

    describe("a push that drops dial.mode (#1806 review)", () => {
      it("shows the Mode the dial last stored, not an old stamp's Cycle by Car #, on the poll", async () => {
        await open({ addedWithVersion: "3.9.0", dial: { mode: "camera" } });

        // As sdpi holds the stored value once loaded: Cycle Camera, its groups shown.
        modeSelect().value = "camera";
        poll();
        expect(groupsShown()).toBe(true);

        // A push that drops the Mode: sdpi empties the value. The plugin keeps
        // running Cycle Camera, so the default drawn is Cycle Camera.
        modeSelect().value = "";

        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.9.0" } } });

        poll();

        expect(modeSelect().getAttribute("default")).toBe("camera");
        expect(groupsShown()).toBe(true);

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });

      it("shows Track Order, not a new stamp's Cycle Camera, for a dial that stored it", async () => {
        await open({ addedWithVersion: "3.10.0", dial: { mode: "track-order" } });

        modeSelect().value = "track-order";
        poll();
        expect(groupsShown()).toBe(false);

        modeSelect().value = "";

        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.10.0" } } });

        poll();

        expect(modeSelect().getAttribute("default")).toBe("track-order");
        expect(groupsShown()).toBe(false);

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });

      it("remembers a Mode a push stored after the PI opened", async () => {
        await open({ addedWithVersion: "3.10.0" });

        expect(modeSelect().getAttribute("default")).toBe("camera");

        for (const push of pushSettings)
          push({ payload: { settings: { addedWithVersion: "3.10.0", dial: { mode: "driving" } } } });

        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.10.0" } } });

        expect(modeSelect().getAttribute("default")).toBe("driving");
      });

      it("remembers the Mode the user picked in this PI, which sdpi saves with no push back", async () => {
        await open({ addedWithVersion: "3.9.0" });

        modeSelect().value = "driving";
        dom.document.getElementById("dial-mode-select")?.dispatchEvent(new dom.Event("change"));
        modeSelect().value = "";

        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.9.0" } } });

        expect(modeSelect().getAttribute("default")).toBe("driving");

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });

      it("keeps the stamp's default for a dial the PI has never seen store a Mode it knows", async () => {
        await open({ addedWithVersion: "3.9.0", dial: { mode: "future-mode" } });

        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.9.0" } } });

        expect(modeSelect().getAttribute("default")).toBe("car-number");
      });

      it("ignores the settings the PI opened with when they resolve after a push", async () => {
        let resolveConnected: (settings: unknown) => void = () => {};
        const connected = new Promise((resolve) => {
          resolveConnected = resolve;
        });

        await open(connected);

        for (const push of pushSettings)
          push({ payload: { settings: { addedWithVersion: "3.10.0", dial: { mode: "track-order" } } } });

        resolveConnected({ addedWithVersion: "3.9.0", dial: { mode: "camera" } });
        await new Promise((resolve) => setTimeout(resolve, 0));

        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.10.0" } } });

        expect(modeSelect().getAttribute("default")).toBe("track-order");
      });
    });

    describe("the Mode the plugin reports (#1864, decision 7)", () => {
      it("listens once, and draws the reported Mode over the version stamp's default", async () => {
        await open({ addedWithVersion: "3.10.0" });

        expect(listeners).toHaveLength(1);
        expect(modeSelect().getAttribute("default")).toBe("camera");

        report({ "dial.mode": "car-number" });

        expect(modeSelect().getAttribute("default")).toBe("car-number");
        expect(groupsShown()).toBe(false);
        // Only the default is drawn: the select's value and the settings stay as they are.
        expect(modeSelect().value).toBeUndefined();

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });

      it("draws the reported Mode over the legacy car", async () => {
        await open({ addedWithVersion: "3.10.0", dial: { mode: "car" } });

        expect(modeSelect().getAttribute("default")).toBe("car-number");

        report({ "dial.mode": "track-order" });

        expect(modeSelect().getAttribute("default")).toBe("track-order");
      });

      it("draws the reported Mode over the Mode the PI remembers, and keeps it across later settings", async () => {
        await open({ addedWithVersion: "3.10.0", dial: { mode: "camera" } });

        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.10.0" } } });

        expect(modeSelect().getAttribute("default")).toBe("camera");

        report({ "dial.mode": "driving" });

        expect(modeSelect().getAttribute("default")).toBe("driving");

        // A settings event that again drops the Mode keeps the latest report.
        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.9.0" } } });

        expect(modeSelect().getAttribute("default")).toBe("driving");

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });

      it("draws the reported Mode for a dial storing a Mode from a newer build", async () => {
        await open({ addedWithVersion: "3.10.0", dial: { mode: "future-mode" } });

        expect(modeSelect().getAttribute("default")).toBe("camera");

        report({ "dial.mode": "car-number" });

        expect(modeSelect().getAttribute("default")).toBe("car-number");
        expect(groupsShown()).toBe(false);
      });

      it("shows the camera groups when a dial storing a newer build's Mode reports Cycle Camera", async () => {
        await open({ addedWithVersion: "3.9.0", dial: { mode: "future-mode" } });

        // sdpi keeps the stored value it has no option for as the select's value.
        modeSelect().value = "future-mode";
        poll();

        expect(modeSelect().getAttribute("default")).toBe("car-number");
        expect(groupsShown()).toBe(false);

        report({ "dial.mode": "camera" });

        expect(modeSelect().getAttribute("default")).toBe("camera");
        expect(groupsShown()).toBe(true);

        // The poll reads the drawn Mode too, so it does not hide them again.
        poll();

        expect(groupsShown()).toBe(true);
      });

      it("leaves a stored Mode the select has an option for to its value", async () => {
        await open({ addedWithVersion: "3.10.0", dial: { mode: "track-order" } });

        // As sdpi holds the stored value once loaded.
        modeSelect().value = "track-order";
        poll();

        report({ "dial.mode": "camera" });
        poll();

        expect(modeSelect().value).toBe("track-order");
        // What shows is the value, so Cycle Camera's groups stay hidden.
        expect(groupsShown()).toBe(false);

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });

      it("draws a report that arrives before the settings, and keeps it once they do", async () => {
        let resolveConnected: (settings: unknown) => void = () => {};
        const connected = new Promise((resolve) => {
          resolveConnected = resolve;
        });

        await open(connected);

        report({ "dial.mode": "race-position" });

        expect(modeSelect().getAttribute("default")).toBe("race-position");
        // The key's default is left to the settings, which have not arrived.
        expect(targetSelect().getAttribute("default")).toBe("change-camera");

        resolveConnected({ addedWithVersion: "3.10.0" });
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(modeSelect().getAttribute("default")).toBe("race-position");

        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.10.0" } } });

        expect(modeSelect().getAttribute("default")).toBe("race-position");
      });

      it("follows each later push of the reported Mode", async () => {
        await open({ addedWithVersion: "3.10.0" });

        report({ "dial.mode": "track-order" });
        report({ "dial.mode": "camera" });

        expect(modeSelect().getAttribute("default")).toBe("camera");
        expect(groupsShown()).toBe(true);
      });

      it("ignores a report that names no Mode this build knows", async () => {
        await open({ addedWithVersion: "3.10.0", dial: { mode: "car" } });

        report({});
        report({ "dial.mode": "future-mode" });
        report({ "dial.mode": 3 });

        expect(modeSelect().getAttribute("default")).toBe("car-number");

        // After a valid report, an invalid one leaves it standing.
        report({ "dial.mode": "driving" });
        report({ "dial.mode": "future-mode" });

        expect(modeSelect().getAttribute("default")).toBe("driving");
      });

      it("draws as before where the page has no irdEffectiveSettings", async () => {
        await open({ addedWithVersion: "3.10.0" }, true, false);

        expect(listeners).toHaveLength(0);
        expect(modeSelect().getAttribute("default")).toBe("camera");

        for (const push of pushSettings)
          push({ payload: { settings: { addedWithVersion: "3.10.0", dial: { mode: "car" } } } });

        expect(modeSelect().getAttribute("default")).toBe("car-number");

        // Settings that drop the Mode draw the one the PI remembers, from the legacy car.
        for (const push of pushSettings) push({ payload: { settings: { addedWithVersion: "3.10.0" } } });

        expect(modeSelect().getAttribute("default")).toBe("car-number");
      });
    });

    it("follows a push that drops the key's target on the poll: Change Camera shows (#1806)", async () => {
      await open({ target: "cycle-camera" });

      targetSelect().value = "cycle-camera";
      poll();
      expect(changeCameraShown()).toBe(false);

      targetSelect().value = "";

      for (const push of pushSettings) push({ payload: { settings: {} } });

      poll();

      expect(changeCameraShown()).toBe(true);
    });

    describe("a key storing the legacy focus-on-exiting (#1806)", () => {
      it("draws Focus on Most Exciting as the key's default, and writes nothing", async () => {
        await open({ target: "focus-on-exiting" });

        expect(targetSelect().getAttribute("default")).toBe("focus-on-most-exciting");
        // Only the default is drawn: the select's value and the settings stay as they are.
        expect(targetSelect().value).toBeUndefined();
        expect(changeCameraShown()).toBe(false);

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });

      it("goes back to Change Camera once the plugin's rewrite arrives", async () => {
        await open({ target: "focus-on-exiting" });

        for (const push of pushSettings) push({ payload: { settings: { target: "focus-on-most-exciting" } } });

        expect(targetSelect().getAttribute("default")).toBe("change-camera");

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });

      it("draws it for a legacy value pushed after the PI opened", async () => {
        await open({ target: "change-camera" });

        expect(targetSelect().getAttribute("default")).toBe("change-camera");

        for (const push of pushSettings) push({ payload: { settings: { target: "focus-on-exiting" } } });

        expect(targetSelect().getAttribute("default")).toBe("focus-on-most-exciting");

        for (const write of writes) expect(write).not.toHaveBeenCalled();
      });
    });
  });
});
