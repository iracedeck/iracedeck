import { silentLogger } from "@iracedeck/logger";
import {
  all,
  any,
  bySetting,
  type CommandOrigin,
  one,
  SIM_INTENTS,
  type SimIntent,
  type SimRouteTable,
} from "@iracedeck/sim-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { keybind, keybindAnyKeys, keybindBy, keybindFixed, keybindKeys } from "./comm-descriptor.js";
import {
  _resetSimCommander,
  type BindingGuard,
  createRoutedCommander,
  getSimCommander,
  initializeSimCommander,
  isAnyBindingMissing,
} from "./sim-commander.js";

const dispatcher = vi.hoisted(() => ({
  tap: vi.fn<(key: string, isStillWanted: () => boolean) => Promise<boolean>>(),
  hold: vi.fn<(id: string, key: string, isStillWanted: () => boolean) => Promise<boolean>>(),
  release: vi.fn<(id: string) => Promise<void>>(),
  isConfigured: vi.fn<(key: string) => boolean>(),
}));

vi.mock("./binding-dispatcher.js", () => ({ getBindingDispatcher: () => dispatcher }));

const origin: CommandOrigin = { contextId: "key-1" };
const TOGGLE = "tractionControl.toggle";
const UP = "tractionControl.slot1.increase";
const DOWN = "tractionControl.slot1.decrease";
const OTHER = "tractionControl.slot2.increase";

/** Every intent on a binding named after it, but for what `routes` says. */
function tableWith(routes: Partial<SimRouteTable> = {}): SimRouteTable {
  const bindings = SIM_INTENTS.map((intent) => [intent, { method: "binding", binding: intent }]);

  return { ...Object.fromEntries(bindings), ...routes } as SimRouteTable;
}

beforeEach(() => {
  vi.resetAllMocks();
  dispatcher.tap.mockResolvedValue(true);
  dispatcher.hold.mockResolvedValue(true);
  dispatcher.release.mockResolvedValue(undefined);
  dispatcher.isConfigured.mockReturnValue(true);
});
afterEach(() => _resetSimCommander());

describe("the installed commander", () => {
  it("throws before there is one, and refuses a second", () => {
    const commander = createRoutedCommander(tableWith(), {} as never, silentLogger);

    expect(() => getSimCommander()).toThrow("not initialized");

    initializeSimCommander(commander);

    expect(getSimCommander()).toBe(commander);
    expect(() => initializeSimCommander(commander)).toThrow("already initialized");
  });
});

describe("createRoutedCommander", () => {
  const commander = createRoutedCommander(tableWith(), {} as never, silentLogger);

  it("taps a binding once, or once per step, all asked for at once so a later press lands behind them (#1911)", async () => {
    expect(await commander.send(UP, { origin })).toBe("sent");
    dispatcher.tap.mockClear();

    const steps = commander.send(UP, { origin, steps: 3 });
    const later = commander.send(DOWN, { origin });

    expect(await Promise.all([steps, later])).toEqual(["sent", "sent"]);
    expect(dispatcher.tap.mock.calls.map(([binding]) => binding)).toEqual([UP, UP, UP, DOWN]);
  });

  /** A dispatcher whose taps go out one by one, each asked at its turn whether it is still wanted. */
  function queuedTaps(send: () => boolean) {
    const pressed: string[] = [];
    let tail = Promise.resolve(true);

    dispatcher.tap.mockImplementation((binding: string, isWanted: () => boolean) => {
      tail = tail.then(async () => {
        if (!isWanted()) return false;

        pressed.push(binding);

        return send();
      });

      return tail;
    });

    return pressed;
  }

  it("answers not-sent when no step's tap went out", async () => {
    queuedTaps(() => false);

    expect(await commander.send(UP, { origin, steps: 3 })).toBe("not-sent");
  });

  it("asks before every step whether it is still wanted", async () => {
    const isStillWanted = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
    const pressed = queuedTaps(() => true);

    dispatcher.hold.mockImplementation(async (_id, _binding, isWanted) => isWanted());

    expect(await commander.send(UP, { origin, steps: 3, isStillWanted })).toBe("sent");
    expect(pressed).toEqual([UP]);
    expect(await commander.send(UP, { origin, isStillWanted: () => false })).toBe("not-sent");
    expect(await commander.send(UP, { origin, press: "hold", isStillWanted: () => false })).toBe("not-sent");
  });

  it("holds a binding for the key, and releases that key's", async () => {
    expect(await commander.send(UP, { origin, press: "hold" })).toBe("sent");
    await commander.release("key-1");

    expect(dispatcher.hold).toHaveBeenCalledWith("key-1", UP, expect.any(Function));
    expect(dispatcher.release).toHaveBeenCalledWith("key-1");
  });

  describe("a hold that must last a while", () => {
    const lasting = createRoutedCommander(
      tableWith({ [UP]: { method: "binding", binding: UP, minHoldMs: 100 } }),
      {} as never,
      silentLogger,
    );

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("is let go only then, counted from when its press went out", async () => {
      let pressed: ((isSent: boolean) => void) | undefined;

      dispatcher.hold.mockReturnValue(new Promise((resolve) => (pressed = resolve)));

      const sent = lasting.send(UP, { origin, press: "hold" });
      const released = lasting.release(origin.contextId);

      await vi.advanceTimersByTimeAsync(500);
      pressed?.(true);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(99);
      expect(dispatcher.release).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(dispatcher.release).toHaveBeenCalledExactlyOnceWith("key-1");
      await Promise.all([sent, released]);
    });

    it("is let go at once when it has lasted", async () => {
      await lasting.send(UP, { origin, press: "hold" });
      await vi.advanceTimersByTimeAsync(100);

      const released = lasting.release(origin.contextId);

      await vi.advanceTimersByTimeAsync(0);
      expect(dispatcher.release).toHaveBeenCalledOnce();
      await released;
    });

    it("leaves a press made before the release was due to that press's own release", async () => {
      await lasting.send(UP, { origin, press: "hold" });

      const first = lasting.release(origin.contextId);

      await vi.advanceTimersByTimeAsync(50);
      await lasting.send(UP, { origin, press: "hold" });
      await vi.advanceTimersByTimeAsync(500);
      await first;
      expect(dispatcher.release).not.toHaveBeenCalled();

      await lasting.release(origin.contextId);
      expect(dispatcher.release).toHaveBeenCalledOnce();
    });
  });

  it("says a hold whose press did not go out was not sent", async () => {
    dispatcher.hold.mockResolvedValue(false);

    expect(await commander.send(UP, { origin, press: "hold" })).toBe("not-sent");
  });

  it("hands an api or chat intent to its sender with the options, and gives its answer", async () => {
    const api = vi.fn(() => "waiting" as const);
    const chat = vi.fn(async () => "not-sent" as const);
    const routes = tableWith({ [UP]: { method: "api" }, [DOWN]: { method: "chat" } });
    const mixed = createRoutedCommander(routes, { [UP]: api, [DOWN]: chat } as never, silentLogger);
    const options = { origin, steps: 2 };

    expect(await mixed.send(UP, options)).toBe("waiting");
    expect(await mixed.send(DOWN, options)).toBe("not-sent");
    expect(api).toHaveBeenCalledWith(options);
    expect(mixed.routeOf(UP)).toEqual({ method: "api" });
    expect(dispatcher.tap).not.toHaveBeenCalled();
  });

  describe("a hold the sim's own code carries out", () => {
    const release = vi.fn();
    const held = (sender: () => unknown) =>
      createRoutedCommander(tableWith({ [UP]: { method: "api" } }), { [UP]: sender } as never, silentLogger);

    beforeEach(() => release.mockReset());

    it("ends with the key it was for, once", async () => {
      const api = held(() => ({ release }));

      expect(await api.send(UP, { origin, press: "hold" })).toBe("sent");
      await api.release("key-2");
      expect(release).not.toHaveBeenCalled();

      await api.release("key-1");
      await api.release("key-1");
      expect(release).toHaveBeenCalledTimes(1);
    });

    it("ends though releasing the key's binding fails, and is over when release is", async () => {
      let isOver = false;
      const api = held(() => ({
        release: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          isOver = true;
        },
      }));

      dispatcher.release.mockRejectedValue(new Error("no"));
      await api.send(UP, { origin, press: "hold" });
      await api.release("key-1");

      expect(isOver).toBe(true);
    });

    it("ends when the key is let go before the start has gone out", async () => {
      let start: ((hold: unknown) => void) | undefined;
      const api = held(() => new Promise((resolve) => (start = resolve)));
      const sent = api.send(UP, { origin, press: "hold" });
      const released = api.release("key-1");

      await vi.waitFor(() => expect(start).toBeDefined());
      start!({ release });
      await Promise.all([sent, released]);

      expect(release).toHaveBeenCalledTimes(1);
    });

    it("ends before the next one of the key starts, let go in between or not", async () => {
      const order: string[] = [];
      let count = 0;
      const api = held(async () => {
        const name = ++count;

        await Promise.resolve();
        order.push(`start ${name}`);

        return { release: () => void order.push(`end ${name}`) };
      });
      const press = () => api.send(UP, { origin, press: "hold" });

      await Promise.all([press(), api.release("key-1"), press(), press(), api.release("key-1")]);

      expect(order).toEqual(["start 1", "end 1", "start 2", "end 2", "start 3", "end 3"]);
    });

    it("does not start beside one that could not be ended", async () => {
      const starts = vi.fn(() => ({ release }));
      const api = held(starts);

      await api.send(UP, { origin, press: "hold" });
      release.mockRejectedValueOnce(new Error("busy"));
      expect(await api.send(UP, { origin, press: "hold" })).toBe("not-sent");
      expect(starts).toHaveBeenCalledTimes(1);

      await api.release("key-1");
      expect(release).toHaveBeenCalledTimes(2);
      expect(await api.send(UP, { origin, press: "hold" })).toBe("sent");
    });

    it("is ended by the next release when one failed", async () => {
      const api = held(() => ({ release }));

      release.mockRejectedValueOnce(new Error("busy"));
      await api.send(UP, { origin, press: "hold" });
      await api.release("key-1");
      await api.release("key-1");
      await api.release("key-1");

      expect(release).toHaveBeenCalledTimes(2);
    });

    it("has nothing to end when it did not start", async () => {
      const api = held(() => "waiting");

      expect(await api.send(UP, { origin, press: "hold" })).toBe("waiting");
      await expect(api.release("key-1")).resolves.toBeUndefined();
    });
  });

  it("sends nothing for an intent the sim can't carry out", async () => {
    const without = createRoutedCommander(tableWith({ [UP]: { method: "none" } }), {} as never, silentLogger);

    expect(await without.send(UP, { origin })).toBe("not-sent");
  });

  it("never rejects: a throw is logged and answered not-sent", async () => {
    const logger = { ...silentLogger, warn: vi.fn() };

    dispatcher.tap.mockRejectedValue(new Error("no keyboard"));

    expect(await createRoutedCommander(tableWith(), {} as never, logger).send(UP, { origin })).toBe("not-sent");
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("no keyboard"));
  });
});

describe("isAnyBindingMissing", () => {
  const missing = (...intents: SimIntent[]): void => {
    dispatcher.isConfigured.mockImplementation((key) => !intents.includes(key as SimIntent));
  };

  beforeEach(() => {
    initializeSimCommander(createRoutedCommander(tableWith({ [OTHER]: { method: "api" } }), {} as never, silentLogger));
  });

  it.each([
    ["one that is set", one(TOGGLE), [], false],
    ["one that is not", one(TOGGLE), [TOGGLE], true],
    ["one that needs no binding", one(OTHER), [OTHER], false],
    ["all, with one not set", all(UP, DOWN), [DOWN], true],
    ["all set", all(UP, DOWN), [TOGGLE], false],
    ["any, with one set", any(UP, DOWN), [DOWN], false],
    ["any, with none set", any(UP, DOWN), [UP, DOWN], true],
  ] as const)("%s", (_label, commands, unset, expected) => {
    missing(...unset);

    expect(isAnyBindingMissing(commands, {})).toBe(expected);
  });

  it.each([
    ["the binding it names", keybind(UP), [UP], true],
    ["one of all it names", keybindKeys([UP, DOWN]), [DOWN], true],
    ["one of any it names", keybindAnyKeys([UP, DOWN]), [DOWN], false],
    ["each of any it names", keybindAnyKeys([UP, DOWN]), [UP, DOWN], true],
    ["one another setting picks", keybindBy("direction", { increase: UP, decrease: DOWN }), [UP], true],
    ["no binding, for a mode that needs none", keybindFixed(), [UP], false],
  ] as const)("reads a mode's own descriptor: %s", (_label, own, unset, expected) => {
    missing(...unset);

    expect(isAnyBindingMissing(own, { direction: "increase" })).toBe(expected);
  });

  it("asks for the intent another setting picks", () => {
    const commands = bySetting("direction", { increase: UP, decrease: DOWN });

    missing(DOWN);

    expect(isAnyBindingMissing(commands, { direction: "increase" })).toBe(false);
    expect(isAnyBindingMissing(commands, { direction: "decrease" })).toBe(true);
    expect(isAnyBindingMissing(commands, { direction: "sideways" })).toBe(false);
    expect(isAnyBindingMissing(commands, undefined)).toBe(false);
  });
});

describe("a guarded binding", () => {
  const guard = vi.fn<BindingGuard>();
  const commander = createRoutedCommander(tableWith(), {} as never, silentLogger, { guards: { [UP]: guard } });

  it("is pressed when the guard says so, and answers what the guard answers", async () => {
    let go = (): void => {};

    guard.mockImplementation((_options, guarded) => {
      go = () => void guarded.press();

      return "waiting";
    });

    expect(await commander.send(UP, { origin, steps: 2 })).toBe("waiting");
    expect(dispatcher.tap).not.toHaveBeenCalled();

    go();
    await vi.waitFor(() => expect(dispatcher.tap).toHaveBeenCalledTimes(2));
  });

  it("is not asked again whether it is wanted once the guard presses it", async () => {
    guard.mockImplementation((_options, guarded) => guarded.press());
    dispatcher.tap.mockImplementation(async (_key, isWanted) => isWanted());

    expect(await commander.send(UP, { origin, isStillWanted: () => false })).toBe("sent");
  });

  it("is never held once its key was let go while the guard kept it waiting", async () => {
    let go!: () => Promise<unknown>;
    let isWanted!: () => boolean;

    guard.mockImplementation(({ isStillWanted }, guarded) => {
      go = guarded.press;
      isWanted = isStillWanted!;

      return "waiting";
    });

    await commander.send(UP, { origin, press: "hold" });
    expect(isWanted()).toBe(true);

    await commander.release("key-2");
    expect(isWanted()).toBe(true);

    await commander.release("key-1");
    expect(isWanted()).toBe(false);
    expect(await go()).toBe("not-sent");
    expect(dispatcher.hold).not.toHaveBeenCalled();

    // The next press of the key is a hold of its own.
    await commander.send(UP, { origin, press: "hold" });
    expect(await go()).toBe("sent");
    expect(dispatcher.hold).toHaveBeenCalledTimes(1);
  });

  it("is told whether it is still bound", async () => {
    guard.mockImplementation((_options, guarded) => {
      dispatcher.isConfigured.mockReturnValue(false);

      return guarded.isBound() ? "sent" : "waiting";
    });

    expect(await commander.send(UP, { origin })).toBe("waiting");
  });

  it("is asked for an unset binding too, whose press the dispatcher turns away", async () => {
    dispatcher.isConfigured.mockReturnValue(false);
    dispatcher.tap.mockResolvedValue(false);
    guard.mockImplementation((_options, guarded) => guarded.press());

    expect(await commander.send(UP, { origin })).toBe("not-sent");
    expect(guard).toHaveBeenCalledTimes(1);
    expect(dispatcher.tap).toHaveBeenCalledTimes(1);
  });

  it("leaves every other binding alone", async () => {
    expect(await commander.send(DOWN, { origin })).toBe("sent");
    expect(guard).not.toHaveBeenCalled();
  });

  it("answers not-sent for a guard that throws", async () => {
    guard.mockImplementation(() => {
      throw new Error("no waiter");
    });

    expect(await commander.send(UP, { origin })).toBe("not-sent");
  });
});

describe("progress", () => {
  it("is nothing for a sim whose commands take no time", () => {
    const commander = createRoutedCommander(tableWith(), {} as never, silentLogger);

    expect(commander.progressOf("key-1")).toEqual({ isWaiting: false, underWaySince: null });
    expect(() => commander.onProgress(() => {})()).not.toThrow();
  });

  it("is the sim's own otherwise", () => {
    const stop = vi.fn();
    const progress = {
      progressOf: vi.fn(() => ({ isWaiting: true, underWaySince: 5 })),
      onProgress: vi.fn(() => stop),
    };
    const commander = createRoutedCommander(tableWith(), {} as never, silentLogger, { progress });
    const listener = vi.fn();

    expect(commander.progressOf("key-1")).toEqual({ isWaiting: true, underWaySince: 5 });
    expect(progress.progressOf).toHaveBeenCalledWith("key-1");
    commander.onProgress(listener)();
    expect(progress.onProgress).toHaveBeenCalledWith(listener);
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
