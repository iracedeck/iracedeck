// @vitest-environment jsdom
import type { Deprecation } from "@iracedeck/app-constants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildSettings, noticeParts, settingPaths, WHOLE_ACTION_HEADING } from "./deprecation-notice.js";
import { SETTINGS_WINDOW_FLAG } from "./settings-window-context.js";

/**
 * The registry the component reads. It starts as the real `DEPRECATIONS` in
 * every test; a test that needs rules of its own replaces or extends it.
 */
const registry = vi.hoisted(() => ({ rules: [] as Deprecation[], real: [] as readonly Deprecation[] }));

vi.mock("@iracedeck/app-constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/app-constants")>();

  registry.real = actual.DEPRECATIONS;

  return { ...actual, DEPRECATIONS: registry.rules };
});

const REPLAY_TRANSPORT = "com.iracedeck.sd.core.replay-transport";
const REPLAY_NAVIGATION = "com.iracedeck.sd.core.replay-navigation";
const REPLAY_SPEED = "com.iracedeck.sd.core.replay-speed";
const REPLAY_CONTROL = "com.iracedeck.sd.core.replay-control";
const CAMERA_CYCLE_LEGACY = "com.iracedeck.sd.core.camera-cycle";
const CAMERA_CONTROLS = "com.iracedeck.sd.core.camera-focus";

/** A dial rule of the shape Camera Controls' dial Mode rules take. */
const DIAL_RULE: Deprecation = {
  id: "test-dial-car-number",
  actionUuids: [CAMERA_CONTROLS],
  deprecatedIn: "3.10.0",
  setting: { surface: "dial", paths: ["dial.mode"], unsetValue: "car-number", values: ["car-number", "car"] },
  replacement: {
    actionUuid: REPLAY_CONTROL,
    actionName: "Replay Control",
    choice: { field: "Mode", value: "cars-by-number", label: "Cars by Number" },
  },
};

/** A key rule of the shape Camera Controls' Cycle Car rules take: the Mode, and an `also` on its Direction. */
function cycleRule(direction: string, unsetDirection: string, value: string, label: string): Deprecation {
  return {
    id: `test-cycle-car-${direction}`,
    actionUuids: [CAMERA_CONTROLS],
    deprecatedIn: "3.10.0",
    setting: {
      surface: "key",
      paths: ["target"],
      unsetValue: "change-camera",
      values: ["cycle-car"],
      also: [{ path: "direction", unsetValue: unsetDirection, values: [direction] }],
    },
    replacement: { actionUuid: REPLAY_CONTROL, actionName: "Replay Control", choice: { field: "Mode", value, label } },
  };
}

const CYCLE_NEXT_RULE = cycleRule("next", "next", "next-car-number", "Next Car (Number Order)");
const CYCLE_PREVIOUS_RULE = cycleRule("previous", "next", "prev-car-number", "Previous Car (Number Order)");

interface Host {
  /** The PI's raw stored settings, which the getters read. */
  stored: Record<string, unknown>;
  getterReads: string[];
  setters: ReturnType<typeof vi.fn>[];
  subscriptions: Array<{ path: string; callback: (value: string) => void }>;
  polls: Array<() => void>;
  getConnectionInfo: ReturnType<typeof vi.fn>;
}

function readPath(settings: Record<string, unknown>, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], settings);
}

function installHost(action: string | undefined, controller?: string, stored: Record<string, unknown> = {}): Host {
  const host: Host = {
    stored,
    getterReads: [],
    setters: [],
    subscriptions: [],
    polls: [],
    getConnectionInfo: vi.fn(async () => ({ actionInfo: { action, payload: { controller, settings: stored } } })),
  };
  const useSettings = (path: string, callback: (value: string) => void) => {
    host.subscriptions.push({ path, callback });

    const setter = vi.fn();

    host.setters.push(setter);

    return [
      async () => {
        host.getterReads.push(path);

        return readPath(host.stored, path);
      },
      setter,
    ];
  };
  const useGlobalSettings = vi.fn(() => [async () => "", vi.fn()]);

  (window as unknown as Record<string, unknown>).SDPIComponents = {
    useSettings,
    useGlobalSettings,
    streamDeckClient: { send: vi.fn(), getConnectionInfo: host.getConnectionInfo },
  };
  window.irdPoll = (callback) => {
    host.polls.push(callback);

    return () => {
      host.polls = host.polls.filter((c) => c !== callback);
    };
  };

  return host;
}

/** Let the component's connection lookup and getter reads settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

async function mount(): Promise<HTMLElement> {
  const el = document.createElement("ird-deprecation-notice");

  el.setAttribute("data-auto", "");
  document.body.appendChild(el);
  await settle();

  return el;
}

function tick(host: Host): void {
  for (const poll of host.polls) poll();
}

function banner(el: HTMLElement): HTMLElement | null {
  return el.querySelector(".ird-deprecation-notice");
}

function boldRuns(el: HTMLElement): string[] {
  return [...el.querySelectorAll("strong")].map((s) => s.textContent ?? "");
}

beforeEach(() => {
  registry.rules.splice(0, registry.rules.length, ...registry.real);
  document.body.replaceChildren();
});

afterEach(() => {
  const win = window as unknown as Record<string, unknown>;

  win.SDPIComponents = undefined;
  win.irdPoll = undefined;
  win[SETTINGS_WINDOW_FLAG] = undefined;
});

describe("ird-deprecation-notice", () => {
  it("names the replacement Mode for a deprecated key Mode, in the spec's words", async () => {
    installHost(REPLAY_TRANSPORT, "Keypad", { transport: "stop" });

    const el = await mount();

    expect(banner(el)?.textContent).toBe(
      "This Mode is being replaced. It still works, but will be removed in a future release. Use Replay Control with Mode Stop instead: add a Replay Control key in place of this one, set its Mode to Stop, then remove this key.",
    );
    expect(boldRuns(el)).toEqual(["This Mode is being replaced.", "Replay Control", "Stop"]);
    expect(banner(el)?.getAttribute("role")).toBe("note");
  });

  it("reads an unset Mode as the action's default", async () => {
    installHost(REPLAY_TRANSPORT, "Keypad", {});

    const el = await mount();

    expect(boldRuns(el)).toEqual(["This Mode is being replaced.", "Replay Control", "Play / Pause"]);
  });

  it("renders nothing on a Mode with no replacement", async () => {
    installHost(REPLAY_NAVIGATION, "Keypad", { navigation: "set-play-position" });

    const el = await mount();

    expect(banner(el)).toBeNull();
    expect(el.textContent).toBe("");
  });

  it("renders nothing, subscribes to nothing and polls nothing for an action with no rules", async () => {
    const host = installHost(REPLAY_CONTROL, "Keypad", { mode: "stop" });

    const el = await mount();

    expect(banner(el)).toBeNull();
    expect(host.subscriptions).toEqual([]);
    expect(host.polls).toEqual([]);
  });

  it("renders nothing on the settings window, where it does not even look up the registration", async () => {
    const host = installHost(REPLAY_TRANSPORT, "Keypad", { transport: "stop" });

    (window as unknown as Record<string, unknown>)[SETTINGS_WINDOW_FLAG] = true;

    const el = await mount();

    expect(banner(el)).toBeNull();
    expect(host.getConnectionInfo).not.toHaveBeenCalled();
  });

  it("renders nothing with no sdpi client, and when the registration names no action", async () => {
    let el = await mount();

    expect(banner(el)).toBeNull();

    installHost(undefined, "Keypad", { transport: "stop" });
    el = await mount();
    expect(banner(el)).toBeNull();
  });

  it("follows a Mode changed in this PI through the shared poller", async () => {
    const host = installHost(REPLAY_NAVIGATION, "Keypad", { navigation: "set-play-position" });
    const el = await mount();

    expect(banner(el)).toBeNull();
    expect(host.polls).toHaveLength(1);

    // An sdpi control's save writes the shared object the getters read; no
    // callback fires for the PI's own save.
    host.stored.navigation = "next-lap";
    tick(host);
    await settle();
    expect(boldRuns(el)).toEqual(["This Mode is being replaced.", "Replay Control", "Next Lap"]);

    host.stored.navigation = "erase-tape";
    tick(host);
    await settle();
    expect(banner(el)).toBeNull();
  });

  it("re-reads on didReceiveSettings", async () => {
    const host = installHost(REPLAY_SPEED, "Keypad", { direction: "increase" });
    const el = await mount();

    expect(boldRuns(el)[2]).toBe("Increase Speed (Slow-Mo)");

    host.stored.direction = "decrease";

    for (const { path, callback } of host.subscriptions) callback(String(readPath(host.stored, path)));

    await settle();
    expect(boldRuns(el)[2]).toBe("Decrease Speed (Slow-Mo)");
  });

  it("subscribes to each path the action's rules read, once", async () => {
    const host = installHost(REPLAY_TRANSPORT, "Keypad", {});

    await mount();

    expect(host.subscriptions.map((s) => s.path)).toEqual(["transport"]);
  });

  it("never calls a setter, and reads nothing in response to a DOM event", async () => {
    const host = installHost(REPLAY_TRANSPORT, "Keypad", { transport: "rewind" });
    const el = await mount();
    const reads = host.getterReads.length;

    for (const type of ["change", "input", "click", "valuechange"]) {
      document.dispatchEvent(new Event(type, { bubbles: true }));
      el.dispatchEvent(new Event(type, { bubbles: true }));
    }

    await settle();
    expect(host.getterReads.length).toBe(reads);
    expect(host.setters.length).toBeGreaterThan(0);

    for (const setter of host.setters) expect(setter).not.toHaveBeenCalled();

    tick(host);
    await settle();

    for (const setter of host.setters) expect(setter).not.toHaveBeenCalled();
  });

  it("touches no DOM on a tick that changes nothing", async () => {
    const host = installHost(REPLAY_TRANSPORT, "Keypad", { transport: "stop" });
    const el = await mount();
    const shown = banner(el);

    tick(host);
    await settle();
    expect(banner(el)).toBe(shown);
  });

  it("opens a whole-action rule with the action heading, and needs no settings for it", async () => {
    registry.rules.splice(0, registry.rules.length, ...registry.real.filter((rule) => rule.setting === undefined));

    const host = installHost(CAMERA_CYCLE_LEGACY, "Keypad", { target: "cycle-camera" });
    const el = await mount();

    expect(banner(el)?.textContent).toBe(
      `${WHOLE_ACTION_HEADING} It still works, but will be removed in a future release. Use Camera Controls instead: add a Camera Controls key in place of this one, set it up the same way, then remove this key.`,
    );
    expect(host.subscriptions).toEqual([]);
    expect(host.polls).toEqual([]);
  });

  it("names Replay Control for a Camera Cycle (Legacy) key on a moved car Mode, and the action otherwise", async () => {
    const host = installHost(CAMERA_CYCLE_LEGACY, "Keypad", { target: "cycle-car", direction: "previous" });
    const el = await mount();

    expect(host.subscriptions.map((s) => s.path)).toEqual(["target", "direction"]);
    expect(boldRuns(el)).toEqual(["This Mode is being replaced.", "Replay Control", "Previous Car (Number Order)"]);

    host.stored.target = "cycle-camera";
    tick(host);
    await settle();
    expect(boldRuns(el)).toEqual([WHOLE_ACTION_HEADING, "Camera Controls"]);
  });

  it("follows a Camera Controls key's Direction through the poller", async () => {
    const host = installHost(CAMERA_CONTROLS, "Keypad", { target: "cycle-track-order" });
    const el = await mount();

    expect(boldRuns(el)[2]).toBe("Next Car");

    host.stored.direction = "previous";
    tick(host);
    await settle();
    expect(boldRuns(el)[2]).toBe("Previous Car");

    host.stored.target = "cycle-camera";
    tick(host);
    await settle();
    expect(banner(el)).toBeNull();
  });

  it("names the Replay Control gesture for a Camera Controls dial gesture", async () => {
    const host = installHost(CAMERA_CONTROLS, "Encoder", { dial: { mode: "camera", tapAction: "focus-my-car" } });
    const el = await mount();

    // Every path the action's rules read, the key's among them: the surface
    // decides which rules match, not which paths are read.
    expect(host.subscriptions.map((s) => s.path)).toEqual([
      "target",
      "direction",
      "dial.mode",
      "dial.pressAction",
      "dial.longPressAction",
      "dial.tapAction",
      "dial.longTouchAction",
    ]);
    expect(boldRuns(el)).toEqual(["This Gesture is being replaced.", "Replay Control", "Jump to My Car"]);
  });

  it.each(["Encoder", "Knob"])("reads the dial's paths on an %s controller, and says dial", async (controller) => {
    registry.rules.splice(0, registry.rules.length, DIAL_RULE);

    const host = installHost(CAMERA_CONTROLS, controller, { dial: { mode: "car" } });
    const el = await mount();

    expect(host.subscriptions.map((s) => s.path)).toEqual(["dial.mode"]);
    expect(banner(el)?.textContent).toBe(
      "This Mode is being replaced. It still works, but will be removed in a future release. Use Replay Control with Mode Cars by Number instead: add a Replay Control dial in place of this one, set its Mode to Cars by Number, then remove this dial.",
    );
  });

  it("reads an also condition's path, and follows a change to it through the poller", async () => {
    registry.rules.splice(0, registry.rules.length, CYCLE_NEXT_RULE, CYCLE_PREVIOUS_RULE);

    const host = installHost(CAMERA_CONTROLS, "Keypad", { target: "cycle-car" });
    const el = await mount();

    expect(host.subscriptions.map((s) => s.path)).toEqual(["target", "direction"]);
    // An unset Direction reads as its unsetValue, Next.
    expect(boldRuns(el)[2]).toBe("Next Car (Number Order)");

    host.stored.direction = "previous";
    tick(host);
    await settle();
    expect(boldRuns(el)[2]).toBe("Previous Car (Number Order)");

    // A Direction neither rule accepts: no banner, though the Mode still matches.
    host.stored.direction = "sideways";
    tick(host);
    await settle();
    expect(banner(el)).toBeNull();

    host.stored.target = "change-camera";
    host.stored.direction = "previous";
    tick(host);
    await settle();
    expect(banner(el)).toBeNull();
  });

  it("does not match a dial rule on a key", async () => {
    registry.rules.push(DIAL_RULE);
    installHost(CAMERA_CONTROLS, "Keypad", { dial: { mode: "car-number" } });

    const el = await mount();

    expect(banner(el)).toBeNull();
  });

  it("writes every string as text, never as markup", async () => {
    registry.rules.push({
      ...DIAL_RULE,
      id: "test-markup",
      setting: { surface: "key", paths: ["target"], unsetValue: "x", values: ["x"] },
      replacement: {
        actionUuid: REPLAY_CONTROL,
        actionName: "<img src=x onerror=alert(1)>",
        choice: { field: "Mode", value: "v", label: "<b>Label</b>" },
      },
    });
    installHost(CAMERA_CONTROLS, "Keypad", {});

    const el = await mount();

    expect(el.querySelector("img, b")).toBeNull();
    expect(boldRuns(el)).toEqual(["This Mode is being replaced.", "<img src=x onerror=alert(1)>", "<b>Label</b>"]);
  });
});

describe("settingPaths", () => {
  it("adds each also condition's path after the rule's own, once", () => {
    expect(settingPaths([CYCLE_NEXT_RULE, CYCLE_PREVIOUS_RULE, DIAL_RULE])).toEqual([
      "target",
      "direction",
      "dial.mode",
    ]);
  });

  it("lists each path once, in rule order, and none for a whole-action rule", () => {
    const rules = [
      ...registry.real.filter((r) => r.actionUuids.includes(REPLAY_TRANSPORT)),
      ...registry.real.filter((r) => r.actionUuids.includes(CAMERA_CYCLE_LEGACY) && r.setting === undefined),
      DIAL_RULE,
    ];

    expect(settingPaths(rules)).toEqual(["transport", "dial.mode"]);
  });
});

describe("buildSettings", () => {
  it("writes each value at its dotted path and leaves undefined out", () => {
    expect(
      buildSettings([
        ["transport", "stop"],
        ["dial.mode", "car"],
        ["dial.pressAction", undefined],
        ["missing", undefined],
      ]),
    ).toEqual({ transport: "stop", dial: { mode: "car" } });
  });

  it("keeps a non-string value for the matcher to refuse", () => {
    expect(buildSettings([["dial.mode", 3]])).toEqual({ dial: { mode: 3 } });
  });

  it("never writes through a parent another path read as a non-object", () => {
    expect(
      buildSettings([
        ["dial", "flat"],
        ["dial.mode", "car"],
      ]),
    ).toEqual({ dial: "flat" });
  });
});

describe("noticeParts", () => {
  it("opens a Gesture rule with the Gesture heading", () => {
    const rule: Deprecation = {
      ...DIAL_RULE,
      replacement: {
        ...DIAL_RULE.replacement,
        choice: { field: "Gesture", value: "focus-my-car", label: "Jump to My Car" },
      },
    };

    expect(
      noticeParts(rule, "dial")
        .map((p) => p.text)
        .join(""),
    ).toBe(
      "This Gesture is being replaced. It still works, but will be removed in a future release. Use Replay Control with the gesture Jump to My Car instead: set it on the same gesture slot (Press Action, Long Press, Tap Display or Long Touch) of a Replay Control dial, then set this slot to None. Keep this dial if you use its Mode.",
    );
  });

  it("names the replacement's choice for a whole-action rule that has one", () => {
    const rule: Deprecation = { ...DIAL_RULE, setting: undefined };

    expect(
      noticeParts(rule, "key")
        .map((p) => p.text)
        .join(""),
    ).toBe(
      `${WHOLE_ACTION_HEADING} It still works, but will be removed in a future release. Use Replay Control with Mode Cars by Number instead: add a Replay Control key in place of this one, set its Mode to Cars by Number, then remove this key.`,
    );
  });
});
