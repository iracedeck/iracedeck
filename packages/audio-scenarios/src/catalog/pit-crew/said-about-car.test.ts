/**
 * What the driver has been told about each car (issue #2110): the record on its
 * own. That a line writes to it as it plays is in the families' own tests.
 */
import {
  _resetEventBus,
  type DriverRating,
  type IEventBus,
  initializeEventBus,
  type SimEventName,
  type SimEventOf,
} from "@iracedeck/event-bus";
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  _resetSaidAboutCars,
  driverFactSaidAt,
  forgetSaidAboutCars,
  keepSaid,
  lastSaid,
  readSaidAboutCarDebugState,
  recordSaid,
  registerSaidAboutCarTracking,
  takeBackSaid,
} from "./said-about-car.js";

const CAR = 7;

/** A line's event: its payload is what tells one line from another. */
const line = (): SimEventOf<SimEventName> =>
  ({ event: "closingCar.entered", timestamp: 0, telemetry: null, data: {} }) as unknown as SimEventOf<SimEventName>;

const driver = (overrides: Partial<DriverRating> = {}): DriverRating => ({
  licenseClass: "b",
  safetyRatingHundredths: 310,
  irating: 4400,
  ...overrides,
});

const LICENSE = { licenseClass: "b", safetyRatingHundredths: 310, approachId: 3 } as const;

let bus: IEventBus;

function publish<E extends SimEventName>(event: E, data: SimEventOf<E>["data"]): void {
  bus.publish({ event, timestamp: 0, telemetry: null, data } as SimEventOf<E>);
}

beforeEach(() => {
  bus = initializeEventBus(silentLogger);
  registerSaidAboutCarTracking(bus);
});

afterEach(() => {
  _resetSaidAboutCars();
  _resetEventBus();
});

describe("the record", () => {
  it("answers what was last said of each fact about each car, and when", () => {
    recordSaid(line(), CAR, { license: LICENSE, gap: 1.5 }, 100);
    recordSaid(line(), CAR, { gap: 0.9 }, 200);
    recordSaid(line(), 8, { irating: 2000 }, 300);

    expect(lastSaid(CAR, "license")).toEqual({ value: LICENSE, at: 100 });
    expect(lastSaid(CAR, "gap")).toEqual({ value: 0.9, at: 200 });
    expect(lastSaid(CAR, "irating")).toBeNull();
    expect(lastSaid(8, "irating")).toEqual({ value: 2000, at: 300 });
  });

  it("takes back everything one line said, and brings the older entries back", () => {
    const [first, second] = [line(), line()];

    recordSaid(first, CAR, { license: LICENSE, gap: 1.5 }, 100);
    recordSaid(second, CAR, { gap: 0.9, irating: 4400 }, 200);
    takeBackSaid(second);

    expect(lastSaid(CAR, "gap")).toEqual({ value: 1.5, at: 100 });
    expect(lastSaid(CAR, "irating")).toBeNull();
  });

  it("keeps what a later line said when an earlier one is taken back", () => {
    const [first, second, third] = [line(), line(), line()];

    recordSaid(first, CAR, { gap: 3 }, 100);
    recordSaid(second, CAR, { gap: 2 }, 200);
    recordSaid(third, CAR, { gap: 1 }, 300);
    takeBackSaid(second);
    expect(lastSaid(CAR, "gap")?.value).toBe(1);

    takeBackSaid(third);
    expect(lastSaid(CAR, "gap")?.value).toBe(3);
  });

  it("replaces what a line said when it is said again, facts it now leaves out included", () => {
    const again = line();

    recordSaid(again, CAR, { license: LICENSE, irating: 4400 }, 100);
    recordSaid(again, CAR, { license: LICENSE, irating: undefined }, 200);

    expect(lastSaid(CAR, "license")?.at).toBe(200);
    expect(lastSaid(CAR, "irating")).toBeNull();
  });

  it("keeps what a line heard to its end said, whatever becomes of its replay", () => {
    const again = line();

    recordSaid(again, CAR, { gap: 1.6 }, 100);
    keepSaid(again);
    recordSaid(again, CAR, { gap: undefined }, 200);
    expect(lastSaid(CAR, "gap")).toEqual({ value: 1.6, at: 100 });

    recordSaid(again, CAR, { gap: 1.2 }, 300);
    expect(lastSaid(CAR, "gap")).toEqual({ value: 1.2, at: 300 });

    takeBackSaid(again);
    expect(lastSaid(CAR, "gap")).toEqual({ value: 1.6, at: 100 });
  });

  it("records nothing for an imperative fire", () => {
    recordSaid(null, CAR, { gap: 1 }, 100);
    takeBackSaid(null);
    keepSaid(null);
    expect(lastSaid(CAR, "gap")).toBeNull();
  });

  it("keeps a bounded number of entries per fact and car, the newest ones", () => {
    recordSaid(line(), 8, { gap: 5 }, 0);

    for (let at = 1; at <= 50; at++) recordSaid(line(), CAR, { gap: at }, at);

    expect(readSaidAboutCarDebugState().said).toHaveLength(7);
    expect(lastSaid(CAR, "gap")?.value).toBe(50);
    expect(lastSaid(8, "gap")?.value).toBe(5);
  });
});

describe("driverFactSaidAt", () => {
  it("counts a rating as said only while it is the one that was told", () => {
    recordSaid(line(), CAR, { license: LICENSE, irating: 4400 }, 100);

    expect(driverFactSaidAt(CAR, "license", driver())).toBe(100);
    expect(driverFactSaidAt(CAR, "irating", driver())).toBe(100);
    expect(driverFactSaidAt(CAR, "license", driver({ safetyRatingHundredths: 311 }))).toBeNull();
    expect(driverFactSaidAt(CAR, "license", driver({ licenseClass: "a" }))).toBeNull();
    expect(driverFactSaidAt(CAR, "irating", driver({ irating: 4401 }))).toBeNull();
    // Each fact stands for itself.
    expect(driverFactSaidAt(CAR, "license", driver({ irating: null }))).toBe(100);
    expect(driverFactSaidAt(8, "license", driver())).toBeNull();
  });
});

describe("how long it lasts", () => {
  it.each<[string, () => void]>([
    ["a new session", () => publish("session.changed", { from: 0, to: 1 })],
    ["a new connection, which the wiring tells", forgetSaidAboutCars],
  ])("is cleared by %s, with nothing left for a line cut afterwards to take back", (_, end) => {
    const [older, playing] = [line(), line()];

    recordSaid(older, CAR, { gap: 2 }, 100);
    recordSaid(playing, CAR, { gap: 1 }, 200);
    end();
    expect(lastSaid(CAR, "gap")).toBeNull();

    takeBackSaid(playing);
    expect(lastSaid(CAR, "gap")).toBeNull();
  });

  it("outlasts a pause and a look at the replay", () => {
    recordSaid(line(), CAR, { gap: 2 }, 100);
    publish("sim.pauseChanged", { from: false, to: true });
    publish("sim.pauseChanged", { from: true, to: false });
    publish("sim.liveViewChanged", { from: false, to: true });
    publish("sim.liveViewChanged", { from: true, to: false });
    expect(lastSaid(CAR, "gap")?.value).toBe(2);
  });

  it("goes on when registered again on the same bus, and starts afresh on another", () => {
    recordSaid(line(), CAR, { gap: 2 }, 100);
    registerSaidAboutCarTracking(bus);
    expect(lastSaid(CAR, "gap")?.value).toBe(2);

    _resetEventBus();
    registerSaidAboutCarTracking(initializeEventBus(silentLogger));
    expect(lastSaid(CAR, "gap")).toBeNull();
  });
});

it("is reported without the lines behind it", () => {
  recordSaid(line(), CAR, { gap: 2 }, 100);
  expect(readSaidAboutCarDebugState()).toEqual({
    registered: true,
    said: [{ carIdx: CAR, fact: "gap", value: 2, at: 100 }],
  });
});
