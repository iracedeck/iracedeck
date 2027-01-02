import {
  EFFECTIVE_SETTINGS_EVENT,
  EFFECTIVE_SETTINGS_REQUEST_EVENT,
  EFFECTIVE_SETTINGS_VERSION,
} from "@iracedeck/app-constants";
import { silentLogger } from "@iracedeck/logger";
import { createFakeCommander, type FakeCommander } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dialContext, keyContext } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { CameraControls } from "./camera-controls.js";

/**
 * The Mode a dial turns by while its settings store none (#1806), and where it
 * is written and told. How stored settings alone are judged is
 * `camera-dial-default.test.ts`'s.
 */

type Stored = Record<string, unknown>;

/** The release whose new dials start on Cycle Camera. */
const RELEASE = "3.10.0";
const BEFORE = "3.9.2";
/** Stored beside no Mode and no stamp, it makes a dial an old one. */
const REVERSED = { reverseRotation: true };
/** Of a newer build: the whole dial is read as its defaults. */
const UNKNOWN_GESTURE = { longPressAction: "future-gesture" };

/** The Mode a turn went by, from what it asked for. */
const MODE_OF: Record<string, string> = {
  "camera.nextGroup": "camera",
  "camera.previousGroup": "camera",
  "camera.nextCarNumber": "car-number",
  "camera.previousCarNumber": "car-number",
  "camera.nextPosition": "race-position",
  "camera.previousPosition": "race-position",
  "camera.nextCar": "track-order",
  "camera.previousCar": "track-order",
  "camera.nextDrivingCamera": "driving",
  "camera.previousDrivingCamera": "driving",
};

let deck: NeutralDeck;
let commander: FakeCommander;
let action: CameraControls;

async function start(version?: string): Promise<void> {
  commander = createFakeCommander();
  deck = await NeutralDeck.start({ commander, version });
  action = new CameraControls(silentLogger);
}

function stop(): void {
  action._dispose();
  deck.stop();
}

beforeEach(async () => {
  // As a host with no version to stamp keys with, so that only the Mode is written.
  await start();
});

afterEach(stop);

/** A dial on a host that keeps what it is sent, and its events. */
function dialOf(stored: Stored, context = dialContext()) {
  const dial = {
    stored,
    /** Everything the plugin wrote, in order. */
    written: [] as Stored[],
    /** What the settings page was told. */
    told: vi.fn<(payload: unknown) => Promise<void>>(async () => {}),
    appear: (isSuperseded = false) => action.onWillAppear(event({}, isSuperseded)),
    /** The host has these settings now, and says so. */
    receive: (settings: Stored, isSuperseded = false) => {
      dial.stored = settings;

      return action.onDidReceiveSettings(event({}, isSuperseded));
    },
    disappear: () => action.onWillDisappear(event()),
    askSettingsPage: () =>
      action.onSendToPlugin({
        action: context,
        message: { event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: EFFECTIVE_SETTINGS_VERSION },
      } as never),
    /** The Mode a turn goes by. */
    async mode(): Promise<string | undefined> {
      const before = commander.sent.length;

      await action.onDialRotate(event({ ticks: 1, pressed: false }));

      return MODE_OF[commander.sent.slice(before)[0]?.intent];
    },
  };
  const event = (extra: Stored = {}, isSuperseded = false): never =>
    ({
      action: context,
      payload: { settings: dial.stored, ...extra },
      isSuperseded: () => isSuperseded,
      hasAppearanceEnded: () => false,
    }) as never;

  Object.assign(context, { sendToPropertyInspector: dial.told });
  context.setSettings.mockImplementation(async (settings) => {
    dial.written.push(settings as Stored);
    dial.stored = settings as Stored;
  });

  return dial;
}

describe("a dial that stores no Mode", () => {
  it.each<[string, Stored, string]>([
    ["placed just now starts on Cycle Camera", {}, "camera"],
    ["with the release's stamp too", { addedWithVersion: RELEASE }, "camera"],
    ["with a later one, whatever else it stores", { addedWithVersion: "3.11.2", dial: REVERSED }, "camera"],
    ["from before the release keeps Cycle by Car #", { addedWithVersion: BEFORE }, "car-number"],
    ["from a development build of it too", { addedWithVersion: `${RELEASE}-dev.1` }, "car-number"],
    ["with other settings and no stamp too", { dial: REVERSED }, "car-number"],
    ["with a key's settings and no stamp too", { target: "change-camera" }, "car-number"],
  ])("%s, and is given it once", async (_case, stored, mode) => {
    const dial = dialOf(stored);

    await dial.appear();
    await dial.receive(dial.stored);

    expect(dial.written).toEqual([{ ...stored, dial: { ...(stored.dial as Stored | undefined), mode } }]);
    expect(await dial.mode()).toBe(mode);
  });

  it("turns by it also while the host refuses to store it", async () => {
    const context = dialContext();
    const dial = dialOf({}, context);

    context.setSettings.mockRejectedValue(new Error("host refused"));
    await dial.appear();
    // On its own this would be an old dial.
    dial.stored = { addedWithVersion: `${RELEASE}-dev.1` };

    expect(await dial.mode()).toBe("camera");
  });

  it("is judged by what it appeared with, also when newer settings came first (#1761)", async () => {
    const dial = dialOf({});

    await dial.appear(true);
    expect(dial.written).toEqual([]);

    await dial.receive({ dial: REVERSED });

    expect(dial.written).toEqual([{ dial: { ...REVERSED, mode: "camera" } }]);
    expect(await dial.mode()).toBe("camera");
  });

  it("is judged again each time it appears", async () => {
    const dial = dialOf({});

    await dial.appear();
    await dial.disappear();
    dial.stored = { addedWithVersion: BEFORE };
    await dial.appear();

    expect(dial.stored).toEqual({ addedWithVersion: BEFORE, dial: { mode: "car-number" } });
    expect(await dial.mode()).toBe("car-number");
  });
});

describe("a dial that stores a Mode", () => {
  it.each([RELEASE, BEFORE])("keeps it, stamped with %s, and is written nothing", async (addedWithVersion) => {
    for (const mode of ["car-number", "track-order", "camera"]) {
      const dial = dialOf({ addedWithVersion, dial: { mode } }, dialContext(mode));

      await dial.appear();
      await dial.receive({ addedWithVersion, dial: { mode, ...REVERSED } });

      expect(dial.written).toEqual([]);
      expect(await dial.mode()).toBe(mode);
    }
  });

  it.each([
    ["track-order", "track-order"],
    ["race-position", "race-position"],
    // Its name from before the rework.
    ["car", "car-number"],
  ])("%s goes on by it when newer settings drop it, and is written nothing", async (mode, turnsBy) => {
    const dial = dialOf({ dial: { mode } });

    await dial.appear();
    await dial.receive({ dial: REVERSED });

    expect(dial.written).toEqual([]);
    expect(await dial.mode()).toBe(turnsBy);
  });

  it("goes on by the newest it stored, not by the one it appeared with", async () => {
    const dial = dialOf({ dial: { mode: "track-order" } });

    await dial.appear();
    await dial.receive({ dial: { mode: "driving" } });
    await dial.receive({ dial: REVERSED });

    expect(dial.written).toEqual([]);
    expect(await dial.mode()).toBe("driving");
  });

  it("goes on by it when newer settings store one this build doesn't know", async () => {
    const dial = dialOf({ dial: { mode: "track-order" } });

    await dial.appear();
    await dial.receive({ dial: { mode: "future-mode" } });

    expect(await dial.mode()).toBe("track-order");
  });
});

describe("beside a gesture this build doesn't know, which resets the rest of the dial", () => {
  it.each<[string, Stored, string]>([
    [
      "a stored Mode stays",
      { addedWithVersion: RELEASE, dial: { mode: "track-order", ...UNKNOWN_GESTURE } },
      "track-order",
    ],
    ["a new dial starts on Cycle Camera", { addedWithVersion: RELEASE, dial: UNKNOWN_GESTURE }, "camera"],
    ["an old one on Cycle by Car #", { addedWithVersion: BEFORE, dial: UNKNOWN_GESTURE }, "car-number"],
  ])("%s", async (_case, stored, mode) => {
    const dial = dialOf(stored);

    await dial.appear();

    expect(await dial.mode()).toBe(mode);
  });

  it("the Mode it had stays when later settings store none", async () => {
    const dial = dialOf({ addedWithVersion: RELEASE, dial: { mode: "driving" } });

    await dial.appear();
    await dial.receive({ addedWithVersion: BEFORE, dial: UNKNOWN_GESTURE });

    expect(await dial.mode()).toBe("driving");
  });
});

describe("the write of an appearance that newer settings overtook", () => {
  it.each<[string, Stored, Stored[]]>([
    ["is void once a Mode has come", {}, [{ dial: { mode: "driving" } }, { dial: REVERSED }]],
    [
      "is void for a dial that stored one from the start",
      { addedWithVersion: RELEASE, dial: { mode: "track-order" } },
      [
        { addedWithVersion: RELEASE, dial: { mode: "driving" } },
        { addedWithVersion: RELEASE, dial: REVERSED },
      ],
    ],
  ])("%s, also when a later one drops it", async (_case, stored, [first, last]) => {
    const dial = dialOf(stored);

    await dial.appear(true);
    await dial.receive(first, true);
    await dial.receive(last);

    expect(dial.written).toEqual([]);
    expect(await dial.mode()).toBe("driving");
  });

  it("is owed again at the next appearance", async () => {
    const dial = dialOf({ dial: { mode: "driving" } });

    await dial.appear();
    await dial.disappear();
    dial.stored = {};
    await dial.appear();

    expect(dial.written).toEqual([{ dial: { mode: "camera" } }]);
  });
});

describe("with the stamp a new dial gets (#1840)", () => {
  beforeEach(async () => {
    stop();
    await start(RELEASE);
  });

  it.each<[string, Stored, Stored]>([
    ["a new dial", {}, { mode: "camera" }],
    ["an old one without a stamp", { dial: REVERSED }, { ...REVERSED, mode: "car-number" }],
    ["one whose Mode is empty (#1927)", { dial: { mode: "" } }, { mode: "car-number" }],
    ["one whose Mode and stamp are null", { addedWithVersion: null, dial: { mode: null } }, { mode: "car-number" }],
  ])("%s gets both in one write", async (_case, stored, dialStored) => {
    const dial = dialOf(stored);

    await dial.appear();

    expect(dial.written).toEqual([{ addedWithVersion: RELEASE, dial: dialStored }]);
  });

  it("a development build's stamp doesn't make a dial placed just now an old one", async () => {
    stop();
    await start(`${RELEASE}-dev.1`);
    const dial = dialOf({});

    await dial.appear();

    expect(dial.written).toEqual([{ addedWithVersion: `${RELEASE}-dev.1`, dial: { mode: "camera" } }]);
  });

  it("one that stores a Mode, and a key, get the stamp alone", async () => {
    const dial = dialOf({ dial: { mode: "driving" } });
    const key = dialOf({}, keyContext());

    await dial.appear();
    await key.appear();

    expect(dial.written).toEqual([{ addedWithVersion: RELEASE, dial: { mode: "driving" } }]);
    expect(key.written[0]).toEqual({ addedWithVersion: RELEASE });
  });

  it.each([
    ["the one it was given", undefined, "car-number"],
    ["the one the user picked since", "driving", "driving"],
  ])("when settings drop both, the stamp comes back with %s (#1794)", async (_case, picked, mode) => {
    const dial = dialOf({ dial: REVERSED });

    await dial.appear();
    await dial.receive(dial.stored);

    if (picked) await dial.receive({ addedWithVersion: RELEASE, dial: { ...REVERSED, mode: picked } });

    // A settings page writes its whole form from a view older than both.
    await dial.receive({ dial: REVERSED });
    expect(dial.stored).toEqual({ addedWithVersion: RELEASE, dial: { ...REVERSED, mode } });

    await dial.disappear();
    await dial.appear();
    expect(await dial.mode()).toBe(mode);
  });

  it("when they drop the Mode alone, nothing is written", async () => {
    const dial = dialOf({ dial: REVERSED });

    await dial.appear();
    await dial.receive(dial.stored);
    await dial.receive({ addedWithVersion: RELEASE, dial: REVERSED });

    expect(dial.written).toHaveLength(1);
    expect(await dial.mode()).toBe("car-number");
  });

  it("a Mode counts from the moment its settings arrive, also while an earlier write is on its way (#1824)", async () => {
    const context = dialContext();
    const dial = dialOf({ dial: REVERSED }, context);
    let settle = (): void => undefined;

    await dial.appear();
    // The stamp, put back after the user's pick, stays on its way.
    context.setSettings.mockImplementationOnce((settings) => {
      dial.stored = settings as Stored;

      return new Promise<void>((resolve) => {
        settle = resolve;
      });
    });
    const picked = dial.receive({ dial: { ...REVERSED, mode: "driving" } });

    await vi.waitFor(() => expect(context.setSettings).toHaveBeenCalledTimes(2));
    await dial.receive({ dial: REVERSED });

    expect(dial.stored).toEqual({ addedWithVersion: RELEASE, dial: { ...REVERSED, mode: "driving" } });
    settle();
    await picked;
  });
});

describe("the settings page (#1864)", () => {
  const answer = (values: Stored) => ({
    event: EFFECTIVE_SETTINGS_EVENT,
    version: EFFECTIVE_SETTINGS_VERSION,
    values,
  });

  it.each<[string, Stored, string]>([
    ["stored", { dial: { mode: "driving" } }, "driving"],
    ["given to it", {}, "camera"],
  ])("is told the Mode %s when the dial appears, once", async (_case, stored, mode) => {
    const dial = dialOf(stored);

    await dial.appear();

    expect(dial.told.mock.calls).toEqual([[answer({ "dial.mode": mode })]]);
  });

  it("is told a new Mode, and not the same one again", async () => {
    const dial = dialOf({ dial: { mode: "driving" } });

    await dial.appear();
    dial.told.mockClear();
    await dial.receive({ dial: { mode: "track-order" } });
    await dial.receive({ dial: { mode: "track-order", ...REVERSED } });

    expect(dial.told.mock.calls).toEqual([[answer({ "dial.mode": "track-order" })]]);
  });

  it.each<[string, Stored]>([
    ["dropped", REVERSED],
    ["replaced by one of a newer build", { mode: "future-mode" }],
  ])("is answered with the Mode in use when it was %s", async (_case, later) => {
    const dial = dialOf({ dial: { mode: "driving" } });

    await dial.appear();
    await dial.receive({ dial: later });
    expect(dial.told).toHaveBeenCalledOnce();

    await dial.askSettingsPage();
    expect(dial.told).toHaveBeenLastCalledWith(answer({ "dial.mode": "driving" }));
  });

  it("is answered nothing for a key, or for a dial that has gone, and told again when it is back", async () => {
    const key = dialOf({ target: "cycle-camera" }, keyContext());
    const dial = dialOf({ dial: { mode: "driving" } });

    await key.appear();
    expect(key.told).not.toHaveBeenCalled();
    await key.askSettingsPage();
    expect(key.told).toHaveBeenLastCalledWith(answer({}));

    await dial.appear();
    await dial.disappear();
    await dial.askSettingsPage();
    expect(dial.told).toHaveBeenLastCalledWith(answer({}));

    await dial.appear();
    expect(dial.told).toHaveBeenLastCalledWith(answer({ "dial.mode": "driving" }));
  });
});
