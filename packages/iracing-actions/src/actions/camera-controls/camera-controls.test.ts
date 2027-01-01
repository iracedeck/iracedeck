import { requestProfileSwitch } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import type { SimIntent } from "@iracedeck/sim-contract";
import { createFakeCommander, type FakeCommander } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetSelectIntents, getSelectIntent } from "../../shared/car-select-intent.js";
import { eventOf, keyContext, lastImage, type TestContext, textsOf } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { type HostSettings, OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { type AutoGroupSim, createAutoGroupSim } from "./auto-group-sim.test-support.js";
import { _resetAutoGroup, autoGroupOwner } from "./auto-group.js";
import { CameraControls } from "./camera-controls.js";
import { DEFAULT_ENABLED_GROUPS } from "./camera-groups.js";

// What every key draws and sends to iRacing is held to a recording of the old action in
// `moved-actions.replay.test.ts`; which image a key has of the sim is `camera-controls-key.test.ts`'s,
// the dial's own `camera-dial-surface.test.ts`'s and `camera-dial-mode.test.ts`'s.

const sim = vi.hoisted(() => ({ controller: undefined as unknown, setState: undefined as unknown }));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getController: () => sim.controller,
  getCommands: () => ({ camera: { setState: sim.setState } }),
}));

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  requestProfileSwitch: vi.fn(async () => true),
}));

const VERSION = "3.14.0";
/** The type of a Stream Deck XL, whose bundled profiles have one selector grid. */
const XL = 2;
const GRIDS = [{ name: "iRaceDeck Car Selector XL", label: "iRaceDeck Car Selector" }];

let deck: NeutralDeck;
let commander: FakeCommander;
let controller: AutoGroupSim;
let action: CameraControls;

beforeEach(async () => {
  vi.mocked(requestProfileSwitch).mockClear();
  _resetSelectIntents();
  _resetAutoGroup();
  controller = createAutoGroupSim();
  sim.controller = controller;
  sim.setState = vi.fn(() => true);
  commander = createFakeCommander();
  deck = await NeutralDeck.start({ commander, version: VERSION });
  action = new CameraControls(silentLogger);
});

afterEach(() => {
  action._dispose();
  _resetAutoGroup();
  deck.stop();
});

/** A key of an XL; stamped already, so that it is no new one. */
function xlKey(id = "key") {
  return { ...keyContext(id), deviceId: "dev-1", deviceType: XL };
}

const stamped = (settings: Record<string, unknown>) => ({ addedWithVersion: VERSION, ...settings });

async function appear(settings: Record<string, unknown>, id = "key"): Promise<TestContext> {
  const key = xlKey(id);

  await action.onWillAppear(eventOf(key, stamped(settings)));

  return key;
}

const press = (key: TestContext, settings: Record<string, unknown>) =>
  action.onKeyDown(eventOf(key, stamped(settings)));

describe("a press", () => {
  it.each<[string, Record<string, unknown>, SimIntent, unknown]>([
    ["Change Camera", { target: "change-camera", cameraGroup: 9 }, "camera.group", "Cockpit"],
    [
      "Change Camera to a group of the track's own",
      { target: "change-camera", cameraGroupName: " My Drone " },
      "camera.group",
      "My Drone",
    ],
    [
      "Cycle Camera",
      { target: "cycle-camera", cameraGroupSubset: { groups: { TV1: true, Drone: true } } },
      "camera.nextGroup",
      ["TV1", "Drone"],
    ],
    [
      "Cycle Camera the other way, with nothing ticked",
      { target: "cycle-camera", direction: "previous" },
      "camera.previousGroup",
      DEFAULT_ENABLED_GROUPS,
    ],
    ["Switch by Position", { target: "switch-by-position", position: "7" }, "camera.position", 7],
    ["Switch by Car Number", { target: "switch-by-car-number", carNumber: "007" }, "camera.carNumber", "007"],
    ["Focus Your Car", { target: "focus-your-car" }, "camera.myCar", undefined],
    ["Cycle by Car #", { target: "cycle-car", direction: "previous" }, "camera.previousCarNumber", undefined],
  ])("of %s asks for it, with what goes with it", async (_name, settings, intent, value) => {
    const key = await appear(settings);

    await press(key, settings);

    expect(commander.sent).toHaveLength(1);
    expect(commander.sent[0]).toMatchObject({ intent, origin: { contextId: "key" } });
    expect(commander.sent[0].value).toEqual(value);
  });

  it("is wanted for as long as its key is on the deck (#1428)", async () => {
    const key = await appear({ target: "focus-your-car" });

    await press(key, { target: "focus-your-car" });
    expect(commander.sent[0].isStillWanted?.()).toBe(true);

    await action.onWillDisappear(eventOf(key));
    expect(commander.sent[0].isStillWanted?.()).toBe(false);
  });

  it("of Set Camera State goes out at once, in iRacing's own flags", async () => {
    const settings = { target: "set-camera-state", cameraState: "8" };

    await press(await appear(settings), settings);

    expect(sim.setState).toHaveBeenCalledExactlyOnceWith(8);
    expect(commander.sent).toEqual([]);
  });
});

describe("Focus Car, pick from grid (#790)", () => {
  const PICK = { target: "focus-select-car", focusSelectorProfile: "iRaceDeck Car Selector" };

  it("opens the Car Selector and asks the sim for nothing", async () => {
    await press(await appear(PICK), PICK);

    expect(getSelectIntent("dev-1")).toEqual({ action: "focus-camera" });
    expect(requestProfileSwitch).toHaveBeenCalledExactlyOnceWith("dev-1", GRIDS[0].name, 0);
    expect(commander.sent).toEqual([]);
  });

  it("lists the device's selector grids, and never rewrites the one the user picked (#1840)", async () => {
    // From before #1840, when every bundled profile was listed.
    const stored = {
      ...PICK,
      focusSelectorProfile: "iRaceDeck Replay XL",
      _deviceProfiles: [{ name: "iRaceDeck Replay XL", label: "iRaceDeck Replay" }, ...GRIDS],
    };
    const key = await appear(stored);
    const listed = stamped({ ...stored, _deviceProfiles: GRIDS });

    expect(key.setSettings.mock.calls).toEqual([[listed]]);

    await action.onDidReceiveSettings(eventOf(key, listed));
    expect(key.setSettings).toHaveBeenCalledOnce();
  });

  it("lists none for any other mode", async () => {
    expect((await appear({ target: "focus-your-car" })).setSettings).not.toHaveBeenCalled();
  });

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ])("over a host whose writes %s", (_case, holdSends) => {
    const hostOf = () => {
      const host = new OrderedActionHost(action, { holdSends });

      Object.assign(host.context, { deviceType: XL });

      return host;
    };

    it("a new key gets its stamp and then its list (#1761)", async () => {
      const host = hostOf();

      host.appear(PICK);
      await host.drain();

      expect(host.sent).toEqual([stamped(PICK), stamped({ ...PICK, _deviceProfiles: GRIDS })]);
      host.expectNoHandlerErrors();
    });

    it("a mode picked meanwhile stays, and gets no list (#1761)", async () => {
      const host = hostOf();
      const moved = { ...PICK, target: "focus-your-car" };

      host.appear(PICK);
      host.piWrite(moved);
      await host.drain();

      expect(host.stored).toEqual(stamped(moved));
      host.expectNoHandlerErrors();
    });
  });
});

describe("a key from before Focus on Exiting had its name (#1928)", () => {
  const OLD = { target: "focus-on-exiting", position: 3 };
  const NEW = { target: "focus-on-most-exciting", position: 3 };

  async function hostAfter(run: (host: OrderedActionHost) => void): Promise<OrderedActionHost> {
    const host = new OrderedActionHost(action);

    run(host);
    await host.drain();
    host.expectNoHandlerErrors();

    return host;
  }

  it("is rewritten once, and keeps its stamp", async () => {
    const host = await hostAfter((each) => each.appear(OLD));

    expect(host.sent).toEqual([stamped(OLD), stamped(NEW)]);
  });

  it("is rewritten when it comes with later settings too", async () => {
    const host = await hostAfter((each) => {
      each.appear(stamped(NEW));
      each.piWrite(stamped(OLD));
    });

    expect(host.sent).toEqual([stamped(NEW)]);
  });

  it.each<[string, HostSettings, HostSettings]>([
    ["keeps another setting changed meanwhile", { ...OLD, position: 9 }, { ...NEW, position: 9 }],
    ["never puts back a mode the user has just picked", { target: "cycle-car" }, { target: "cycle-car" }],
  ])("%s", async (_case, meanwhile, stored) => {
    const host = await hostAfter((each) => {
      each.appear(OLD);
      each.piWrite(meanwhile);
    });

    expect(host.stored).toEqual(stamped(stored));
  });

  it("asks for the same when pressed", async () => {
    await press(await appear(OLD), OLD);

    expect(commander.sent[0].intent).toBe("camera.mostExciting");
  });
});

describe("Auto Group on Car Change (#1656)", () => {
  const AUTO = { target: "auto-group" };

  /** What the bar at the foot of the key says. */
  const stateOf = (key: TestContext) => textsOf(lastImage(key)).find((text) => ["ON", "OFF", "N/A"].includes(text));

  it("goes on and off with its key, which shows it, and switches no camera itself", async () => {
    const key = await appear(AUTO);

    expect(stateOf(key)).toBe("OFF");

    await press(key, AUTO);
    expect(autoGroupOwner()).toBe("key");
    expect(controller.subscribe).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(stateOf(key)).toBe("ON"));

    await press(key, AUTO);
    expect(autoGroupOwner()).toBeNull();
    expect(controller.unsubscribe).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(stateOf(key)).toBe("OFF"));
    expect(commander.sent).toEqual([]);
  });

  it("is handed from key to key, also to one under the action's older id", async () => {
    const other = new CameraControls(silentLogger);
    const first = await appear(AUTO, "first");
    const second = await appear(AUTO, "second");
    const third = xlKey("third");

    await other.onWillAppear(eventOf(third, stamped(AUTO)));
    await press(first, AUTO);
    await press(second, AUTO);
    await vi.waitFor(() => expect([first, second, third].map(stateOf)).toEqual(["OFF", "ON", "OFF"]));

    await other.onKeyDown(eventOf(third, stamped(AUTO)));
    await vi.waitFor(() => expect([first, second, third].map(stateOf)).toEqual(["OFF", "OFF", "ON"]));
    // It never stopped in between.
    expect(controller.subscribe).toHaveBeenCalledOnce();
    expect(controller.unsubscribe).not.toHaveBeenCalled();
    other._dispose();
  });

  it("goes on without its key, which is on again when it is back", async () => {
    const key = await appear(AUTO);

    await press(key, AUTO);
    await action.onWillDisappear(eventOf(key));
    expect(autoGroupOwner()).toBe("key");

    expect(stateOf(await appear(AUTO))).toBe("ON");
  });

  it("stays off, with a warning, when the sim's controller refuses", async () => {
    const warn = vi.fn();
    const own = new CameraControls({ ...silentLogger, warn });
    const key = xlKey();

    controller.subscribe.mockImplementation(() => {
      throw new Error("not connected");
    });
    await own.onWillAppear(eventOf(key, stamped(AUTO)));
    await own.onKeyDown(eventOf(key, stamped(AUTO)));

    expect(autoGroupOwner()).toBeNull();
    expect(warn).toHaveBeenCalledWith("Auto group could not start: not connected");
    expect(stateOf(key)).toBe("OFF");
    own._dispose();
  });

  it("runs with its key's own list and order, and takes an edit of them at once", async () => {
    const debug = vi.fn();
    const own = new CameraControls({ ...silentLogger, debug });
    const key = xlKey();
    const settings = stamped({
      ...AUTO,
      autoGroupSubset: { groups: { Chase: true, Nose: true } },
      autoGroupPick: "random",
    });

    await own.onWillAppear(eventOf(key, settings));
    await own.onKeyDown(eventOf(key, settings));
    expect(debug).toHaveBeenCalledWith("Auto group owner key, pick random, groups: Chase, Nose");

    await own.onDidReceiveSettings(eventOf(key, { ...settings, autoGroupSubset: { groups: { TV2: true } } }));
    expect(debug).toHaveBeenCalledWith("Auto group settings updated: pick random, groups: TV2");
    own._dispose();
  });

  it("stops when its key changes mode, and never for another key's", async () => {
    const owner = await appear(AUTO, "owner");
    const other = await appear(AUTO, "other");

    await press(owner, AUTO);
    await action.onDidReceiveSettings(eventOf(other, stamped({ target: "focus-your-car" })));
    expect(autoGroupOwner()).toBe("owner");

    await action.onDidReceiveSettings(eventOf(owner, stamped({ target: "focus-your-car" })));
    expect(autoGroupOwner()).toBeNull();
  });

  it("is N/A in a session that has none of its groups, while the press still switches it", async () => {
    const key = await appear({ ...AUTO, autoGroupSubset: { groups: { TV1: true } } });

    deck.state({ camera: { groups: ["Nose", "Cockpit"] } });
    await vi.waitFor(() => expect(stateOf(key)).toBe("N/A"));

    await press(key, { ...AUTO, autoGroupSubset: { groups: { TV1: true } } });
    expect(autoGroupOwner()).toBe("key");
    expect(stateOf(key)).toBe("N/A");

    deck.state({ camera: { groups: ["Nose", "TV1"] } });
    await vi.waitFor(() => expect(stateOf(key)).toBe("ON"));
  });
});
