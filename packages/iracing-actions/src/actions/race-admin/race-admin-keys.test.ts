/** Race Admin's keys that show a car (#732, #790): the Car Selector's, and a command for the car picked there. */
import { _resetProfileSwitcher, initProfileSwitcher } from "@iracedeck/deck-core";
import { silentLogger } from "@iracedeck/logger";
import { getGlobalSettings } from "@iracedeck/settings";
import type { SessionEntry } from "@iracedeck/sim-contract";
import { createFakeCommander } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetSelectIntents,
  clearSelectIntent,
  getSelectIntent,
  setSelectIntent,
} from "../../shared/car-select-intent.js";
import { keyContext, lastImage, type TestContext, textsOf } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { RaceAdmin, SELECTOR_REFRESH_MS } from "./race-admin.js";
import { SELECTOR_COUNT_SETTLE_MS } from "./selector-slots.js";

const { sendMessage } = vi.hoisted(() => ({ sendMessage: vi.fn<(message: string) => Promise<boolean>>() }));

vi.mock("@iracedeck/deck-iracing/sdk-singleton", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getCommands: () => ({ chat: { sendMessage } }),
  getController: () => ({ getCurrentTelemetry: () => null, getSessionInfo: () => null }),
}));

vi.mock("../data/profiles.json", () => ({
  default: [
    { name: "iRaceDeck Car Selector XL", deviceType: 2, displayName: "iRaceDeck Car Selector" },
    { name: "iRaceDeck Race Admin Per Car XL", deviceType: 2, displayName: "iRaceDeck Race Admin Per Car" },
  ],
}));

const FIELD: readonly SessionEntry[] = [
  { id: 9, number: "3", lastName: "Senna" },
  { id: 2, number: "7", lastName: "Hunt" },
  { id: 5, number: "24", lastName: "Doe" },
  { id: 1, number: "44", lastName: null },
];
const RING = 'stroke="#2ecc71"';
const FOCUS = { action: "focus-camera" } as const;

type Settings = Record<string, unknown>;
type DeviceKey = TestContext & { deviceId: string; deviceType: number; showAlert: ReturnType<typeof vi.fn> };

let deck: NeutralDeck;
let commander: ReturnType<typeof createFakeCommander>;
let action: RaceAdmin;
let switchProfile: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<void>>>;

beforeEach(async () => {
  commander = createFakeCommander();
  deck = await NeutralDeck.start({ commander });
  switchProfile = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
  initProfileSwitcher(switchProfile as never);
  sendMessage.mockReset().mockResolvedValue(true);
  deck.state({ session: { entries: FIELD } });
  action = new RaceAdmin();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});

afterEach(() => {
  vi.useRealTimers();
  _resetSelectIntents();
  _resetProfileSwitcher();
  deck.stop();
});

const SELECTOR = { mode: "select-car" };

const deviceKey = (id: string, deviceId = "dev-1", deviceType = 2): DeviceKey => ({
  ...keyContext(id),
  deviceId,
  deviceType,
  showAlert: vi.fn(async () => {}),
});

function eventOf(
  key: DeviceKey,
  settings: Settings,
  [
    column,
    row,
  ]: readonly [
    number,
    number,
  ] = [0, 0],
): never {
  return {
    action: key,
    payload: { settings, coordinates: { column, row } },
    isSuperseded: () => false,
    hasAppearanceEnded: () => false,
  } as never;
}

async function appear(id: string, at: readonly [number, number], settings: Settings = SELECTOR): Promise<DeviceKey> {
  const key = deviceKey(id);

  await action.onWillAppear(eventOf(key, settings, at));

  return key;
}

const press = (key: DeviceKey, settings: Settings = SELECTOR): Promise<void> =>
  action.onKeyDown(eventOf(key, settings));
const leave = (key: DeviceKey): Promise<void> => action.onWillDisappear(eventOf(key, SELECTOR));
/** Lets the keys take in what came or went. */
const settle = (): Promise<unknown> => vi.advanceTimersByTimeAsync(SELECTOR_REFRESH_MS);
const shows = (key: DeviceKey): string[] => textsOf(lastImage(key));

describe("the Car Selector's keys", () => {
  it("show the field by number, in the order of the keys, wherever they are (#754)", async () => {
    const last = await appear("c", [4, 2]);
    const first = await appear("a", [0, 0]);
    const second = await appear("b", [3, 0]);

    await settle();

    expect([first, second, last].map(shows)).toEqual([
      ["3", "SENNA"],
      ["7", "HUNT"],
      ["24", "DOE"],
    ]);
  });

  it("show the right car from the first image on when they appear in order", async () => {
    await appear("a", [0, 0]);

    expect(textsOf(lastImage(await appear("b", [1, 0])))).toEqual(["7", "HUNT"]);
  });

  it("are blank beyond the field and with no sim", async () => {
    deck.state({ session: { entries: FIELD.slice(0, 1) } });

    const only = await appear("a", [0, 0]);
    const beyond = await appear("b", [1, 0]);

    expect(shows(beyond)).toEqual([]);

    deck.state(null);
    await settle();

    expect(shows(only)).toEqual([]);
  });

  it("follow the field, and are not drawn while it stays the same", async () => {
    const key = await appear("a", [0, 0]);

    await settle();

    const drawn = key.setImage.mock.calls.length;

    deck.state({ session: { entries: FIELD, lap: 4 } });
    await settle();

    expect(key.setImage).toHaveBeenCalledTimes(drawn);

    deck.state({ session: { entries: FIELD.slice(1) } });
    await settle();

    expect(shows(key)).toEqual(["7", "HUNT"]);
  });

  it("go on from the keys of the earlier pages, and are blank until those have been seen", async () => {
    const early = await appear("p1", [0, 0], { ...SELECTOR, selectorPage: "1" });

    expect(shows(early)).toEqual([]);

    await appear("a", [0, 0]);
    await appear("b", [1, 0]);
    await settle();

    expect(shows(early)).toEqual(["24", "DOE"]);
  });

  it("don't count the keys of a page twice when it is left and come back to", async () => {
    const keys = [await appear("a", [0, 0]), await appear("b", [1, 0])];

    for (const key of keys) await leave(key);

    const next = await appear("p1", [0, 0], { ...SELECTOR, selectorPage: "1" });

    await vi.advanceTimersByTimeAsync(SELECTOR_COUNT_SETTLE_MS + SELECTOR_REFRESH_MS);

    expect(shows(next)).toEqual(["24", "DOE"]);
  });

  it("keep the page's count when a key gets settings while the others leave", async () => {
    const [first, second] = [await appear("a", [0, 0]), await appear("b", [1, 0])];

    await leave(first);
    await action.onDidReceiveSettings(eventOf(second, SELECTOR, [1, 0]));
    await leave(second);

    const next = await appear("p1", [0, 0], { ...SELECTOR, selectorPage: "1" });

    await settle();

    expect(shows(next)).toEqual(["24", "DOE"]);
  });

  it("move up when one of them is taken off the page", async () => {
    const [first, , third] = [await appear("a", [0, 0]), await appear("b", [1, 0]), await appear("c", [2, 0])];
    const later = await appear("p1", [0, 0], { ...SELECTOR, selectorPage: "1" });

    await leave(first);
    await vi.advanceTimersByTimeAsync(SELECTOR_COUNT_SETTLE_MS + SELECTOR_REFRESH_MS);

    expect(shows(third)).toEqual(["7", "HUNT"]);
    expect(shows(later)).toEqual(["24", "DOE"]);
  });

  it("draw nothing for the keys still there while a whole page goes", async () => {
    const keys = [await appear("a", [0, 0]), await appear("b", [1, 0]), await appear("c", [2, 0])];

    await settle();
    keys.forEach((key) => key.setImage.mockClear());

    for (const key of keys) await leave(key);

    await settle();

    expect(keys.map((key) => key.setImage.mock.calls.length)).toEqual([0, 0, 0]);
  });

  it("count a page again when a key's Selector Page changes", async () => {
    await appear("a", [0, 0]);

    const moved = await appear("b", [1, 0]);

    await action.onDidReceiveSettings(eventOf(moved, { ...SELECTOR, selectorPage: "1" }, [1, 0]));

    expect(shows(moved)).toEqual(["7", "HUNT"]);
  });

  it("forget a page whose last key moves away", async () => {
    const only = await appear("a", [0, 0]);
    const later = await appear("p1", [0, 0], { ...SELECTOR, selectorPage: "1" });

    await action.onDidReceiveSettings(eventOf(only, { ...SELECTOR, selectorPage: "2" }));
    await settle();

    expect(shows(later)).toEqual([]);
  });
});

describe("a press on a Car Selector key", () => {
  it("stores the car and opens the per-car profile on its first page", async () => {
    await appear("a", [0, 0]);
    await press(await appear("b", [1, 0]));

    expect(getGlobalSettings()["_selectedCar"]).toEqual({ carIdx: 2, carNumber: "7" });
    expect(switchProfile).toHaveBeenCalledExactlyOnceWith("dev-1", "iRaceDeck Race Admin Per Car XL", 0);
    expect(commander.sent).toEqual([]);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["a device's own profile name as stored (#753)", "iRaceDeck Car Selector XL", "iRaceDeck Car Selector XL"],
    ["the per-car profile for a cleared name", "  ", "iRaceDeck Race Admin Per Car XL"],
    ["the per-car profile for a name with no variant here", "iRaceDeck Gone", "iRaceDeck Race Admin Per Car XL"],
  ])("opens %s", async (_case, selectorTargetProfile, opened) => {
    const settings = { ...SELECTOR, selectorTargetProfile };

    await press(await appear("a", [0, 0], settings), settings);

    expect(switchProfile).toHaveBeenCalledExactlyOnceWith("dev-1", opened, 0);
  });

  it("stores the car and stays where the device has no per-car profile", async () => {
    const key = deviceKey("a", "dev-1", 7);

    await action.onWillAppear(eventOf(key, SELECTOR));
    await press(key);

    expect(getGlobalSettings()["_selectedCar"]).toEqual({ carIdx: 9, carNumber: "3" });
    expect(switchProfile).not.toHaveBeenCalled();
  });

  it("does nothing on an empty slot", async () => {
    deck.state({ session: { entries: [] } });
    await press(await appear("a", [0, 0]));

    expect(getGlobalSettings()["_selectedCar"]).toBeUndefined();
    expect(switchProfile).not.toHaveBeenCalled();
  });

  it("stays a selection when Selector Page holds no number", async () => {
    const settings = { ...SELECTOR, selectorPage: "p1" };

    await press(await appear("a", [0, 0], settings), settings);

    // Not the default Mode, which throws a real caution flag.
    expect(getGlobalSettings()["_selectedCar"]).toEqual({ carIdx: 9, carNumber: "3" });
    expect(sendMessage).not.toHaveBeenCalled();
  });
});

describe("a Car Selector opened to focus the camera (#790)", () => {
  beforeEach(() => {
    setSelectIntent("dev-1", FOCUS, silentLogger);
  });

  it("puts the camera on the car and stays on the grid", async () => {
    await press(await appear("a", [0, 0]));

    expect(commander.sent).toEqual([
      expect.objectContaining({ intent: "camera.carNumber", value: "3", origin: { contextId: "a" } }),
    ]);
    expect(getGlobalSettings()["_selectedCar"]).toBeUndefined();
    expect(switchProfile).not.toHaveBeenCalled();
  });

  it("wants the switch only while the key is on screen", async () => {
    const key = await appear("a", [0, 0]);

    await press(key);

    const { isStillWanted } = commander.sent[0];

    expect(isStillWanted?.()).toBe(true);

    await leave(key);

    expect(isStillWanted?.()).toBe(false);
  });

  it("alerts on the key when the switch fails", async () => {
    commander.outcome = "not-sent";

    const key = await appear("a", [0, 0]);

    await press(key);

    expect(key.showAlert).toHaveBeenCalledOnce();
  });

  it("alerts for a switch that waited only when that fails, and only once", async () => {
    commander.outcome = "waiting";

    const key = await appear("a", [0, 0]);

    await press(key);
    commander.tell("a", { isWaiting: true });
    commander.tell("other", {}, true);

    expect(key.showAlert).not.toHaveBeenCalled();

    commander.tell("a", {});
    commander.tell("a", {}, true);
    commander.tell("a", {}, true);

    expect(key.showAlert).toHaveBeenCalledOnce();
  });

  it("alerts for no switch that waited once the key has gone", async () => {
    commander.outcome = "waiting";

    const key = await appear("a", [0, 0]);

    await press(key);
    await leave(key);
    commander.tell("a", {}, true);

    expect(key.showAlert).not.toHaveBeenCalled();
  });

  it("rings the car on camera, for as long as a press would focus", async () => {
    deck.state({ session: { entries: FIELD }, camera: { carNumber: "7" } });

    const other = await appear("a", [0, 0]);
    const onCamera = await appear("b", [1, 0]);

    expect(lastImage(onCamera)).toContain(RING);
    expect(lastImage(other)).not.toContain(RING);

    deck.state({ session: { entries: FIELD }, camera: { carNumber: "3" } });
    await settle();

    expect(lastImage(onCamera)).not.toContain(RING);
    expect(lastImage(other)).toContain(RING);

    clearSelectIntent("dev-1");
    await settle();

    expect(lastImage(other)).not.toContain(RING);
  });

  it("rings nothing on another device", async () => {
    deck.state({ session: { entries: FIELD }, camera: { carNumber: "3" } });

    const key = deviceKey("a", "dev-2");

    await action.onWillAppear(eventOf(key, SELECTOR));

    expect(lastImage(key)).not.toContain(RING);
    expect(getSelectIntent("dev-1")).toEqual(FOCUS);
  });
});

describe("a command for the car picked in the selector", () => {
  const DQ = { mode: "dq-driver", driverTarget: "selected-car" };

  it("names the car and follows the pick", async () => {
    const key = await appear("a", [0, 0], DQ);

    expect(shows(key)).toEqual(["NO CAR", expect.any(String)]);

    deck.set({ _selectedCar: { carIdx: 5, carNumber: "24" } });

    expect(shows(key)).toEqual(["#24", expect.any(String)]);

    await press(key, DQ);

    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("!dq #24");
  });

  it("names and sends nothing once the session has another car there", async () => {
    deck.set({ _selectedCar: { carIdx: 5, carNumber: "24" } });

    const key = await appear("a", [0, 0], DQ);

    deck.state({ session: { entries: [{ id: 5, number: "88", lastName: "New" }] } });
    await settle();

    expect(shows(key)).toEqual(["NO CAR", expect.any(String)]);

    await press(key, DQ);

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("reads the pick under its older name, and the newer one before it", async () => {
    deck.set({ _raceAdminSelectedCar: { carIdx: 5, carNumber: "24" } });

    const key = await appear("a", [0, 0], DQ);

    expect(shows(key)).toEqual(["#24", expect.any(String)]);

    deck.set({ _selectedCar: { carIdx: 2, carNumber: "7" } });

    expect(shows(key)).toEqual(["#7", expect.any(String)]);
  });
});

describe("a command for the car on camera", () => {
  it("goes to the car on camera at the press", async () => {
    const settings = { mode: "dq-driver", driverTarget: "viewed-car" };
    const key = await appear("a", [0, 0], settings);

    deck.state({ camera: { carNumber: "007" } });
    await press(key, settings);

    expect(sendMessage).toHaveBeenCalledExactlyOnceWith("!dq #007");
  });
});

it("listens to nothing once its last key has gone", async () => {
  const key = await appear("a", [0, 0]);

  expect(deck.listenerCount()).toBe(1);

  await leave(key);

  expect(deck.listenerCount()).toBe(0);
});
