/**
 * Fuel Service's key: what a press asks the sim for, how a held one goes on,
 * the black box before it, and what it stores (#714). What the key shows is
 * `fuel-service-key.test.ts`'s, the step check's own rules
 * `fuel-step.test.ts`'s, and the dial `fuel-dial-surface.test.ts`'s.
 */
import { silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { CLEAR_SETTLE_MS } from "./fuel-pipeline.js";
import { parseFuelServiceSettings } from "./fuel-service-settings.js";
import { FuelService, unitSeed } from "./fuel-service.js";
import { FuelSim, type FuelValues } from "./fuel-service.test-support.js";

/** One US gallon in liters: the MX-5's fuel step. */
const GALLON = 3.78541;

const logger = { ...silentLogger, info: vi.fn(), warn: vi.fn() };
let sim: FuelSim;
let deck: NeutralDeck;

beforeEach(async () => {
  vi.useFakeTimers();
  logger.info.mockClear();
  logger.warn.mockClear();
  sim = new FuelSim();
  deck = await NeutralDeck.start({ commander: sim.commander });
  sim.connect(deck);
  bankWholeLiters();
});

afterEach(() => {
  deck.stop();
  vi.useRealTimers();
});

/**
 * A car that banks whole liters, so that a press lands on its first request:
 * 10 L asked for, fueling off.
 */
function bankWholeLiters(values: FuelValues = {}): void {
  sim.set({ units: "metric", bank: 10, refuel: false, ...values });
  sim.banks(Math.trunc);
}

/** The MX-5: it banks the nearest whole US gallon. */
function bankWholeGallons(gallons: number): void {
  sim.drive({ id: "mx5 mx52016" });
  sim.set({ units: "metric", bank: gallons * GALLON, refuel: false });
  sim.banks((liters) => Math.round(liters / GALLON) * GALLON);
}

/** From now on an amount asked for turns fueling on in the sim at once, and taking it off shows only later. */
function armOnAmount(): void {
  const bank = sim.setAmount.getMockImplementation()!;

  sim.setAmount.mockImplementation((liters) => {
    bank(liters);
    sim.change({ refuel: true });
  });
}

/** Everything that went out, in order: an amount as its liters, fueling taken off as "off", the rest by name. */
function asked(): unknown[] {
  const inOrder = <A extends unknown[]>({ mock }: Mock<(...args: A) => unknown>, name: (...args: A) => unknown) =>
    mock.calls.map((args, i) => ({ at: mock.invocationCallOrder[i]!, what: name(...args) }));

  return [
    ...inOrder(sim.setAmount, (liters) => liters),
    ...inOrder(sim.cancel, () => "off"),
    ...inOrder(sim.ask, (intent) => intent),
    ...inOrder(deck.tap, (binding) => binding),
    ...inOrder(deck.tapSequence, (bindings) => bindings),
  ]
    .sort((a, b) => a.at - b.at)
    .map(({ what }) => what);
}

const keyEvent = (id: string, settings: Record<string, unknown>) =>
  ({
    action: {
      id,
      isKey: () => true,
      isDial: () => false,
      dialCanvas: () => null,
      setTitle: vi.fn(async () => {}),
      setImage: vi.fn(async () => {}),
      setSettings: vi.fn(async () => {}),
    },
    payload: { settings },
  }) as never;

/** Presses a key and lets it go at once; resolves when the press is over. */
function tap(action: FuelService, settings: Record<string, unknown>, id = "key-1"): Promise<void> {
  const ev = keyEvent(id, settings);
  const press = action.onKeyDown(ev);

  void action.onKeyUp(ev);

  return press;
}

describe("what a press asks for", () => {
  let action: FuelService;

  beforeEach(() => {
    action = new FuelService(logger);
  });

  it.each([
    [{ mode: "add-fuel", amount: 5, unit: "l" }, [15]],
    [{ mode: "reduce-fuel", amount: 3, unit: "l" }, [7]],
    [{ mode: "set-fuel-amount", amount: 50, unit: "l" }, [50]],
    // 10 L and 3 gal (11.36 L) is 21.36.
    [{ mode: "add-fuel", amount: 3, unit: "g" }, [21]],
    // No unit, as a key from before there was one: liters. No amount: 1.
    [{ mode: "add-fuel" }, [11]],
    // Nothing left to ask for empties the request.
    [{ mode: "reduce-fuel", amount: 20, unit: "l" }, [0]],
    [{ mode: "set-fuel-amount", amount: 0, unit: "l" }, [0]],
    [{ mode: "clear-fuel" }, ["off"]],
    [{ mode: "toggle-autofuel" }, ["pit.toggleAutofuel"]],
    [{ mode: "lap-margin-increase" }, ["pit.fuelMargin.increase"]],
    [{ mode: "lap-margin-decrease" }, ["pit.fuelMargin.decrease"]],
    [{ mode: "toggle-fuel-fill" }, ["pit.requestRefuel"]],
    [{}, ["pit.requestRefuel"]],
  ])("%j with 10 L asked for and fueling off sends %j", async (settings, expected) => {
    await tap(action, settings);

    expect(asked()).toEqual(expected);
  });

  it("an amount in auto is in gallons in a sim in imperial units", async () => {
    sim.change({ units: "imperial" });
    await tap(action, { mode: "add-fuel", amount: 1, unit: "auto" });

    // 10 L and 1 gal is 13.79.
    expect(asked()).toEqual([14]);
  });

  it("an amount in kilograms goes by the weight of the car's fuel", async () => {
    deck.state({ fuel: { density: 0.75 } });
    await tap(action, { mode: "set-fuel-amount", amount: 50, unit: "k" });

    expect(asked()).toEqual([67]);
  });

  it("an amount in kilograms asks for nothing while that weight is unknown", async () => {
    await tap(action, { mode: "set-fuel-amount", amount: 50, unit: "k" });

    expect(asked()).toEqual([]);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("kg"));
  });

  it("adds to nothing while the sim doesn't say how much is asked for", async () => {
    sim.set({ units: "metric" });
    await tap(action, { mode: "add-fuel", amount: 5, unit: "l" });

    expect(asked()).toEqual([5]);
  });

  it.each(["add-fuel", "reduce-fuel", "set-fuel-amount", "toggle-fuel-fill"])(
    "%s warns and asks for nothing without a sim",
    async (mode) => {
      sim.set(null);
      await tap(action, { mode, amount: 5, unit: "l" });

      expect(asked()).toEqual([]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("No sim"));
    },
  );

  it("the fueling toggle turns fueling off while it is on", async () => {
    sim.change({ refuel: true });
    await tap(action, { mode: "toggle-fuel-fill" });

    expect(asked()).toEqual(["off"]);
  });

  it("the fueling toggle turns fueling on right after a clear, while the sim still tells it as on", async () => {
    sim.change({ refuel: true });
    await tap(action, { mode: "clear-fuel" });
    await tap(action, { mode: "toggle-fuel-fill" });

    expect(asked()).toEqual(["off", "pit.requestRefuel"]);
  });

  it("Clear Fuel asks every time, whoever turned fueling on since", async () => {
    await tap(action, { mode: "clear-fuel" });
    await tap(action, { mode: "clear-fuel" });

    expect(asked()).toEqual(["off", "off"]);
  });
});

describe('with "Turn fueling on when a value changes" off', () => {
  let action: FuelService;

  beforeEach(() => {
    action = new FuelService(logger);
    deck.set({ enableFuelingOnChange: false });
  });

  it.each([
    [{ mode: "add-fuel", amount: 5, unit: "l" }, [15, "off"]],
    [{ mode: "reduce-fuel", amount: 5, unit: "l" }, [5, "off"]],
    [{ mode: "set-fuel-amount", amount: 50, unit: "l" }, [50, "off"]],
    [{ mode: "lap-margin-increase" }, ["pit.fuelMargin.increase", "off"]],
    [{ mode: "lap-margin-decrease" }, ["pit.fuelMargin.decrease", "off"]],
    // It turns no fueling on, so there is none to take off.
    [{ mode: "toggle-autofuel" }, ["pit.toggleAutofuel"]],
  ])("%j leaves fueling off: %j", async (settings, expected) => {
    await tap(action, settings);

    expect(asked()).toEqual(expected);
  });

  it.each([{ mode: "add-fuel" }, { mode: "set-fuel-amount" }, { mode: "lap-margin-increase" }])(
    "%j leaves fueling on that was on",
    async (settings) => {
      sim.change({ refuel: true });
      await tap(action, { amount: 5, unit: "l", ...settings });

      expect(asked()).not.toContain("off");
    },
  );

  it("takes fueling off after every change of the margin, since it is the sim that turns it on", async () => {
    await tap(action, { mode: "lap-margin-increase" });
    await tap(action, { mode: "lap-margin-increase" });

    expect(asked()).toEqual(["pit.fuelMargin.increase", "off", "pit.fuelMargin.increase", "off"]);
  });

  it("goes by whether fueling was on before the margin was sent, however fast the sim turns it on", async () => {
    sim.ask.mockImplementation(() => sim.change({ refuel: true }));
    await tap(action, { mode: "lap-margin-increase" });

    expect(asked()).toEqual(["pit.fuelMargin.increase", "off"]);
  });

  it("takes fueling off again after a quick second press, while the sim still tells the first one's as on", async () => {
    sim.setAmount.mockImplementation((litres) => sim.change({ bank: litres, refuel: true }));
    await tap(action, { mode: "add-fuel", amount: 5, unit: "l" });
    await tap(action, { mode: "add-fuel", amount: 5, unit: "l" });

    expect(asked()).toEqual([15, "off", 20, "off"]);
  });

  it("leaves fueling on that the user turned on in the sim after a press took it off", async () => {
    sim.setAmount.mockImplementation((litres) => sim.change({ bank: litres, refuel: true }));
    await tap(action, { mode: "add-fuel", amount: 5, unit: "l" });
    sim.change({ refuel: false });
    await vi.advanceTimersByTimeAsync(CLEAR_SETTLE_MS);
    sim.change({ refuel: true });
    await tap(action, { mode: "add-fuel", amount: 5, unit: "l" });

    expect(asked()).toEqual([15, "off", 20]);
  });
});

describe("Add and Reduce step past the car's fuel step (#1314)", () => {
  const ADD = { mode: "add-fuel", amount: 1, unit: "l" };
  let action: FuelService;

  beforeEach(() => {
    action = new FuelService(logger);
  });

  it("a whole-liter car gets one request per press", async () => {
    await tap(action, ADD);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(asked()).toEqual([11]);
  });

  it("a 1 L Reduce on a gallon car moves one gallon", async () => {
    bankWholeGallons(3);

    const press = tap(action, { ...ADD, mode: "reduce-fuel" });

    await vi.advanceTimersByTimeAsync(1_000);
    await press;

    // 10 banks 3 gal again; 9 lands on 2.
    expect(asked()).toEqual([10, 9]);
    expect(sim.values?.bank).toBeCloseTo(2 * GALLON, 5);
    expect(logger.info).toHaveBeenCalledWith("Fuel request sent");
  });

  it("a second press during the check waits for it, then goes from the new amount", async () => {
    bankWholeGallons(3);

    const first = tap(action, ADD);

    await vi.advanceTimersByTimeAsync(100);

    const second = tap(action, ADD);

    expect(asked()).toEqual([12]);

    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all([first, second]);

    expect(asked()).toEqual([12, 13, 14, 18]);
    expect(sim.values?.bank).toBeCloseTo(5 * GALLON, 5);
  });

  it("Set Fuel Amount asks once and checks nothing", async () => {
    bankWholeGallons(3);
    await tap(action, { mode: "set-fuel-amount", amount: 10, unit: "l" });
    await vi.advanceTimersByTimeAsync(3_000);

    expect(asked()).toEqual([10]);
  });

  it("Clear Fuel during a check ends it, so that nothing turns fueling on again", async () => {
    bankWholeGallons(3);

    const add = tap(action, ADD);

    await vi.advanceTimersByTimeAsync(100);
    await tap(action, { mode: "clear-fuel" }, "key-2");
    await vi.advanceTimersByTimeAsync(2_000);
    await add;

    expect(asked()).toEqual([12, "off"]);
  });

  it("autofuel turning on during a check ends it and the press queued behind it, and a later press still asks", async () => {
    bankWholeGallons(3);
    const key = keyEvent("key-1", ADD);
    await action.onWillAppear(key);

    const first = tap(action, ADD);
    await vi.advanceTimersByTimeAsync(100);
    const second = tap(action, ADD);

    sim.change({ autofuelOn: true });
    await vi.advanceTimersByTimeAsync(2_000);
    await Promise.all([first, second]);
    expect(asked()).toEqual([12]);

    void tap(action, ADD);
    expect(asked()).toEqual([12, 12]);
  });

  // Fueling reads as on during a check, but only because the check turned it on.
  describe("while fueling is to stay off", () => {
    beforeEach(() => {
      deck.set({ enableFuelingOnChange: false });
      bankWholeGallons(3);
      armOnAmount();
    });

    it.each([
      // Once, after the check; and between the two presses.
      ["nothing", null, [12, 13, 14, "off"]],
      ["Add Fuel", ADD, [12, 13, 14, "off", 18, "off"]],
      // It ends the check, and takes fueling off itself.
      ["Set Fuel Amount", { mode: "set-fuel-amount", amount: 10, unit: "l" }, [12, 10, "off"]],
      // Off is what the user had, so the toggle turns it on, and it stays on.
      ["the fueling toggle", { mode: "toggle-fuel-fill" }, [12, "pit.requestRefuel"]],
    ])("%s during a check: %j sends %j", async (_name, settings, expected) => {
      const add = tap(action, ADD);

      await vi.advanceTimersByTimeAsync(100);

      const other = settings && tap(action, settings, "key-2");

      await vi.advanceTimersByTimeAsync(2_000);
      await Promise.all([add, other]);

      expect(asked()).toEqual(expected);
    });
  });
});

describe("a held key", () => {
  const ADD = { mode: "add-fuel", amount: 5, unit: "l" };
  let action: FuelService;

  beforeEach(() => {
    action = new FuelService(logger);
  });

  /** Puts a key on the deck and presses it, without letting go. */
  async function hold(settings: Record<string, unknown>, id = "key-1") {
    const ev = keyEvent(id, settings);

    await action.onWillAppear(ev);
    void action.onKeyDown(ev);
    await vi.advanceTimersByTimeAsync(0);

    return ev;
  }

  it("goes on after 400 ms, four times a second, until it is let go", async () => {
    const ev = await hold(ADD);

    await vi.advanceTimersByTimeAsync(400 + 249);
    expect(asked()).toEqual([15]);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked()).toEqual([15, 20]);
    await vi.advanceTimersByTimeAsync(250);
    expect(asked()).toEqual([15, 20, 25]);

    await action.onKeyUp(ev);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked()).toEqual([15, 20, 25]);
  });

  it("moves a gallon car one gallon at a time", async () => {
    bankWholeGallons(3);

    const ev = await hold({ ...ADD, amount: 1 });

    // 12 and 13 bank 3 gal again, 14 lands on 4 at 600 ms; then each repeat lands at once.
    await vi.advanceTimersByTimeAsync(600);
    expect(asked()).toEqual([12, 13, 14]);
    await vi.advanceTimersByTimeAsync(50 + 2 * 250);
    await action.onKeyUp(ev);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(asked()).toEqual([12, 13, 14, 18, 22, 26]);
    expect(sim.values?.bank).toBeCloseTo(7 * GALLON, 5);
  });

  it.each([
    "set-fuel-amount",
    "clear-fuel",
    "toggle-fuel-fill",
    "toggle-autofuel",
    "lap-margin-increase",
    "lap-margin-decrease",
  ])("%s asks once", async (mode) => {
    await hold({ ...ADD, mode });
    await vi.advanceTimersByTimeAsync(5_000);

    expect(asked()).toHaveLength(1);
  });

  it.each([
    ["its settings change", (ev: never) => action.onDidReceiveSettings(ev)],
    ["it leaves the deck", (ev: never) => action.onWillDisappear(ev)],
  ])("stops when %s", async (_name, end) => {
    const ev = await hold(ADD);

    await vi.advanceTimersByTimeAsync(200);
    await end(ev);
    await vi.advanceTimersByTimeAsync(5_000);

    expect(asked()).toEqual([15]);
  });

  it("stops by itself after 15 s, in case its release was missed", async () => {
    await hold({ ...ADD, amount: 1 });
    await vi.advanceTimersByTimeAsync(15_000);

    const { length } = asked();

    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked()).toHaveLength(length);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("safety timeout"));
  });

  it("goes on while another is let go", async () => {
    const add = await hold(ADD);

    await hold({ ...ADD, mode: "reduce-fuel", amount: 1 }, "key-2");
    await action.onKeyUp(add);
    await vi.advanceTimersByTimeAsync(650);

    // The Add, the Reduce, and the Reduce's first repeat.
    expect(asked()).toEqual([15, 14, 13]);
  });
});

describe("the Fuel black box (#818)", () => {
  const ADD = { mode: "add-fuel", amount: 5, unit: "l" };
  const BOX = ["blackBoxLapTiming", "blackBoxFuel"];
  let action: FuelService;

  beforeEach(() => {
    action = new FuelService(logger);
    deck.bind(...BOX);
  });

  it.each([
    [{ ...ADD, showBlackBox: true }, [BOX, 15]],
    [{ ...ADD, showBlackBox: "true" }, [BOX, 15]],
    [{ ...ADD, showBlackBox: "false" }, [15]],
    [ADD, [15]],
    [{ mode: "lap-margin-increase", showBlackBox: true }, [BOX, "pit.fuelMargin.increase"]],
  ])("%j sends %j: the box first, so that the value is seen to change", async (settings, expected) => {
    await tap(action, settings);

    expect(asked()).toEqual(expected);
  });

  it("is tapped key by key when it is a SimHub role (#962)", async () => {
    deck.bindToSimHub("blackBoxFuel");
    deck.startSimHub();
    await tap(action, { ...ADD, showBlackBox: true });

    expect(asked()).toEqual([...BOX, 15]);
  });

  it("is left out while SimHub can't be reached, and the value still changes (#962)", async () => {
    deck.bindToSimHub("blackBoxFuel");
    await tap(action, { ...ADD, showBlackBox: true });

    expect(asked()).toEqual([15]);
  });

  it("not going out doesn't keep the value from changing", async () => {
    deck.tapSequence.mockResolvedValue(false);
    await tap(action, { ...ADD, showBlackBox: true });

    expect(asked()).toEqual([BOX, 15]);
  });

  it("shows once for a held key", async () => {
    const ev = keyEvent("key-1", { ...ADD, showBlackBox: true });

    await action.onWillAppear(ev);
    void action.onKeyDown(ev);
    await vi.advanceTimersByTimeAsync(1_000);
    await action.onKeyUp(ev);

    expect(asked()).toEqual([BOX, 15, 20, 25]);
  });
});

// #1794 WI 2: the keypad `unit` seed is written through `seedSettings` onto the
// newest record, decided on the delivered payload, and the action reads the
// record after its writes. Each race runs over a host whose sends settle at
// once and one whose sends settle only when released: a synthetic delayed
// settlement, which keeps the handler parked in its awaited write while newer
// events queue behind it, so a PI change can arrive before the plugin's write
// is reflected.
describe("settings writes onto the newest record (#1928)", () => {
  const STAMP = "3.10.0";

  // The host settles its sends in real time.
  beforeEach(() => vi.useRealTimers());

  /** The plugin has a version from now on, which a new key is stamped with. */
  async function startStamping(): Promise<void> {
    deck.stop();
    deck = await NeutralDeck.start({ commander: sim.commander, version: STAMP });
    sim.connect(deck);
  }

  /** The settings the key is drawn from: the newest the action holds. */
  function drawn(action: FuelService, host: OrderedActionHost) {
    return parseFuelServiceSettings(action["getContextSettings"](host.context.id));
  }

  describe("unitSeed", () => {
    it("is null for a payload that is not a settings object", () => {
      expect(unitSeed(undefined)).toBeNull();
      expect(unitSeed(null)).toBeNull();
      expect(unitSeed("auto")).toBeNull();
      expect(unitSeed([])).toBeNull();
    });

    it("is null for a payload that stores a unit, an empty string included", () => {
      expect(unitSeed({ unit: "g" })).toBeNull();
      expect(unitSeed({ mode: "add-fuel", unit: "" })).toBeNull();
    });

    it("adds auto for a payload with no mode and l for one with a mode, keeping the record's keys", () => {
      expect(unitSeed({})?.({ flagsOverlay: true })).toEqual({ flagsOverlay: true, unit: "auto" });
      expect(unitSeed({ mode: "add-fuel" })?.({ mode: "add-fuel", amount: 5 })).toEqual({
        mode: "add-fuel",
        amount: 5,
        unit: "l",
      });
    });

    it("takes its value from the payload, never from the record it runs on", () => {
      expect(unitSeed({})?.({ mode: "add-fuel" })).toEqual({ mode: "add-fuel", unit: "auto" });
      expect(unitSeed({ mode: "add-fuel" })?.({})).toEqual({ unit: "l" });
    });

    it("writes nothing once the record stores a unit", () => {
      expect(unitSeed({})?.({ unit: "k" })).toBeUndefined();
      expect(unitSeed({ mode: "add-fuel" })?.({ unit: "" })).toBeUndefined();
    });
  });

  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    describe("keypad unit seed", () => {
      it("a fresh key whose PI sets a Mode during the appear gets auto, not l", async () => {
        const action = new FuelService(logger);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ mode: "add-fuel" });
        await host.drain();

        expect(host.stored).toEqual({ mode: "add-fuel", unit: "auto" });
        expect(action["getContextSettings"](host.context.id)).toEqual(host.stored);
        // Drawn from the record: the PI's payload carried no unit, which with
        // a Mode would parse to the legacy liters.
        expect(drawn(action, host)).toMatchObject({ mode: "add-fuel", unit: "auto" });
        host.expectNoHandlerErrors();
      });

      it("a legacy key (a Mode, no unit) keeps liters", async () => {
        const action = new FuelService(logger);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ mode: "add-fuel", amount: 5 });
        await host.drain();

        expect(host.sent).toEqual([{ mode: "add-fuel", amount: 5, unit: "l" }]);
        expect(drawn(action, host)?.unit).toBe("l");
        host.expectNoHandlerErrors();
      });

      it("a PI whole-form write without the seed, after the seed was written, gets it back", async () => {
        const action = new FuelService(logger);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([{ unit: "auto" }]);

        // The PI's view predates the seed.
        host.piWrite({ mode: "set-fuel-amount", amount: 20 });
        await host.drain();

        expect(host.sent).toEqual([{ unit: "auto" }, { mode: "set-fuel-amount", amount: 20, unit: "auto" }]);
        expect(host.stored).toEqual({ mode: "set-fuel-amount", amount: 20, unit: "auto" });
        expect(drawn(action, host)?.unit).toBe("auto");
        host.expectNoHandlerErrors();
      });

      it("never overwrites a stored unit, and keeps one the PI picked during the appear", async () => {
        const action = new FuelService(logger);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ mode: "add-fuel", unit: "g" });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(host.stored).toEqual({ mode: "add-fuel", unit: "g" });
        expect(drawn(action, host)?.unit).toBe("g");

        host.disappear();
        host.appear({ mode: "add-fuel", unit: "k" });
        await host.drain();

        expect(host.sent).toEqual([]);
        expect(drawn(action, host)?.unit).toBe("k");
        host.expectNoHandlerErrors();
      });

      it("keeps the stamp, the seed and a PI change made during the appear", async () => {
        await startStamping();
        const action = new FuelService(logger);
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({});
        host.piWrite({ mode: "add-fuel", amount: 3 });
        await host.drain();

        expect(host.stored).toEqual({ mode: "add-fuel", amount: 3, unit: "auto", addedWithVersion: STAMP });
        expect(drawn(action, host)).toMatchObject({ mode: "add-fuel", amount: 3, unit: "auto" });
        expect(logger.warn).not.toHaveBeenCalled();
        host.expectNoHandlerErrors();
      });
    });

    describe("dial", () => {
      /** The dial surface, its lifecycle members spied. */
      function spyDialSurface(action: FuelService) {
        const surface = action["dialSurface"];

        return {
          willAppear: vi.spyOn(surface, "willAppear").mockResolvedValue(undefined),
          didReceiveSettings: vi.spyOn(surface, "didReceiveSettings").mockResolvedValue(undefined),
        };
      }

      it("seeds no unit on a dial", async () => {
        const action = new FuelService(logger);
        spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({});
        await host.drain();

        expect(host.sent).toEqual([]);
        host.expectNoHandlerErrors();
      });

      it("hands the dial surface the record, which holds the stamp the PI's payload lacks", async () => {
        await startStamping();
        const action = new FuelService(logger);
        const surface = spyDialSurface(action);
        const host = new OrderedActionHost(action, { surface: "dial", holdSends });

        host.appear({ dial: { mode: "add-amount" } });
        await host.drain();

        expect(surface.willAppear).toHaveBeenCalledExactlyOnceWith(
          host.context,
          expect.objectContaining({ addedWithVersion: STAMP }),
        );

        // A PI whole-form write from a view older than the stamp.
        host.piWrite({ dial: { mode: "fill-to" } });
        await host.drain();

        expect(host.stored).toEqual({ dial: { mode: "fill-to" }, addedWithVersion: STAMP });
        expect(surface.didReceiveSettings).toHaveBeenLastCalledWith(
          host.context,
          expect.objectContaining({ addedWithVersion: STAMP, dial: expect.objectContaining({ mode: "fill-to" }) }),
        );
        host.expectNoHandlerErrors();
      });
    });
  });
});
