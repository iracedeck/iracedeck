import type {
  IDeckActionContext,
  IDeckActionHandler,
  IDeckDialRotateEvent,
  IDeckEvent,
  IDeckSendToPluginEvent,
  IDeckTouchTapEvent,
  PressShape,
} from "@iracedeck/deck-core";
import { describe, expect, expectTypeOf, it, type MockInstance, vi } from "vitest";
import { z } from "zod";

import type { UsageCounter } from "./recorder.js";
import type { KeyedUsageActionDescriptor } from "./types.js";
import { createFakeClock, createRecorder } from "./usage-fakes.test-support.js";
import { describeContext, withUsageCounting } from "./with-usage-counting.js";

const Settings = z.object({
  mode: z.enum(["add-fuel", "clear-fuel"]).default("add-fuel"),
  amount: z.number().min(0).max(100).default(5),
  title: z.string().default(""),
  dial: z.object({ setting: z.enum(["volume", "balance"]).default("volume") }).default({ setting: "volume" }),
});

const DESCRIPTOR: KeyedUsageActionDescriptor = {
  key: "fuel-service",
  settings: Settings,
  mode: "mode",
  dialMode: "dial.setting",
};

function context(id: string, dial = false, extra: Partial<IDeckActionContext> = {}): IDeckActionContext {
  return {
    id,
    deviceId: "deck-a",
    deviceType: 7,
    isDial: () => dial,
    isKey: () => !dial,
    ...extra,
  } as IDeckActionContext;
}

const ev = (id = "ctx-1", settings: unknown = {}, dial = false): IDeckEvent<unknown> => ({
  action: context(id, dial),
  payload: { settings },
});

const rotateEv = (ticks: number, id = "ctx-1"): IDeckDialRotateEvent<unknown> => ({
  action: context(id, true),
  payload: { settings: {}, ticks, pressed: false },
});

const touchEv = (id = "ctx-1"): IDeckTouchTapEvent<unknown> => ({
  action: context(id, true),
  payload: { settings: {}, tapPos: [0, 0], hold: false },
});

const piEv = (id = "ctx-1"): IDeckSendToPluginEvent => ({
  action: context(id),
  message: { event: "effectiveSettingsRequest", version: 1 },
});

/** A wrapped no-op handler over a real recorder. */
function setup() {
  const clock = createFakeClock();
  const recorder = createRecorder(clock);
  const wrapped = withUsageCounting<unknown>({}, DESCRIPTOR, recorder);

  return { clock, recorder, wrapped };
}

describe("withUsageCounting — forwarding every IDeckActionHandler member", () => {
  type Member = keyof IDeckActionHandler<unknown>;

  const MEMBERS = [
    "keyPressShape",
    "dialPressShape",
    "touchPressShape",
    "onWillAppear",
    "onWillDisappear",
    "onDidReceiveSettings",
    "onKeyDown",
    "onKeyUp",
    "onDialRotate",
    "onDialDown",
    "onDialUp",
    "onTouchTap",
    "onSendToPlugin",
  ] as const satisfies readonly Member[];

  it("lists every member of the interface (a member added later fails this typecheck)", () => {
    expectTypeOf<Member>().toEqualTypeOf<(typeof MEMBERS)[number]>();
  });

  it("the wrapper has exactly the interface's members as keys", () => {
    const { recorder } = setup();
    const wrapped = withUsageCounting({}, DESCRIPTOR, recorder);

    expect(Object.keys(wrapped).sort()).toEqual([...MEMBERS].sort());
  });

  it("calls every member on the original handler, with the same event, `this` and result", () => {
    const { recorder } = setup();
    const thisSeen: Partial<Record<Member, unknown>> = {};
    const results = Object.fromEntries(MEMBERS.map((m) => [m, Promise.resolve()])) as Record<Member, Promise<void>>;
    const keyShape: PressShape = { kind: "tap" };
    const dialShape: PressShape = { kind: "none" };
    const touchShape: PressShape = { kind: "long" };

    class Handler implements IDeckActionHandler<unknown> {
      keyPressShape(): PressShape {
        thisSeen.keyPressShape = this;

        return keyShape;
      }
      dialPressShape(): PressShape {
        thisSeen.dialPressShape = this;

        return dialShape;
      }
      touchPressShape(): PressShape {
        thisSeen.touchPressShape = this;

        return touchShape;
      }
      onWillAppear(): Promise<void> {
        thisSeen.onWillAppear = this;

        return results.onWillAppear;
      }
      onWillDisappear(): Promise<void> {
        thisSeen.onWillDisappear = this;

        return results.onWillDisappear;
      }
      onDidReceiveSettings(): Promise<void> {
        thisSeen.onDidReceiveSettings = this;

        return results.onDidReceiveSettings;
      }
      onKeyDown(): Promise<void> {
        thisSeen.onKeyDown = this;

        return results.onKeyDown;
      }
      onKeyUp(): Promise<void> {
        thisSeen.onKeyUp = this;

        return results.onKeyUp;
      }
      onDialRotate(): Promise<void> {
        thisSeen.onDialRotate = this;

        return results.onDialRotate;
      }
      onDialDown(): Promise<void> {
        thisSeen.onDialDown = this;

        return results.onDialDown;
      }
      onDialUp(): Promise<void> {
        thisSeen.onDialUp = this;

        return results.onDialUp;
      }
      onTouchTap(): Promise<void> {
        thisSeen.onTouchTap = this;

        return results.onTouchTap;
      }
      onSendToPlugin(): Promise<void> {
        thisSeen.onSendToPlugin = this;

        return results.onSendToPlugin;
      }
    }

    const handler = new Handler();
    const spies = Object.fromEntries(MEMBERS.map((m) => [m, vi.spyOn(handler, m)])) as unknown as Record<
      Member,
      MockInstance
    >;
    const wrapped = withUsageCounting(handler, DESCRIPTOR, recorder);
    const e = ev();
    const rotate = rotateEv(3);
    const touch = touchEv();
    const pi = piEv();

    expect(wrapped.keyPressShape!(e)).toBe(keyShape);
    expect(wrapped.dialPressShape!(e)).toBe(dialShape);
    expect(wrapped.touchPressShape!(touch)).toBe(touchShape);
    expect(wrapped.onWillAppear!(e)).toBe(results.onWillAppear);
    expect(wrapped.onDidReceiveSettings!(e)).toBe(results.onDidReceiveSettings);
    expect(wrapped.onKeyDown!(e)).toBe(results.onKeyDown);
    expect(wrapped.onKeyUp!(e)).toBe(results.onKeyUp);
    expect(wrapped.onDialRotate!(rotate)).toBe(results.onDialRotate);
    expect(wrapped.onDialDown!(e)).toBe(results.onDialDown);
    expect(wrapped.onDialUp!(e)).toBe(results.onDialUp);
    expect(wrapped.onTouchTap!(touch)).toBe(results.onTouchTap);
    expect(wrapped.onWillDisappear!(e)).toBe(results.onWillDisappear);
    expect(wrapped.onSendToPlugin!(pi)).toBe(results.onSendToPlugin);

    for (const member of MEMBERS) {
      expect(spies[member], member).toHaveBeenCalledTimes(1);
      expect(thisSeen[member], member).toBe(handler);
    }

    expect(spies.onDialRotate).toHaveBeenCalledWith(rotate);
    expect(spies.onTouchTap).toHaveBeenCalledWith(touch);
    expect(spies.onKeyDown).toHaveBeenCalledWith(e);
    expect(spies.onWillAppear).toHaveBeenCalledWith(e);
    expect(spies.onSendToPlugin).toHaveBeenCalledWith(pi);
  });

  it("a synchronous throw of the handler reaches the caller unchanged, after the press is counted", () => {
    const { recorder } = setup();
    const boom = new Error("boom");
    const wrapped = withUsageCounting<unknown>(
      {
        onKeyDown: () => {
          throw boom;
        },
      },
      DESCRIPTOR,
      recorder,
    );

    expect(() => wrapped.onKeyDown!(ev())).toThrow(boom);
    expect(recorder.aggregate.presses).toHaveLength(1);
  });

  it("a member the handler lacks: the counting members resolve, the others stay undefined", async () => {
    const { wrapped } = setup();

    expect(wrapped.keyPressShape).toBeUndefined();
    expect(wrapped.dialPressShape).toBeUndefined();
    expect(wrapped.touchPressShape).toBeUndefined();
    expect(wrapped.onKeyUp).toBeUndefined();
    expect(wrapped.onDialUp).toBeUndefined();
    expect(wrapped.onSendToPlugin).toBeUndefined();

    await expect(wrapped.onWillAppear!(ev())).resolves.toBeUndefined();
    await expect(wrapped.onDidReceiveSettings!(ev())).resolves.toBeUndefined();
    await expect(wrapped.onKeyDown!(ev())).resolves.toBeUndefined();
    await expect(wrapped.onDialDown!(ev("d", {}, true))).resolves.toBeUndefined();
    await expect(wrapped.onDialRotate!(rotateEv(1))).resolves.toBeUndefined();
    await expect(wrapped.onTouchTap!(touchEv())).resolves.toBeUndefined();
    await expect(wrapped.onWillDisappear!(ev())).resolves.toBeUndefined();
  });
});

describe("withUsageCounting — counting", () => {
  it("counts a press per surface, under the context's mode", () => {
    const { recorder, wrapped } = setup();

    void wrapped.onWillAppear!(ev("key-1", { mode: "clear-fuel" }));
    void wrapped.onWillAppear!(ev("dial-1", { dial: { setting: "balance" } }, true));
    void wrapped.onKeyDown!(ev("key-1"));
    void wrapped.onKeyDown!(ev("key-1"));
    void wrapped.onDialDown!(ev("dial-1", {}, true));
    void wrapped.onTouchTap!(touchEv("dial-1"));

    expect(recorder.aggregate.presses).toEqual(
      expect.arrayContaining([
        { action: "fuel-service", mode: "clear-fuel", surface: "key", length: "no-session", count: 2 },
        { action: "fuel-service", mode: "balance", surface: "dial", length: "no-session", count: 1 },
        { action: "fuel-service", mode: "balance", surface: "touch", length: "no-session", count: 1 },
      ]),
    );
    expect(recorder.aggregate.presses).toHaveLength(3);
  });

  it("adds the absolute ticks of each rotation", () => {
    const { recorder, wrapped } = setup();

    void wrapped.onWillAppear!(ev("dial-1", {}, true));
    void wrapped.onDialRotate!(rotateEv(3, "dial-1"));
    void wrapped.onDialRotate!(rotateEv(-4, "dial-1"));

    expect(recorder.aggregate.dialTicks).toEqual([
      { action: "fuel-service", mode: "volume", length: "no-session", ticks: 7 },
    ]);
  });

  it("registers a context it has not seen appear from the press's own event", () => {
    const { recorder, wrapped } = setup();

    void wrapped.onKeyDown!(ev("late", { mode: "clear-fuel" }));

    expect(recorder.knowsContext("late")).toBe(true);
    expect(recorder.aggregate.presses[0]).toMatchObject({ mode: "clear-fuel", count: 1 });
    expect(recorder.aggregate.layout).toHaveLength(1);
  });

  it("a Property Inspector message (#1864) counts nothing and registers no context", async () => {
    const clock = createFakeClock();
    const recorder = createRecorder(clock);
    const onSendToPlugin = vi.fn(async () => {});
    const wrapped = withUsageCounting<unknown>({ onSendToPlugin }, DESCRIPTOR, recorder);

    await wrapped.onSendToPlugin!(piEv("pi-only"));

    expect(onSendToPlugin).toHaveBeenCalledTimes(1);
    expect(recorder.knowsContext("pi-only")).toBe(false);
    expect(recorder.aggregate.presses).toEqual([]);
    expect(recorder.aggregate.layout).toEqual([]);

    // The positive control: a press on the same context does register and count.
    void wrapped.onKeyDown!(ev("pi-only"));

    expect(recorder.knowsContext("pi-only")).toBe(true);
    expect(recorder.aggregate.presses).toHaveLength(1);
  });

  it("re-registers on onDidReceiveSettings, so a later press counts under the new mode", () => {
    const { recorder, wrapped } = setup();

    void wrapped.onWillAppear!(ev("k", { mode: "add-fuel" }));
    void wrapped.onDidReceiveSettings!(ev("k", { mode: "clear-fuel" }));
    void wrapped.onKeyDown!(ev("k"));

    expect(recorder.aggregate.presses).toEqual([
      { action: "fuel-service", mode: "clear-fuel", surface: "key", length: "no-session", count: 1 },
    ]);
    // The context appeared in both modes that day.
    expect(recorder.aggregate.layout.map((l) => l.mode).sort()).toEqual(["add-fuel", "clear-fuel"]);
  });

  it("forgets a context on onWillDisappear (a press after it re-registers from the event)", () => {
    const { recorder, wrapped } = setup();

    void wrapped.onWillAppear!(ev("k"));
    expect(recorder.knowsContext("k")).toBe(true);

    void wrapped.onWillDisappear!(ev("k"));
    expect(recorder.knowsContext("k")).toBe(false);
  });

  /** A counter that is off, logging every read and call; `contextSeen` and `contextDisappeared` are no-ops. */
  function offCounter() {
    const log = { reads: 0, touched: [] as string[], deferred: [] as Array<() => unknown> };
    const counter = new Proxy({} as UsageCounter, {
      get(_target, property) {
        if (property === "enabled") {
          log.reads += 1;

          return false;
        }

        log.touched.push(String(property));

        if (property === "contextSeen")
          return (_context: string, describe: () => unknown) => log.deferred.push(describe);

        if (property === "contextDisappeared") return () => {};

        return () => {
          throw new Error(`touched ${String(property)}`);
        };
      },
    });

    return { log, counter };
  }

  it("off: a press, a turn or a touch is one read of `enabled`, and nothing else touched", () => {
    const { log, counter } = offCounter();
    const handler = { onKeyDown: vi.fn(async () => {}) };
    const wrapped = withUsageCounting<unknown>(handler, DESCRIPTOR, counter);

    void wrapped.onKeyDown!(ev());
    void wrapped.onDialDown!(ev());
    void wrapped.onDialRotate!(rotateEv(2));
    void wrapped.onTouchTap!(touchEv());

    expect(log.reads).toBe(4);
    expect(log.touched).toEqual([]);
    expect(handler.onKeyDown).toHaveBeenCalledTimes(1);
  });

  it("off: an appear, a settings change and a disappear reach the recorder, the description deferred and unparsed", () => {
    const { log, counter } = offCounter();
    const safeParse = vi.spyOn(Settings, "safeParse");
    const handler = { onWillAppear: vi.fn(async () => {}) };
    const wrapped = withUsageCounting<unknown>(handler, DESCRIPTOR, counter);

    try {
      void wrapped.onWillAppear!(ev("k", { mode: "add-fuel" }));
      void wrapped.onDidReceiveSettings!(ev("k", { mode: "clear-fuel" }));
      void wrapped.onWillDisappear!(ev("k"));

      expect(log.touched).toEqual(["contextSeen", "contextSeen", "contextDisappeared"]);
      expect(safeParse).not.toHaveBeenCalled();
      expect(handler.onWillAppear).toHaveBeenCalledTimes(1);

      // Called later (an opt-in), the description reads the event as it was.
      expect(log.deferred[1]()).toMatchObject({ context: "k", mode: "clear-fuel", settings: { mode: "clear-fuel" } });
      expect(safeParse).toHaveBeenCalledTimes(1);
    } finally {
      safeParse.mockRestore();
    }
  });

  it("off: the deferred description reads a copy of the settings, not what the handler did to them", () => {
    const { log, counter } = offCounter();
    const handler = {
      onWillAppear: vi.fn(async (event: IDeckEvent<unknown>) => {
        (event.payload.settings as { mode: string }).mode = "clear-fuel";
      }),
    };
    const wrapped = withUsageCounting<unknown>(handler, DESCRIPTOR, counter);

    void wrapped.onWillAppear!(ev("k", { mode: "add-fuel" }));

    expect(log.deferred[0]()).toMatchObject({ mode: "add-fuel" });
  });

  it("off then on: a context that appeared while off counts under the mode it was last given", () => {
    const { recorder, wrapped } = setup();

    recorder.enabled = false;
    void wrapped.onWillAppear!(ev("k", { mode: "add-fuel" }));
    void wrapped.onDidReceiveSettings!(ev("k", { mode: "clear-fuel" }));
    void wrapped.onKeyDown!(ev("k", { mode: "clear-fuel" }));
    expect(recorder.aggregate.presses).toEqual([]);
    expect(recorder.aggregate.layout).toEqual([]);

    recorder.enabled = true;
    recorder.recordLiveContexts();
    void wrapped.onKeyDown!(ev("k", { mode: "add-fuel" }));

    expect(recorder.aggregate.presses).toEqual([
      { action: "fuel-service", mode: "clear-fuel", surface: "key", length: "no-session", count: 1 },
    ]);
    expect(recorder.aggregate.layout.map((l) => l.mode)).toEqual(["clear-fuel"]);
  });

  it("off then on: a context that left while off is not on the deck", () => {
    const { recorder, wrapped } = setup();

    void wrapped.onWillAppear!(ev("k"));
    recorder.enabled = false;
    void wrapped.onWillDisappear!(ev("k"));

    expect(recorder.knowsContext("k")).toBe(false);
  });

  it("off records nothing into a real recorder; on (the positive control) records", () => {
    const { recorder, wrapped } = setup();

    recorder.enabled = false;
    void wrapped.onWillAppear!(ev("k"));
    void wrapped.onKeyDown!(ev("k"));
    expect(recorder.aggregate.presses).toEqual([]);
    expect(recorder.aggregate.layout).toEqual([]);

    recorder.enabled = true;
    void wrapped.onKeyDown!(ev("k"));
    expect(recorder.aggregate.presses).toHaveLength(1);
  });

  it("a throwing recorder never reaches the handler: the press always happens", async () => {
    const countingFailed = vi.fn();
    const counter: UsageCounter = {
      enabled: true,
      knowsContext: () => true,
      contextSeen: () => {
        throw new Error("seen");
      },
      contextAppeared: () => {
        throw new Error("appear");
      },
      contextDisappeared: () => {
        throw new Error("disappear");
      },
      press: () => {
        throw new Error("press");
      },
      dialTicks: () => {
        throw new Error("ticks");
      },
      countingFailed,
    };
    const handler = {
      onWillAppear: vi.fn(async () => {}),
      onWillDisappear: vi.fn(async () => {}),
      onKeyDown: vi.fn(async () => {}),
      onDialDown: vi.fn(async () => {}),
      onDialRotate: vi.fn(async () => {}),
      onTouchTap: vi.fn(async () => {}),
    };
    const wrapped = withUsageCounting<unknown>(handler, DESCRIPTOR, counter);

    await wrapped.onWillAppear!(ev());
    await wrapped.onKeyDown!(ev());
    await wrapped.onDialDown!(ev());
    await wrapped.onDialRotate!(rotateEv(1));
    await wrapped.onTouchTap!(touchEv());
    await wrapped.onWillDisappear!(ev());

    for (const member of Object.values(handler)) expect(member).toHaveBeenCalledTimes(1);

    expect(countingFailed).toHaveBeenCalledTimes(6);
  });
});

describe("describeContext", () => {
  it("reads the key mode, the surface, the device and the reportable settings", () => {
    expect(describeContext(ev("k", { mode: "clear-fuel", amount: 12, title: "SECRET" }), DESCRIPTOR)).toEqual({
      context: "k",
      action: "fuel-service",
      mode: "clear-fuel",
      surface: "key",
      deviceType: 7,
      deviceId: "deck-a",
      settings: { mode: "clear-fuel", amount: 12, "dial.setting": "volume" },
    });
  });

  it("a dial reads the dial mode path, and falls back to the key mode without one", () => {
    expect(describeContext(ev("d", {}, true), DESCRIPTOR).mode).toBe("volume");
    expect(describeContext(ev("d", { mode: "clear-fuel" }, true), { ...DESCRIPTOR, dialMode: undefined }).mode).toBe(
      "clear-fuel",
    );
  });

  it("an action with no mode path reports `-`", () => {
    expect(describeContext(ev(), { key: "black-box", settings: Settings }).mode).toBe("-");
  });

  it("settings that do not parse report no settings and an `other` mode", () => {
    const appearance = describeContext(ev("k", { mode: "nonsense" }), DESCRIPTOR);

    expect(appearance.mode).toBe("other");
    expect(appearance.settings).toEqual({});
  });

  it("a mode path that resolves to no closed list reports `other`", () => {
    expect(describeContext(ev("k", { title: "x" }), { ...DESCRIPTOR, mode: "title" }).mode).toBe("other");
  });

  describe("a dial with no mode field (`dialMode: null`)", () => {
    const NO_DIAL_MODE: KeyedUsageActionDescriptor = { ...DESCRIPTOR, dialMode: null };

    it("reports `-` on the dial, never the key's mode", () => {
      expect(describeContext(ev("d", { mode: "clear-fuel" }, true), NO_DIAL_MODE).mode).toBe("-");
    });

    it("leaves the key reading its own mode, and the settings reported as before", () => {
      const key = describeContext(ev("k", { mode: "clear-fuel" }), NO_DIAL_MODE);

      expect(key.mode).toBe("clear-fuel");
      expect(describeContext(ev("d", { mode: "clear-fuel" }, true), NO_DIAL_MODE).settings).toEqual(key.settings);
    });

    it("control: the same dial with the path absent falls back to the key's mode", () => {
      expect(describeContext(ev("d", { mode: "clear-fuel" }, true), { ...DESCRIPTOR, dialMode: undefined }).mode).toBe(
        "clear-fuel",
      );
    });
  });

  describe("the action's own migration (`migrate`)", () => {
    /** Renames a legacy `fuel-off` to `clear-fuel`, as an action's migration would. */
    const migrate = vi.fn((raw: unknown, _surface: "key" | "dial"): unknown => {
      const record = (raw ?? {}) as Record<string, unknown>;

      return record.mode === "fuel-off" ? { ...record, mode: "clear-fuel" } : { ...record };
    });
    const MIGRATING: KeyedUsageActionDescriptor = { ...DESCRIPTOR, migrate };

    it("control: without it, the legacy value reports no settings and `other`", () => {
      const appearance = describeContext(ev("k", { mode: "fuel-off", amount: 12 }), DESCRIPTOR);

      expect(appearance.mode).toBe("other");
      expect(appearance.settings).toEqual({});
    });

    it("is applied before the parse: the legacy value reports what the action reads", () => {
      const appearance = describeContext(ev("k", { mode: "fuel-off", amount: 12 }), MIGRATING);

      expect(appearance.mode).toBe("clear-fuel");
      expect(appearance.settings).toMatchObject({ mode: "clear-fuel", amount: 12 });
    });

    it("receives the settings as delivered, and the surface", () => {
      migrate.mockClear();
      describeContext(ev("d", { mode: "fuel-off" }, true), MIGRATING);
      describeContext(ev("k"), MIGRATING);

      expect(migrate.mock.calls).toEqual([
        [{ mode: "fuel-off" }, "dial"],
        [{}, "key"],
      ]);
    });

    it("a throwing migration is contained by the wrapper: the press happens and the failure is reported", async () => {
      const recorder = createRecorder(createFakeClock());
      const countingFailed = vi.spyOn(recorder, "countingFailed");
      const onKeyDown = vi.fn(async () => {});
      const throwing: KeyedUsageActionDescriptor = {
        ...DESCRIPTOR,
        migrate: () => {
          throw new Error("migrate");
        },
      };
      const wrapped = withUsageCounting<unknown>({ onKeyDown }, throwing, recorder);

      recorder.enabled = true;
      await wrapped.onKeyDown!(ev("k"));

      expect(onKeyDown).toHaveBeenCalledTimes(1);
      expect(countingFailed).toHaveBeenCalledTimes(1);
      expect(recorder.aggregate.presses).toEqual([]);
    });
  });
});
