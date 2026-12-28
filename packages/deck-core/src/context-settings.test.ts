import { type ILogger, silentLogger } from "@iracedeck/logger";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  arrivalEventFields,
  CONTEXT_EVENT_WAIT_LIMIT_MS,
  type ContextEventArrival,
  type ContextEventKind,
  ContextEventOrder,
} from "./context-event-order.js";
import { ContextSettings, type ContextSettingsUpdater, firstAddOnlyViolation } from "./context-settings.js";
import type { IDeckActionContext, IDeckEvent } from "./types.js";

type Settings = Record<string, unknown>;

type MockLogger = ILogger & { debug: ReturnType<typeof vi.fn>; warn: ReturnType<typeof vi.fn> };

function createLogger(): MockLogger {
  return {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } as unknown as MockLogger;
}

type SetSettings = (settings: Record<string, unknown>) => Promise<void>;

/** A fake action context whose `setSettings` records every write. */
function fakeAction(id: string, setSettings = vi.fn<SetSettings>(async () => undefined)) {
  const action: IDeckActionContext = {
    id,
    setImage: async () => undefined,
    setTitle: async () => undefined,
    setSettings,
    isKey: () => true,
    isDial: () => false,
    setFeedback: async () => undefined,
    setFeedbackLayout: async () => undefined,
    setTriggerDescription: async () => undefined,
    dialCanvas: () => null,
    setDialCanvas: async () => undefined,
    sendToPropertyInspector: async () => undefined,
  };

  return { action, setSettings };
}

/** An event for `action` carrying `settings`, superseded when `superseded()` says so. */
function event(
  action: IDeckActionContext,
  settings: unknown,
  superseded?: () => boolean,
): IDeckEvent<Record<string, unknown>> {
  return {
    action,
    payload: { settings: settings as Record<string, unknown> },
    ...(superseded ? { isSuperseded: superseded } : {}),
  };
}

const addMarker: ContextSettingsUpdater = (s) => (s.marker === 1 ? undefined : { ...s, marker: 1 });

/** An updater that sets `key` to `value`, or writes nothing when the record already has it. */
function put(key: string, value: unknown): ContextSettingsUpdater {
  return (s) => (s[key] === value ? undefined : { ...s, [key]: value });
}

function gate(): { promise: Promise<void>; open: () => void } {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { promise, open };
}

/** What a delivered event's handler runs after (appear, settings) or before (disappear) the record's own step. */
type HandlerBody = (ev: IDeckEvent<Settings>) => Promise<void> | void;

/**
 * A deck host over the real `ContextEventOrder`, as an adapter wires it, with
 * one `ContextSettings` driven the way `BaseAction` drives it: `appear` on a
 * `willAppear`, `receive` on a `didReceiveSettings`, `disappear` on a
 * `willDisappear`. Each event is built when its task runs, with the frame's
 * settings and the arrival's fields (`arrivalEventFields`). The host stores
 * each context's settings as one whole object and applies every plugin write
 * the moment it is sent, in order; while {@link holdSends} is set, a send's
 * promise does not settle until {@link releaseSends} (a send that hangs).
 */
class OrderedHost {
  readonly logger = createLogger();
  readonly settings = new ContextSettings(this.logger);
  readonly stored = new Map<string, Settings>();
  /** Every plugin write, in the order it was sent. */
  readonly sent: Settings[] = [];
  holdSends = false;
  /** When true, every plugin write comes back as a `didReceiveSettings` carrying it (#1794). */
  echo = false;
  /**
   * When set, the next delivered lifecycle event's handler awaits it before
   * its `ContextSettings` call: an action that awaits before calling `super`
   * (#1824).
   */
  holdNextBeforeRecord: Promise<void> | undefined;

  private readonly order = new ContextEventOrder(silentLogger);
  private readonly held: (() => void)[] = [];
  private readonly handlerErrors: unknown[] = [];

  /** The key appears with `settings` stored on it. */
  appear(context: string, settings: Settings, body?: HandlerBody): void {
    this.stored.set(context, structuredClone(settings));
    this.deliver(context, "willAppear", body);
  }

  /** The Property Inspector writes its whole form: the host stores it and tells the plugin. */
  piWrite(context: string, settings: Settings, body?: HandlerBody): void {
    this.stored.set(context, structuredClone(settings));
    this.deliver(context, "didReceiveSettings", body);
  }

  disappear(context: string, body?: HandlerBody): void {
    this.deliver(context, "willDisappear", body);
  }

  /** A key press, whose handler is `body`. */
  input(context: string, body: HandlerBody): void {
    this.deliver(context, "keyDown", body);
  }

  /**
   * Ulanzi's promotion: one `step:*` arrival whose task calls the handler's
   * disappear and then its appear, both carrying the step's arrival fields.
   * The appear carries the settings the host holds when the step runs, as the
   * Ulanzi adapter re-delivers its cached settings for the context.
   */
  promote(context: string): void {
    this.track(
      this.order.enqueue(context, "step:promoteToEncoder", (arrival) => {
        const settings = structuredClone(this.stored.get(context) ?? {});

        this.settings.disappear(this.event(context, settings, arrival));
        this.settings.appear(this.event(context, settings, arrival));
      }),
    );
  }

  /** Settle every held send. */
  releaseSends(): void {
    for (const release of this.held.splice(0)) release();
  }

  /** Fails the test on a handler that threw after the write it asserts. */
  expectNoHandlerErrors(): void {
    expect(this.handlerErrors).toEqual([]);
  }

  /** The handler errors so far, taken, for a test whose handler throws on purpose. */
  takeHandlerErrors(): unknown[] {
    return this.handlerErrors.splice(0);
  }

  private deliver(context: string, kind: ContextEventKind, body: HandlerBody | undefined): void {
    // The frame's settings, as the host sends them at arrival.
    const settings = structuredClone(this.stored.get(context) ?? {});
    const before = this.holdNextBeforeRecord;

    this.holdNextBeforeRecord = undefined;
    this.track(
      this.order.enqueue(context, kind, async (arrival) => {
        const ev = this.event(context, settings, arrival);

        if (before !== undefined) await before;

        if (kind === "willAppear") this.settings.appear(ev);

        if (kind === "didReceiveSettings") await this.settings.receive(ev);

        await body?.(ev);

        if (kind === "willDisappear") this.settings.disappear(ev);
      }),
    );
  }

  private event(context: string, settings: Settings, arrival: ContextEventArrival): IDeckEvent<Settings> {
    return { action: this.actionFor(context), payload: { settings }, ...arrivalEventFields(arrival) };
  }

  private track(result: Promise<void> | undefined): void {
    void result?.catch((error: unknown) => {
      this.handlerErrors.push(error);
    });
  }

  private actionFor(context: string): IDeckActionContext {
    return {
      ...fakeAction(context).action,
      setSettings: async (settings) => {
        this.stored.set(context, structuredClone(settings));
        this.sent.push(structuredClone(settings));

        if (this.echo) this.deliver(context, "didReceiveSettings", undefined);

        if (this.holdSends) await new Promise<void>((resolve) => this.held.push(resolve));
      },
    };
  }
}

describe("ContextSettings", () => {
  describe("the record", () => {
    it("starts at the appear's settings, is replaced by a settings change and dropped on disappear", async () => {
      const settings = new ContextSettings();
      const { action } = fakeAction("ctx");

      expect(settings.get("ctx")).toBeUndefined();

      settings.appear(event(action, { mode: "a" }));

      expect(settings.get("ctx")).toEqual({ mode: "a" });

      await settings.receive(event(action, { mode: "b" }));

      expect(settings.get("ctx")).toEqual({ mode: "b" });

      settings.disappear(event(action, {}));

      expect(settings.get("ctx")).toBeUndefined();
    });

    it("is kept per context", () => {
      const settings = new ContextSettings();

      settings.appear(event(fakeAction("a").action, { mode: "a" }));
      settings.appear(event(fakeAction("b").action, { mode: "b" }));
      settings.disappear(event(fakeAction("a").action, {}));

      expect(settings.get("a")).toBeUndefined();
      expect(settings.get("b")).toEqual({ mode: "b" });
    });

    it("records settings that are not an object as none", () => {
      const settings = new ContextSettings();

      settings.appear(event(fakeAction("ctx").action, undefined));

      expect(settings.get("ctx")).toEqual({});
    });
  });

  describe("update", () => {
    it("writes what the updater computes from the record, not from the event's payload", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, { mode: "a" }));
      await settings.update(event(action, {}), (s) => ({ ...s, stamped: true }));

      // The event's own payload is stale and empty; the write carries the record.
      const written = await settings.update(event(action, { stale: true }), addMarker);

      expect(written).toBe(true);
      expect(setSettings).toHaveBeenLastCalledWith({ mode: "a", stamped: true, marker: 1 });
      expect(settings.get("ctx")).toEqual({ mode: "a", stamped: true, marker: 1 });
    });

    it("hands the updater the record itself, read-only, and never the event's payload", async () => {
      const settings = new ContextSettings();
      const { action } = fakeAction("ctx");
      const seen: unknown[] = [];

      settings.appear(event(action, { mode: "a" }));
      await settings.update(event(action, { mode: "stale" }), (s) => {
        seen.push(s);

        return undefined;
      });

      expect(seen).toEqual([{ mode: "a" }]);
    });

    it("writes nothing and resolves false when the updater returns undefined", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, { marker: 1 }));

      await expect(settings.update(event(action, {}), addMarker)).resolves.toBe(false);
      expect(setSettings).not.toHaveBeenCalled();
    });

    it.each([
      ["never appeared", (s: ContextSettings) => s],
      [
        "has disappeared",
        (s: ContextSettings) => {
          s.appear(event(fakeAction("ctx").action, {}));
          s.disappear(event(fakeAction("ctx").action, {}));

          return s;
        },
      ],
    ])("writes nothing for a context that %s, logged at debug", async (_case, prepare) => {
      const logger = createLogger();
      const settings = prepare(new ContextSettings(logger));
      const { action, setSettings } = fakeAction("ctx");
      const updater = vi.fn(addMarker);

      await expect(settings.update(event(action, {}), updater)).resolves.toBe(false);
      expect(updater).not.toHaveBeenCalled();
      expect(setSettings).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("ctx skipped: it has no settings record"));
    });

    it("sets the record before the write is awaited, so two writes in one tick both reach the host", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, {}));

      const first = settings.update(event(action, {}), (s) => ({ ...s, a: 1 }));

      expect(settings.get("ctx")).toEqual({ a: 1 });

      const second = settings.update(event(action, {}), (s) => ({ ...s, b: 2 }));

      await Promise.all([first, second]);

      expect(setSettings.mock.calls.map(([s]) => s)).toEqual([{ a: 1 }, { a: 1, b: 2 }]);
    });

    it("on a rejected write warns, keeps the record, resolves false, and the next write carries the change", async () => {
      const logger = createLogger();
      const settings = new ContextSettings(logger);
      const setSettings = vi.fn<SetSettings>().mockRejectedValueOnce(new Error("socket closed"));
      const { action } = fakeAction("ctx", setSettings);

      setSettings.mockResolvedValue(undefined);
      settings.appear(event(action, {}));

      await expect(settings.update(event(action, {}), (s) => ({ ...s, a: 1 }))).resolves.toBe(false);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Failed to write settings for ctx"));
      expect(settings.get("ctx")).toEqual({ a: 1 });

      await expect(settings.update(event(action, {}), (s) => ({ ...s, b: 2 }))).resolves.toBe(true);
      expect(setSettings).toHaveBeenLastCalledWith({ a: 1, b: 2 });
    });

    it("lets an updater's own throw reach the caller and writes nothing", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, { mode: "a" }));

      await expect(
        settings.update(event(action, {}), () => {
          throw new Error("bad updater");
        }),
      ).rejects.toThrow("bad updater");
      expect(setSettings).not.toHaveBeenCalled();
      expect(settings.get("ctx")).toEqual({ mode: "a" });
    });
  });

  describe("a superseded write", () => {
    /**
     * The record's own event is overtaken too: a newer settings event has
     * arrived that the record has not yet taken, which is what parks a write
     * (#1824). A hand-built appear without a probe counts as not superseded.
     */
    const overtaken = (): boolean => true;

    it("is parked, not written, and the record is left alone", async () => {
      const logger = createLogger();
      const settings = new ContextSettings(logger);
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, { mode: "a" }, overtaken));

      await expect(
        settings.update(
          event(action, {}, () => true),
          addMarker,
        ),
      ).resolves.toBe(false);
      expect(setSettings).not.toHaveBeenCalled();
      expect(settings.get("ctx")).toEqual({ mode: "a" });
      expect(settings.parkedCount).toBe(1);
      expect(logger.debug).toHaveBeenCalledWith(expect.stringContaining("ctx parked"));
    });

    it("is parked even when the older record already holds the change, and re-applied onto newer settings that lack it", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");
      const updater = vi.fn(addMarker);

      // The record already holds the marker, but newer settings have arrived:
      // judging the stale record would read "no change" and drop the update.
      settings.appear(event(action, { marker: 1 }, overtaken));
      await settings.update(
        event(action, {}, () => true),
        updater,
      );

      expect(settings.parkedCount).toBe(1);
      expect(updater).not.toHaveBeenCalled();

      // Its re-run on B, which holds the marker but is itself superseded by C,
      // parks again rather than ending there.
      await settings.receive(event(action, { marker: 1, mode: "b" }, () => true));

      expect(setSettings).not.toHaveBeenCalled();
      expect(settings.parkedCount).toBe(1);

      // C lacks the marker (a PI writing from an older view): the update is
      // re-applied onto it.
      await settings.receive(event(action, { mode: "c" }, () => false));

      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "c", marker: 1 });
      expect(settings.parkedCount).toBe(0);
    });

    it("is written when its isSuperseded says false", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, {}));

      await expect(
        settings.update(
          event(action, {}, () => false),
          addMarker,
        ),
      ).resolves.toBe(true);
      expect(setSettings).toHaveBeenCalledWith({ marker: 1 });
    });

    it("is re-run on the newer settings when they are received, in the order parked", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, { mode: "a" }, overtaken));
      await settings.update(
        event(action, {}, () => true),
        (s) => ({ ...s, first: 1 }),
      );
      await settings.update(
        event(action, {}, () => true),
        (s) => ({ ...s, second: 2 }),
      );

      await settings.receive(event(action, { mode: "b" }));

      expect(setSettings.mock.calls.map(([s]) => s)).toEqual([
        { mode: "b", first: 1 },
        { mode: "b", first: 1, second: 2 },
      ]);
      expect(settings.get("ctx")).toEqual({ mode: "b", first: 1, second: 2 });
      expect(settings.parkedCount).toBe(0);
    });

    it("whose updater finds its change in the newer settings writes nothing on the re-run", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, {}, overtaken));
      await settings.update(
        event(action, {}, () => true),
        addMarker,
      );
      await settings.receive(event(action, { marker: 1 }));

      expect(setSettings).not.toHaveBeenCalled();
      expect(settings.parkedCount).toBe(0);
    });

    it("parks again when the settings event it is re-run on is itself superseded", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, {}, overtaken));
      await settings.update(
        event(action, {}, () => true),
        addMarker,
      );
      await settings.receive(event(action, { mode: "b" }, () => true));

      expect(setSettings).not.toHaveBeenCalled();
      expect(settings.parkedCount).toBe(1);

      await settings.receive(event(action, { mode: "c" }));

      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "c", marker: 1 });
    });

    it.each([
      ["a disappear", (s: ContextSettings, action: IDeckActionContext) => s.disappear(event(action, {}))],
      ["a re-appear", (s: ContextSettings, action: IDeckActionContext) => s.appear(event(action, {}))],
    ])("is dropped by %s, never re-run on a later settings change", async (_case, drop) => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");
      const updater = vi.fn(addMarker);

      settings.appear(event(action, {}, overtaken));
      await settings.update(
        event(action, {}, () => true),
        updater,
      );
      drop(settings, action);

      expect(settings.parkedCount).toBe(0);

      settings.appear(event(action, {}));
      await settings.receive(event(action, { mode: "b" }));

      // Never run: parked without running, then dropped.
      expect(updater).not.toHaveBeenCalled();
      expect(setSettings).not.toHaveBeenCalled();
    });

    it("is kept per context: another context's settings change re-runs nothing", async () => {
      const settings = new ContextSettings();
      const first = fakeAction("a");
      const second = fakeAction("b");

      settings.appear(event(first.action, {}, overtaken));
      settings.appear(event(second.action, {}));
      await settings.update(
        event(first.action, {}, () => true),
        addMarker,
      );
      await settings.receive(event(second.action, { mode: "b" }));

      expect(first.setSettings).not.toHaveBeenCalled();
      expect(second.setSettings).not.toHaveBeenCalled();
      expect(settings.parkedCount).toBe(1);
    });

    it("whose updater throws on the re-run is warned, and the others still run", async () => {
      const logger = createLogger();
      const settings = new ContextSettings(logger);
      const { action, setSettings } = fakeAction("ctx");
      // A superseded write is parked without being run, so its first run is the re-run.
      const throwsOnRerun: ContextSettingsUpdater = () => {
        throw new Error("bad updater");
      };

      settings.appear(event(action, {}, overtaken));
      await settings.update(
        event(action, {}, () => true),
        throwsOnRerun,
      );
      await settings.update(
        event(action, {}, () => true),
        addMarker,
      );

      await expect(settings.receive(event(action, {}))).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("A parked settings write for ctx failed"));
      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ marker: 1 });
    });
  });

  describe("the record's probe (#1824)", () => {
    it("an absent probe counts as not superseded: a write from a superseded event is written at once", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      // A hand-built appear carries no isSuperseded.
      settings.appear(event(action, { mode: "a" }));

      await expect(
        settings.update(
          event(action, {}, () => true),
          addMarker,
        ),
      ).resolves.toBe(true);
      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "a", marker: 1 });
      expect(settings.parkedCount).toBe(0);
    });

    it("is the received event's, so a write from an event the received one overtook is written onto it at once", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, { mode: "a" }, () => true));
      await settings.receive(event(action, { mode: "b" }, () => false));

      await expect(
        settings.update(
          event(action, {}, () => true),
          addMarker,
        ),
      ).resolves.toBe(true);
      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "b", marker: 1 });
    });

    it("is not moved by a plugin write: the record still parks while its delivered event is overtaken", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");
      let overtaken = false;
      const appeared = event(action, { mode: "a" }, () => overtaken);

      settings.appear(appeared);
      // Another event writes first, one without a probe: a write that moved the
      // record's probe to its own event's would leave none, and the second write
      // would not park.
      await settings.update(event(action, {}), (s) => ({ ...s, first: 1 }));
      overtaken = true;
      await settings.update(appeared, (s) => ({ ...s, second: 2 }));

      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "a", first: 1 });
      expect(settings.parkedCount).toBe(1);
    });

    it("is dropped by a disappear, so a re-appear without one writes a superseded event's write at once", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, {}, () => true));
      settings.disappear(event(action, {}));
      settings.appear(event(action, { mode: "b" }));

      await expect(
        settings.update(
          event(action, {}, () => true),
          addMarker,
        ),
      ).resolves.toBe(true);
      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "b", marker: 1 });
    });
  });

  describe("a write from an ended appearance (#1824)", () => {
    it("is dropped: nothing written, nothing parked, logged at debug, and it resolves false", async () => {
      const logger = createLogger();
      const settings = new ContextSettings(logger);
      const { action, setSettings } = fakeAction("ctx");
      const updater = vi.fn(addMarker);

      settings.appear(event(action, { mode: "a" }, () => true));

      await expect(
        settings.update({ ...event(action, {}, () => true), hasAppearanceEnded: () => true }, updater),
      ).resolves.toBe(false);
      expect(updater).not.toHaveBeenCalled();
      expect(setSettings).not.toHaveBeenCalled();
      expect(settings.parkedCount).toBe(0);
      expect(settings.get("ctx")).toEqual({ mode: "a" });
      expect(logger.debug).toHaveBeenCalledWith(
        "Settings write for ctx dropped: it comes from an appearance that has ended",
      );
    });

    it("is written as usual when its hasAppearanceEnded says false", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, {}));

      await expect(settings.update({ ...event(action, {}), hasAppearanceEnded: () => false }, addMarker)).resolves.toBe(
        true,
      );
      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ marker: 1 });
    });

    it("finds no record first when the context has disappeared, and says so", async () => {
      const logger = createLogger();
      const settings = new ContextSettings(logger);
      const { action } = fakeAction("ctx");

      settings.appear(event(action, {}));
      settings.disappear(event(action, {}));

      await expect(settings.update({ ...event(action, {}), hasAppearanceEnded: () => true }, addMarker)).resolves.toBe(
        false,
      );
      expect(logger.debug).toHaveBeenCalledExactlyOnceWith(
        "Settings write for ctx skipped: it has no settings record (not live)",
      );
    });
  });

  describe("the add-only check (#1794)", () => {
    it.each([
      ["a top-level add", { a: 1 }, { a: 1, b: 2 }],
      ["a nested add onto a stored object", { dial: { mode: "x" } }, { dial: { mode: "x", setting: "y" } }],
      ["an equal array", { tires: [1, 2] }, { tires: [1, 2], more: true }],
      ["an equal nested array", { dial: { list: ["a"] } }, { dial: { list: ["a"] } }],
      ["an unchanged result", { a: 1, dial: {} }, { a: 1, dial: {} }],
      ["an add over a key held as undefined, which counts as absent (#1927)", { a: 1, b: undefined }, { a: 1, b: "x" }],
      ["a key held as undefined, dropped", { a: 1, dial: { b: undefined } }, { a: 1, dial: {} }],
    ])("passes %s", (_case, current, next) => {
      expect(firstAddOnlyViolation(current, next)).toBeUndefined();
    });

    it.each([
      ["a changed top-level value", { a: 1, b: 2 }, { a: 1, b: 3 }, "b"],
      ["a dropped top-level key", { a: 1, b: 2 }, { a: 1 }, "b"],
      ["a changed nested value", { dial: { mode: "x" } }, { dial: { mode: "y" } }, "dial.mode"],
      ["a dropped nested key", { dial: { mode: "x", setting: "s" } }, { dial: { mode: "x" } }, "dial.setting"],
      ["a changed array", { tires: [1, 2] }, { tires: [1] }, "tires"],
      ["an object replaced by a primitive", { dial: { mode: "x" } }, { dial: "x" }, "dial"],
      ["a primitive replaced by an object", { dial: "x" }, { dial: { mode: "x" } }, "dial"],
      ["a value turned undefined", { a: 1 }, { a: undefined }, "a"],
    ])("names the first key path of %s", (_case, current, next, path) => {
      expect(firstAddOnlyViolation(current, next as Settings)).toBe(path);
    });

    it("names the first offending key in the record's own key order", () => {
      expect(firstAddOnlyViolation({ a: 1, b: { c: 1 }, d: 1 }, { a: 1, b: { c: 2 } })).toBe("b.c");
    });

    // #1927's second read: a key that stores "" or null for unset may be
    // filled at a path the seed declares, and nowhere else.
    describe("declared fills (#1927)", () => {
      it.each([
        ["an empty string at a top-level path", { a: "" }, { a: "x" }, ["a"]],
        ["null at a top-level path", { a: null }, { a: "x" }, ["a"]],
        ["an empty string at a nested path", { dial: { mode: "" } }, { dial: { mode: "camera" } }, ["dial.mode"]],
        ["null at a nested path", { dial: { mode: null } }, { dial: { mode: "camera" } }, ["dial.mode"]],
        ["null replaced by an object", { dial: null }, { dial: { mode: "camera" } }, ["dial"]],
        ["a declared path left as it is", { a: "" }, { a: "", b: 1 }, ["a"]],
        ["a declared path the record lacks", { a: 1 }, { a: 1, b: "x" }, ["b"]],
      ])("passes %s", (_case, current, next, fills) => {
        expect(firstAddOnlyViolation(current, next, fills)).toBeUndefined();
      });

      it.each([
        ["an empty string at an undeclared path", { a: "" }, { a: "x" }, [], "a"],
        ["null at an undeclared path", { a: null }, { a: "x" }, ["b"], "a"],
        ["a real value at a declared path", { a: "y" }, { a: "x" }, ["a"], "a"],
        [
          "a nested real value at a declared path",
          { dial: { mode: "orbit" } },
          { dial: { mode: "camera" } },
          ["dial.mode"],
          "dial.mode",
        ],
        ["zero at a declared path: only null and an empty string are fillable", { a: 0 }, { a: 1 }, ["a"], "a"],
        ["false at a declared path", { a: false }, { a: true }, ["a"], "a"],
        ["a declared path dropped rather than replaced", { a: "", b: 1 }, { b: 1 }, ["a"], "a"],
        [
          "a sibling of a declared path",
          { dial: { mode: "", setting: "s" } },
          { dial: { mode: "camera", setting: "t" } },
          ["dial.mode"],
          "dial.setting",
        ],
        ["the parent of a declared path", { dial: { mode: "" } }, { dial: "camera" }, ["dial.mode"], "dial"],
        ["an empty parent of a declared path", { dial: "" }, { dial: { mode: "camera" } }, ["dial.mode"], "dial"],
        ["a top-level key of a nested declared path's name", { mode: "" }, { mode: "camera" }, ["dial.mode"], "mode"],
        [
          "a top-level key literally named as a nested declared path",
          { "dial.mode": "" },
          { "dial.mode": "camera" },
          ["dial.mode"],
          "dial.mode",
        ],
        ["a declared path's empty value set to undefined", { a: "" }, { a: undefined }, ["a"], "a"],
        [
          "a declared path's null set to undefined",
          { dial: { mode: null } },
          { dial: { mode: undefined } },
          ["dial.mode"],
          "dial.mode",
        ],
        ["a declared path's null swapped for an empty string", { a: null }, { a: "" }, ["a"], "a"],
        ["a declared path's empty string swapped for null", { a: "" }, { a: null }, ["a"], "a"],
      ])("names %s", (_case, current, next, fills, path) => {
        expect(firstAddOnlyViolation(current as Settings, next as Settings, fills)).toBe(path);
      });
    });
  });

  describe("seed (#1794)", () => {
    const keyStyle: ContextSettingsUpdater = (s) =>
      s.keyStyle === undefined ? { ...s, keyStyle: "split" } : undefined;
    const overtaken = (): boolean => true;

    it("writes once, holds the seed, and writes nothing on a re-offer that finds its keys present", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");
      const seed = vi.fn(keyStyle);

      settings.appear(event(action, { mode: "a" }));

      await expect(settings.seed(event(action, { mode: "a" }), seed)).resolves.toBe(true);
      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "a", keyStyle: "split" });
      expect(settings.heldCount("ctx")).toBe(1);

      await settings.receive(event(action, { mode: "b", keyStyle: "legacy" }));

      expect(seed).toHaveBeenCalledTimes(2);
      expect(setSettings).toHaveBeenCalledOnce();
      expect(settings.get("ctx")).toEqual({ mode: "b", keyStyle: "legacy" });
    });

    it("re-adds its keys on every settings event that is not superseded and lacks them", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");

      settings.appear(event(action, {}));
      await settings.seed(event(action, {}), keyStyle);
      await settings.receive(event(action, { mode: "b" }));
      await settings.receive(event(action, { mode: "c" }));

      expect(setSettings.mock.calls.map(([s]) => s)).toEqual([
        { keyStyle: "split" },
        { mode: "b", keyStyle: "split" },
        { mode: "c", keyStyle: "split" },
      ]);
    });

    it("is not offered by a superseded settings event: the newer one offers it", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");
      const seed = vi.fn(keyStyle);

      settings.appear(event(action, {}));
      await settings.seed(event(action, {}), seed);
      seed.mockClear();
      await settings.receive(event(action, { mode: "b" }, () => true));

      expect(seed).not.toHaveBeenCalled();
      expect(setSettings).toHaveBeenCalledOnce();

      await settings.receive(event(action, { mode: "c" }, () => false));

      expect(seed).toHaveBeenCalledOnce();
      expect(setSettings).toHaveBeenLastCalledWith({ mode: "c", keyStyle: "split" });
    });

    it("offers the held seeds after the parked re-runs, in the order they were registered", async () => {
      const settings = new ContextSettings();
      const { action } = fakeAction("ctx");
      const order: string[] = [];
      const tracked =
        (name: string, updater: ContextSettingsUpdater): ContextSettingsUpdater =>
        (s) => {
          order.push(name);

          return updater(s);
        };

      settings.appear(event(action, {}));
      await settings.seed(event(action, {}), tracked("first seed", put("one", 1)));
      await settings.seed(event(action, {}), tracked("second seed", put("two", 2)));
      // A write parked behind a settings event the record has not yet taken.
      settings.appear(event(action, {}, overtaken));
      await settings.seed(event(action, {}, overtaken), tracked("first seed", put("one", 1)));
      await settings.seed(event(action, {}, overtaken), tracked("second seed", put("two", 2)));
      await settings.update(event(action, {}, overtaken), tracked("parked", put("parked", 1)));
      order.length = 0;

      await settings.receive(event(action, { mode: "b" }));

      expect(order).toEqual(["first seed", "second seed", "parked", "first seed", "second seed"]);
      expect(settings.get("ctx")).toEqual({ mode: "b", one: 1, two: 2, parked: 1 });
    });

    it("a superseded seed parks and is held: the parked re-run writes it, the re-offer finds it present", async () => {
      const settings = new ContextSettings();
      const { action, setSettings } = fakeAction("ctx");
      const seed = vi.fn(keyStyle);

      settings.appear(event(action, { mode: "a" }, overtaken));

      await expect(settings.seed(event(action, {}, overtaken), seed)).resolves.toBe(false);
      expect(seed).not.toHaveBeenCalled();
      expect(settings.parkedCount).toBe(1);
      expect(settings.heldCount("ctx")).toBe(1);

      await settings.receive(event(action, { mode: "b" }));

      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "b", keyStyle: "split" });
      expect(seed).toHaveBeenCalledTimes(2);
      expect(settings.parkedCount).toBe(0);
      expect(settings.heldCount("ctx")).toBe(1);
    });

    describe("the add-only check, enforced", () => {
      it.each([
        ["changes a top-level value", { mode: "a" }, (s: Settings) => ({ ...s, mode: "b" }), "mode"],
        ["drops a top-level key", { mode: "a", car: 1 }, (s: Settings) => ({ mode: s.mode }), "car"],
        [
          "changes a nested value",
          { dial: { mode: "x" } },
          (s: Settings) => ({ ...s, dial: { mode: "y", setting: "z" } }),
          "dial.mode",
        ],
        ["drops a nested key", { dial: { mode: "x", setting: "s" } }, () => ({ dial: { mode: "x" } }), "dial.setting"],
      ])("refuses a seed that %s: nothing written, the record unchanged, warned", async (_case, stored, seed, path) => {
        const logger = createLogger();
        const settings = new ContextSettings(logger);
        const { action, setSettings } = fakeAction("ctx");

        settings.appear(event(action, stored));

        await expect(settings.seed(event(action, stored), seed as ContextSettingsUpdater)).resolves.toBe(false);
        expect(setSettings).not.toHaveBeenCalled();
        expect(settings.get("ctx")).toEqual(stored);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
          `Settings seed for ctx refused: it would change or drop "${path}", and a seed may only add keys`,
        );
      });

      describe("declared fills (#1927)", () => {
        /** Fills `dial.mode` while it is absent, null or "": Camera Controls' reading of an unset Mode. */
        const dialModeFill: ContextSettingsUpdater = (s) => {
          const dial = (s.dial ?? {}) as Settings;

          if (dial.mode !== undefined && dial.mode !== null && dial.mode !== "") return undefined;

          return { ...s, dial: { ...dial, mode: "camera" } };
        };

        it.each([
          ["an empty string", ""],
          ["null", null],
        ])("fills a declared path holding %s", async (_case, stored) => {
          const logger = createLogger();
          const settings = new ContextSettings(logger);
          const { action, setSettings } = fakeAction("ctx");

          settings.appear(event(action, { dial: { mode: stored, setting: "s" } }));

          await expect(settings.seed(event(action, {}), dialModeFill, { fills: ["dial.mode"] })).resolves.toBe(true);
          expect(setSettings).toHaveBeenCalledExactlyOnceWith({ dial: { mode: "camera", setting: "s" } });
          expect(logger.warn).not.toHaveBeenCalled();
        });

        it.each([
          ["no options", undefined],
          ["no fills", {}],
          ["another path declared", { fills: ["dial.setting"] }],
        ])("refuses an empty string at an undeclared path (%s)", async (_case, options) => {
          const logger = createLogger();
          const settings = new ContextSettings(logger);
          const { action, setSettings } = fakeAction("ctx");

          settings.appear(event(action, { dial: { mode: "" } }));

          await expect(settings.seed(event(action, {}), dialModeFill, options)).resolves.toBe(false);
          expect(setSettings).not.toHaveBeenCalled();
          expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            'Settings seed for ctx refused: it would change or drop "dial.mode", and a seed may only add keys',
          );
        });

        it("refuses a real value at a declared path", async () => {
          const logger = createLogger();
          const settings = new ContextSettings(logger);
          const { action, setSettings } = fakeAction("ctx");
          const forced: ContextSettingsUpdater = (s) => ({ ...s, dial: { mode: "camera" } });

          settings.appear(event(action, { dial: { mode: "orbit" } }));

          await expect(settings.seed(event(action, {}), forced, { fills: ["dial.mode"] })).resolves.toBe(false);
          expect(setSettings).not.toHaveBeenCalled();
          expect(settings.get("ctx")).toEqual({ dial: { mode: "orbit" } });
          expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            'Settings seed for ctx refused: it would change or drop "dial.mode", and a seed may only add keys',
          );
        });

        it("refuses a sibling a seed rewrites beside its declared path", async () => {
          const logger = createLogger();
          const settings = new ContextSettings(logger);
          const { action, setSettings } = fakeAction("ctx");
          const overreach: ContextSettingsUpdater = (s) => ({ ...s, dial: { mode: "camera", setting: "t" } });

          settings.appear(event(action, { dial: { mode: "", setting: "s" } }));

          await expect(settings.seed(event(action, {}), overreach, { fills: ["dial.mode"] })).resolves.toBe(false);
          expect(setSettings).not.toHaveBeenCalled();
          expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
            'Settings seed for ctx refused: it would change or drop "dial.setting", and a seed may only add keys',
          );
        });

        it("keeps its fills on the held re-offer: a PI write storing an empty Mode is filled again", async () => {
          const settings = new ContextSettings();
          const { action, setSettings } = fakeAction("ctx");

          settings.appear(event(action, {}));
          await settings.seed(event(action, {}), dialModeFill, { fills: ["dial.mode"] });
          await settings.receive(event(action, { dial: { mode: "" }, other: 1 }));

          expect(setSettings.mock.calls.map(([written]) => written)).toEqual([
            { dial: { mode: "camera" } },
            { dial: { mode: "camera" }, other: 1 },
          ]);
        });
      });

      it("passes a nested add: dial.setting onto a stored dial", async () => {
        const settings = new ContextSettings();
        const { action, setSettings } = fakeAction("ctx");
        const dialSetting: ContextSettingsUpdater = (s) => {
          const dial = (s.dial ?? {}) as Settings;

          return dial.setting === undefined ? { ...s, dial: { ...dial, setting: "front" } } : undefined;
        };

        settings.appear(event(action, { dial: { mode: "adjust" } }));

        await expect(settings.seed(event(action, {}), dialSetting)).resolves.toBe(true);
        expect(setSettings).toHaveBeenCalledExactlyOnceWith({ dial: { mode: "adjust", setting: "front" } });
      });

      it("checks the held re-offer too: a seed its author did not foresee overwriting a value is refused there", async () => {
        const logger = createLogger();
        const settings = new ContextSettings(logger);
        const { action, setSettings } = fakeAction("ctx");
        // Writes `keyStyle: "split"` whenever it is not "split": add-only on a fresh key only.
        const careless: ContextSettingsUpdater = (s) =>
          s.keyStyle === "split" ? undefined : { ...s, keyStyle: "split" };

        settings.appear(event(action, {}));
        await settings.seed(event(action, {}), careless);
        await settings.receive(event(action, { keyStyle: "legacy" }));

        expect(setSettings).toHaveBeenCalledExactlyOnceWith({ keyStyle: "split" });
        expect(settings.get("ctx")).toEqual({ keyStyle: "legacy" });
        expect(logger.warn).toHaveBeenCalledWith(
          expect.stringContaining('refused: it would change or drop "keyStyle"'),
        );
      });

      it("warns a held seed's refusal once, and logs every later one at debug", async () => {
        const logger = createLogger();
        const settings = new ContextSettings(logger);
        const { action, setSettings } = fakeAction("ctx");
        const careless: ContextSettingsUpdater = (s) =>
          s.keyStyle === "split" ? undefined : { ...s, keyStyle: "split" };
        const line = 'Settings seed for ctx refused: it would change or drop "keyStyle", and a seed may only add keys';

        settings.appear(event(action, { keyStyle: "legacy" }));
        await settings.seed(event(action, { keyStyle: "legacy" }), careless);
        await settings.receive(event(action, { keyStyle: "legacy", mode: "a" }));
        await settings.receive(event(action, { keyStyle: "legacy", mode: "b" }));

        expect(setSettings).not.toHaveBeenCalled();
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(line);
        expect(logger.debug).toHaveBeenCalledWith(line);
        expect(vi.mocked(logger.debug).mock.calls.filter(([message]) => message === line)).toHaveLength(2);
      });

      it("warns a held seed's throw once, logs every later one at debug, and still offers the seeds behind it", async () => {
        const logger = createLogger();
        const settings = new ContextSettings(logger);
        const { action, setSettings } = fakeAction("ctx");
        let throws = false;
        const fragile: ContextSettingsUpdater = (s) => {
          if (throws) throw new Error("seed broke");

          return s.a === undefined ? { ...s, a: 1 } : undefined;
        };
        const sturdy: ContextSettingsUpdater = (s) => (s.b === undefined ? { ...s, b: 2 } : undefined);
        const line = "A held settings seed for ctx failed on its new settings: Error: seed broke";

        settings.appear(event(action, {}));
        await settings.seed(event(action, {}), fragile);
        await settings.seed(event(action, {}), sturdy);
        throws = true;
        await settings.receive(event(action, { mode: "x" }));
        await settings.receive(event(action, { mode: "y" }));

        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(line);
        expect(vi.mocked(logger.debug).mock.calls.filter(([message]) => message === line)).toHaveLength(1);
        // The sturdy seed behind it was still offered on both receives.
        expect(setSettings).toHaveBeenLastCalledWith({ mode: "y", b: 2 });
      });

      it("checks a parked re-run too", async () => {
        const logger = createLogger();
        const settings = new ContextSettings(logger);
        const { action, setSettings } = fakeAction("ctx");
        const careless: ContextSettingsUpdater = (s) =>
          s.keyStyle === "split" ? undefined : { ...s, keyStyle: "split" };

        settings.appear(event(action, {}, overtaken));
        await settings.seed(event(action, {}, overtaken), careless);
        await settings.receive(event(action, { keyStyle: "legacy" }));

        expect(setSettings).not.toHaveBeenCalled();
        expect(settings.get("ctx")).toEqual({ keyStyle: "legacy" });
        // Refused on the parked re-run (warned) and again on the held re-offer (debug: the same seed).
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('change or drop "keyStyle"'));
        expect(logger.debug).toHaveBeenCalledWith(
          expect.stringContaining('refused: it would change or drop "keyStyle"'),
        );
      });

      it("writes nothing for a result that adds nothing, so it cannot start an echo loop", async () => {
        const settings = new ContextSettings();
        const { action, setSettings } = fakeAction("ctx");

        settings.appear(event(action, { mode: "a", dial: { mode: "x" } }));

        await expect(
          settings.seed(event(action, {}), (s) => ({ ...s, dial: { ...(s.dial as Settings) } })),
        ).resolves.toBe(false);
        expect(setSettings).not.toHaveBeenCalled();
      });

      it("writes nothing for a result that adds only undefined values, which serialise to nothing (#1927)", async () => {
        const settings = new ContextSettings();
        const { action, setSettings } = fakeAction("ctx");

        settings.appear(event(action, { mode: "a", dial: { mode: "x" } }));

        await expect(
          settings.seed(event(action, {}), (s) => ({
            ...s,
            hint: undefined,
            dial: { ...(s.dial as Settings), extra: undefined },
          })),
        ).resolves.toBe(false);
        expect(setSettings).not.toHaveBeenCalled();

        // Re-offered after an echo of the record, it still writes nothing: no write-and-echo loop.
        await settings.receive(event(action, { mode: "a", dial: { mode: "x" } }));
        expect(setSettings).not.toHaveBeenCalled();
      });

      it("writes a defined addition beside an undefined one, then nothing once the echo lands (#1927)", async () => {
        const settings = new ContextSettings();
        const { action, setSettings } = fakeAction("ctx");

        settings.appear(event(action, { mode: "a" }));

        await expect(
          settings.seed(event(action, {}), (s) =>
            s.added === undefined ? { ...s, added: 1, hint: undefined } : undefined,
          ),
        ).resolves.toBe(true);
        expect(setSettings).toHaveBeenCalledOnce();

        await settings.receive(event(action, { mode: "a", added: 1 }));
        expect(setSettings).toHaveBeenCalledOnce();
      });
    });

    describe("the hold's appearance (#1824 applied to #1794)", () => {
      it("is never registered from an ended appearance, and nothing is written", async () => {
        const settings = new ContextSettings();
        const { action, setSettings } = fakeAction("ctx");

        settings.appear(event(action, {}));

        await expect(settings.seed({ ...event(action, {}), hasAppearanceEnded: () => true }, keyStyle)).resolves.toBe(
          false,
        );
        expect(settings.heldCount("ctx")).toBe(0);

        await settings.receive(event(action, { mode: "b" }));

        expect(setSettings).not.toHaveBeenCalled();
      });

      it.each([
        ["a context that never appeared", (_s: ContextSettings, _a: IDeckActionContext) => undefined],
        [
          "a context that disappeared",
          (s: ContextSettings, a: IDeckActionContext) => {
            s.appear(event(a, {}));
            s.disappear(event(a, {}));
          },
        ],
        [
          "a record an ended appearance left (its disappear never reached the record)",
          (s: ContextSettings, a: IDeckActionContext) => {
            let ended = false;

            s.appear({ ...event(a, {}), hasAppearanceEnded: () => ended });
            ended = true;
          },
        ],
      ])("is never registered for %s", async (_case, prepare) => {
        const settings = new ContextSettings();
        const { action, setSettings } = fakeAction("ctx");

        prepare(settings, action);

        await expect(settings.seed(event(action, {}), keyStyle)).resolves.toBe(false);
        expect(settings.heldCount("ctx")).toBe(0);
        expect(setSettings).not.toHaveBeenCalled();
      });

      it("is dropped, not offered, once its own appearance has ended", async () => {
        const logger = createLogger();
        const settings = new ContextSettings(logger);
        const { action, setSettings } = fakeAction("ctx");
        const seed = vi.fn(keyStyle);
        let ended = false;

        // The record's own event carries no appearance probe; the seed's event does.
        settings.appear(event(action, {}));
        await settings.seed({ ...event(action, {}), hasAppearanceEnded: () => ended }, seed);
        seed.mockClear();
        ended = true;
        await settings.receive(event(action, { mode: "b" }));

        expect(seed).not.toHaveBeenCalled();
        expect(setSettings).toHaveBeenCalledOnce();
        expect(settings.heldCount("ctx")).toBe(0);
        expect(logger.debug).toHaveBeenCalledWith("Held settings seed for ctx dropped: its appearance has ended");
      });

      it.each([
        ["an appear", (s: ContextSettings, a: IDeckActionContext) => s.appear(event(a, {}))],
        ["a disappear", (s: ContextSettings, a: IDeckActionContext) => s.disappear(event(a, {}))],
      ])("is dropped by %s", async (_case, drop) => {
        const settings = new ContextSettings();
        const { action, setSettings } = fakeAction("ctx");
        const seed = vi.fn(keyStyle);

        settings.appear(event(action, {}));
        await settings.seed(event(action, {}), seed);
        drop(settings, action);

        expect(settings.heldCount("ctx")).toBe(0);

        seed.mockClear();
        settings.appear(event(action, {}));
        await settings.receive(event(action, { mode: "b" }));

        expect(seed).not.toHaveBeenCalled();
        expect(setSettings).toHaveBeenCalledOnce();
      });

      it("is left in place by a disappear that is ignored", async () => {
        const settings = new ContextSettings();
        const { action } = fakeAction("ctx");

        settings.appear(event(action, {}));
        await settings.seed(event(action, {}), keyStyle);
        settings.disappear({ ...event(action, {}), hasAppearanceEnded: () => true });

        expect(settings.heldCount("ctx")).toBe(1);
      });

      it("is dropped with the record by a receive that recovers an ended appearance's record", async () => {
        const logger = createLogger();
        const settings = new ContextSettings(logger);
        const { action, setSettings } = fakeAction("ctx");
        const seed = vi.fn(keyStyle);
        let ended = false;

        settings.appear({ ...event(action, {}), hasAppearanceEnded: () => ended });
        await settings.seed({ ...event(action, {}), hasAppearanceEnded: () => ended }, seed);
        seed.mockClear();
        ended = true;
        await settings.receive(event(action, { mode: "two" }));

        expect(seed).not.toHaveBeenCalled();
        expect(setSettings).toHaveBeenCalledOnce();
        expect(settings.heldCount("ctx")).toBe(0);
        expect(logger.debug).toHaveBeenCalledWith(
          "Settings receive for ctx dropped 1 held seed(s) of an appearance that has ended",
        );
      });
    });

    it("a held seed that throws is warned, and the next one still runs", async () => {
      const logger = createLogger();
      const settings = new ContextSettings(logger);
      const { action, setSettings } = fakeAction("ctx");
      let throwNow = false;

      settings.appear(event(action, {}));
      await settings.seed(event(action, {}), () => {
        if (throwNow) throw new Error("bad seed");

        return undefined;
      });
      await settings.seed(event(action, {}), keyStyle);
      setSettings.mockClear();
      throwNow = true;

      await expect(settings.receive(event(action, { mode: "b" }))).resolves.toBeUndefined();
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("A held settings seed for ctx failed"));
      expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "b", keyStyle: "split" });
    });

    it("a hold registered while a receive offers its seeds waits for the next settings event", async () => {
      const settings = new ContextSettings();
      let release: () => void = () => undefined;
      const setSettings = vi
        .fn<SetSettings>(async () => undefined)
        .mockImplementationOnce(async () => undefined)
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              release = resolve;
            }),
        );
      const { action } = fakeAction("ctx", setSettings);
      const late = vi.fn(put("late", 1));

      settings.appear(event(action, {}));
      await settings.seed(event(action, {}), keyStyle);

      // The re-offer's send hangs; meanwhile a new seed is registered and written.
      const offering = settings.receive(event(action, { mode: "b" }));

      await vi.waitFor(() => expect(setSettings).toHaveBeenCalledTimes(2));
      await settings.seed(event(action, {}), late);
      release();
      await offering;

      // Run by its own seed only: the loop offered the holds it started with.
      expect(late).toHaveBeenCalledOnce();
      expect(settings.heldCount("ctx")).toBe(2);

      await settings.receive(event(action, { mode: "c" }));

      expect(late).toHaveBeenCalledTimes(2);
      expect(setSettings).toHaveBeenLastCalledWith({ mode: "c", keyStyle: "split", late: 1 });
    });
  });

  describe("over the real event order (#1824)", () => {
    beforeEach(() => {
      // Fake timers that also fake `performance`, which the order measures its
      // wait limit with: a handler is abandoned by advancing the clock, never by
      // racing a real 10 s timer.
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate", "Date", "performance"],
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Let every delivered handler that can run, run. */
    async function settle(): Promise<void> {
      for (let round = 0; round < 5; round += 1) await vi.advanceTimersByTimeAsync(0);
    }

    it("(a) the issue's repro: an abandoned appear of appearance 1 that writes after a re-appear writes and parks nothing", async () => {
      const host = new OrderedHost();
      const held = gate();
      const stamp = vi.fn(put("stamp", "one"));
      let written: Promise<boolean> | undefined;

      host.appear("ctx", { mode: "one" }, async (ev) => {
        await held.promise;
        written = host.settings.update(ev, stamp);
        await written;
      });
      await settle();
      host.disappear("ctx");
      host.appear("ctx", { mode: "two" });
      await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);

      // Appearance 1's appear was abandoned; the disappear and the re-appear ran.
      expect(host.settings.get("ctx")).toEqual({ mode: "two" });

      held.open();
      await settle();

      await expect(written).resolves.toBe(false);
      expect(stamp).not.toHaveBeenCalled();
      expect(host.settings.parkedCount).toBe(0);
      expect(host.logger.debug).toHaveBeenCalledWith(
        "Settings write for ctx dropped: it comes from an appearance that has ended",
      );

      // Appearance 2's next settings event replays nothing from appearance 1.
      host.piWrite("ctx", { mode: "three" });
      await settle();

      expect(stamp).not.toHaveBeenCalled();
      expect(host.sent).toEqual([]);
      expect(host.stored.get("ctx")).toEqual({ mode: "three" });
      expect(host.settings.get("ctx")).toEqual({ mode: "three" });
      host.expectNoHandlerErrors();
    });

    it("(a) the same for an abandoned input of appearance 1", async () => {
      const host = new OrderedHost();
      const held = gate();
      const pressed = vi.fn(put("pressed", 1));

      host.appear("ctx", { mode: "one" });
      host.input("ctx", async (ev) => {
        await held.promise;
        await host.settings.update(ev, pressed);
      });
      await settle();
      host.disappear("ctx");
      host.appear("ctx", { mode: "two" });
      await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
      held.open();
      await settle();
      host.piWrite("ctx", { mode: "three" });
      await settle();

      expect(pressed).not.toHaveBeenCalled();
      expect(host.settings.parkedCount).toBe(0);
      expect(host.sent).toEqual([]);
      expect(host.stored.get("ctx")).toEqual({ mode: "three" });
      host.expectNoHandlerErrors();
    });

    it("a didReceiveSettings does not end an appearance: an overtaken appear's write parks and re-runs on it", async () => {
      const host = new OrderedHost();
      const held = gate();
      let appeared: IDeckEvent<Settings> | undefined;

      host.appear("ctx", { mode: "a" }, async (ev) => {
        appeared = ev;
        await held.promise;
        await host.settings.update(ev, put("marker", 1));
      });
      host.piWrite("ctx", { mode: "b" });
      held.open();
      await settle();

      expect(appeared?.isSuperseded?.()).toBe(true);
      expect(appeared?.hasAppearanceEnded?.()).toBe(false);
      expect(host.sent).toEqual([{ mode: "b", marker: 1 }]);
      expect(host.settings.parkedCount).toBe(0);
      host.expectNoHandlerErrors();
    });

    it("an input that writes while a settings change is queued behind it parks, and the change's receive replays it", async () => {
      const host = new OrderedHost();
      const held = gate();

      host.appear("ctx", { mode: "a" });
      host.input("ctx", async (ev) => {
        await held.promise;
        await host.settings.update(ev, put("pressed", 1));
      });
      await settle();
      host.piWrite("ctx", { mode: "b" });
      held.open();
      await settle();

      // Never written onto { mode: "a" }, which the PI change had replaced.
      expect(host.sent).toEqual([{ mode: "b", pressed: 1 }]);
      expect(host.stored.get("ctx")).toEqual({ mode: "b", pressed: 1 });
      host.expectNoHandlerErrors();
    });

    it.each(["willAppear", "keyDown"] as const)(
      "a late write on behalf of a %s a settings change overtook, after that change ran, lands at once on its record",
      async (kind) => {
        const host = new OrderedHost();
        let early: IDeckEvent<Settings> | undefined;
        const keep = (ev: IDeckEvent<Settings>): void => {
          early = ev;
        };

        host.appear("ctx", { mode: "a" }, kind === "willAppear" ? keep : undefined);

        if (kind === "keyDown") host.input("ctx", keep);

        await settle();
        host.piWrite("ctx", { mode: "b" });
        await settle();

        expect(early?.isSuperseded?.()).toBe(true);
        expect(early?.hasAppearanceEnded?.()).toBe(false);

        // Its writer called after the change ran: a stand-in for a timer the
        // event started (#1794). Nothing would ever replay it if it parked.
        await expect(host.settings.update(early!, put("timer", 1))).resolves.toBe(true);
        expect(host.sent).toEqual([{ mode: "b", timer: 1 }]);
        expect(host.settings.parkedCount).toBe(0);
        host.expectNoHandlerErrors();
      },
    );

    it("a late write from before an adapter step still applies after the step's synthetic disappear and re-appear", async () => {
      const host = new OrderedHost();
      const held = gate();
      const disappear = vi.spyOn(host.settings, "disappear");
      const appear = vi.spyOn(host.settings, "appear");
      let early: IDeckEvent<Settings> | undefined;

      host.appear("ctx", { mode: "key" });
      host.input("ctx", async (ev) => {
        early = ev;
        await held.promise;
        await host.settings.update(ev, put("pressed", 1));
      });
      await settle();
      // Ulanzi's promotion: one step arrival whose task calls the handler's
      // disappear and appear, so ContextSettings is cleared and re-seeded.
      host.promote("ctx");
      await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);

      // The step re-seeded the record (the host appear, then the step's pair),
      // and neither call was ignored.
      expect(disappear).toHaveBeenCalledOnce();
      expect(appear).toHaveBeenCalledTimes(2);
      expect(host.logger.debug).not.toHaveBeenCalledWith(expect.stringContaining("ignored"));
      expect(host.settings.get("ctx")).toEqual({ mode: "key" });

      held.open();
      await settle();

      // The host never ended the appearance: the write lands on the promoted record.
      expect(early?.hasAppearanceEnded?.()).toBe(false);
      expect(host.sent).toEqual([{ mode: "key", pressed: 1 }]);
      expect(host.settings.parkedCount).toBe(0);
      host.expectNoHandlerErrors();
    });

    describe.each([
      ["settle at once", false],
      ["settle only when released", true],
    ] as const)("seeds over a host whose sends %s (#1794)", (_case, deferred) => {
      const stamp: ContextSettingsUpdater = (s) => (s.stamp ? undefined : { ...s, stamp: "v1" });
      const keyStyle: ContextSettingsUpdater = (s) => (s.keyStyle ? undefined : { ...s, keyStyle: "split" });

      /** Let everything run, releasing each deferred send in turn. */
      async function drain(host: OrderedHost): Promise<void> {
        for (let round = 0; round < 10; round += 1) {
          host.releaseSends();
          await settle();
        }
      }

      it("with an echoing host, holds and parked writes converge with no loop", async () => {
        const host = new OrderedHost();

        host.echo = true;
        host.holdSends = deferred;
        host.appear("ctx", { mode: "a" }, async (ev) => {
          await host.settings.seed(ev, stamp);
          await host.settings.update(ev, put("x", 1));
          await host.settings.seed(ev, keyStyle);
        });
        await drain(host);

        expect(host.sent).toEqual([
          { mode: "a", stamp: "v1" },
          { mode: "a", stamp: "v1", x: 1 },
          { mode: "a", stamp: "v1", x: 1, keyStyle: "split" },
        ]);
        expect(host.settings.parkedCount).toBe(0);
        expect(host.settings.heldCount("ctx")).toBe(2);

        // A PI whole-form write from an older view: each seed comes back once,
        // the second on the first's echo (which overtook the PI's event), and
        // the echoes stop there.
        host.piWrite("ctx", { mode: "b" });
        await drain(host);

        expect(host.sent.slice(3)).toEqual([
          { mode: "b", stamp: "v1" },
          { mode: "b", stamp: "v1", keyStyle: "split" },
        ]);
        expect(host.stored.get("ctx")).toEqual({ mode: "b", stamp: "v1", keyStyle: "split" });
        expect(host.settings.get("ctx")).toEqual(host.stored.get("ctx"));
        host.expectNoHandlerErrors();
      });

      it("a PI change during the appear keeps its value and gains the seed", async () => {
        const host = new OrderedHost();
        const held = gate();

        host.holdSends = deferred;
        host.appear("ctx", { mode: "a" }, async (ev) => {
          await held.promise;
          await host.settings.seed(ev, keyStyle);
        });
        host.piWrite("ctx", { mode: "b" });
        held.open();
        await drain(host);

        expect(host.sent).toEqual([{ mode: "b", keyStyle: "split" }]);
        expect(host.stored.get("ctx")).toEqual({ mode: "b", keyStyle: "split" });
        host.expectNoHandlerErrors();
      });

      it("a seed of an appearance that ended while it waited is neither written nor held into the next", async () => {
        const host = new OrderedHost();
        const held = gate();
        const seed = vi.fn(keyStyle);

        host.holdSends = deferred;
        host.appear("ctx", { mode: "one" }, async (ev) => {
          await held.promise;
          await host.settings.seed(ev, seed);
        });
        await settle();
        host.disappear("ctx");
        host.appear("ctx", { mode: "two" });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        held.open();
        await drain(host);
        host.piWrite("ctx", { mode: "three" });
        await drain(host);

        expect(seed).not.toHaveBeenCalled();
        expect(host.settings.heldCount("ctx")).toBe(0);
        expect(host.sent).toEqual([]);
        host.expectNoHandlerErrors();
      });
    });

    describe("a lifecycle call from an ended appearance (#1824)", () => {
      const ignored = (call: string): string =>
        `Settings ${call} for ctx ignored: it comes from an appearance that has ended`;
      const disappearIgnored =
        "Settings disappear for ctx ignored: the record belongs to a later appearance that is still current";

      it("a late appear of appearance 1 leaves appearance 2's record and parked writes intact", async () => {
        const host = new OrderedHost();
        const beforeSuper = gate();
        const pressed = gate();
        const finished = gate();
        const later = vi.fn(put("later", 1));

        // Appearance 1's appear awaits before its record call, and is abandoned.
        host.holdNextBeforeRecord = beforeSuper.promise;
        host.appear("ctx", { mode: "one" });
        await settle();
        host.disappear("ctx");
        host.appear("ctx", { mode: "two" });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        // Appearance 2: an input writes while a settings change S2 is queued
        // behind it, so the write parks for S2, and the input keeps running.
        host.input("ctx", async (ev) => {
          await pressed.promise;
          void host.settings.update(ev, later);
          await finished.promise;
        });
        host.piWrite("ctx", { mode: "two", car: 2 });
        pressed.open();
        await settle();

        expect(host.settings.parkedCount).toBe(1);

        beforeSuper.open();
        await settle();

        expect(host.logger.debug).toHaveBeenCalledWith(ignored("appear"));
        expect(host.settings.get("ctx")).toEqual({ mode: "two" });
        expect(host.settings.parkedCount).toBe(1);

        // S2 runs and replays appearance 2's write onto its settings.
        finished.open();
        await settle();

        expect(later).toHaveBeenCalledOnce();
        expect(host.sent).toEqual([{ mode: "two", car: 2, later: 1 }]);
        host.expectNoHandlerErrors();
      });

      it("a late receive of appearance 1 leaves appearance 2's record and probe intact", async () => {
        const host = new OrderedHost();
        const beforeSuper = gate();
        let early: IDeckEvent<Settings> | undefined;

        host.appear("ctx", { mode: "one" });
        await settle();
        // Appearance 1's settings change awaits before its record call, and is abandoned.
        host.holdNextBeforeRecord = beforeSuper.promise;
        host.piWrite("ctx", { mode: "one", car: 1 });
        await settle();
        host.disappear("ctx");
        host.appear("ctx", { mode: "two" });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        // Appearance 2: an input, then a settings change S2 that runs.
        host.input("ctx", (ev) => {
          early = ev;
        });
        host.piWrite("ctx", { mode: "two", car: 2 });
        await settle();

        beforeSuper.open();
        await settle();

        expect(host.logger.debug).toHaveBeenCalledWith(ignored("receive"));
        expect(host.settings.get("ctx")).toEqual({ mode: "two", car: 2 });

        // The probe is still S2's, which reads false: a late write on behalf of
        // the input S2 overtook lands on S2's record at once.
        expect(early?.isSuperseded?.()).toBe(true);
        await expect(host.settings.update(early!, put("pressed", 1))).resolves.toBe(true);
        expect(host.sent).toEqual([{ mode: "two", car: 2, pressed: 1 }]);
        expect(host.settings.parkedCount).toBe(0);
        host.expectNoHandlerErrors();
      });

      it("a late disappear of appearance 1 after the re-appear leaves appearance 2's record, and its writes go through", async () => {
        const host = new OrderedHost();
        const beforeSuper = gate();

        host.appear("ctx", { mode: "one" });
        await settle();
        // The disappear awaits before its record call, and is abandoned.
        host.holdNextBeforeRecord = beforeSuper.promise;
        host.disappear("ctx");
        host.appear("ctx", { mode: "two" });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        expect(host.settings.get("ctx")).toEqual({ mode: "two" });

        beforeSuper.open();
        await settle();

        expect(host.logger.debug).toHaveBeenCalledWith(disappearIgnored);
        expect(host.settings.get("ctx")).toEqual({ mode: "two" });

        host.input("ctx", async (ev) => {
          await host.settings.update(ev, put("pressed", 1));
        });
        await settle();

        expect(host.sent).toEqual([{ mode: "two", pressed: 1 }]);
        host.expectNoHandlerErrors();
      });

      it("a disappear whose appearance has not ended still clears the record and the parked writes", async () => {
        const host = new OrderedHost();
        const held = gate();
        const second = vi.fn(put("second", 2));

        // The appear's two writes park behind S1; S1 replays the first, whose
        // send hangs, so the second is still parked when the disappear runs.
        host.appear("ctx", { mode: "one" }, async (ev) => {
          await held.promise;
          await host.settings.update(ev, put("first", 1));
          await host.settings.update(ev, second);
        });
        host.piWrite("ctx", { mode: "one", car: 1 });
        host.holdSends = true;
        held.open();
        await settle();
        host.holdSends = false;

        expect(host.settings.parkedCount).toBe(1);

        host.disappear("ctx");
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        expect(host.settings.get("ctx")).toBeUndefined();
        expect(host.settings.parkedCount).toBe(0);
        expect(host.logger.debug).not.toHaveBeenCalledWith(disappearIgnored);

        host.releaseSends();
        await settle();

        expect(second).not.toHaveBeenCalled();
        expect(host.settings.get("ctx")).toBeUndefined();
        host.expectNoHandlerErrors();
      });

      it("an adapter step's synthetic disappear and re-appear clear a write still parked when the step runs, so a later settings change replays nothing", async () => {
        const host = new OrderedHost();
        const held = gate();
        const parked = vi.fn(put("parked", 1));

        host.appear("ctx", { mode: "key" }, async (ev) => {
          await held.promise;
          await host.settings.update(ev, parked);
        });
        // S1 overtakes the appear, so its write parks; S2, queued behind the
        // step, overtakes S1, so S1 leaves the write parked for S2. The step
        // runs between them, a boundary for what is parked (spec §1).
        host.piWrite("ctx", { mode: "key", car: 1 });
        host.promote("ctx");
        host.piWrite("ctx", { mode: "key", car: 2 });
        held.open();
        await settle();

        // The premise: the write was parked when the step ran.
        expect(host.logger.debug).toHaveBeenCalledWith(
          "Re-ran 0 parked settings write(s) for ctx on its new settings; 1 left parked for a newer settings event",
        );
        expect(parked).not.toHaveBeenCalled();
        expect(host.sent).toEqual([]);
        expect(host.settings.parkedCount).toBe(0);
        expect(host.settings.get("ctx")).toEqual({ mode: "key", car: 2 });
        host.expectNoHandlerErrors();
      });

      it("an adapter step's synthetic disappear, with no later willAppear, clears the record before the re-appear re-seeds it", async () => {
        const host = new OrderedHost();
        const held = gate();
        const parked = vi.fn(put("parked", 1));

        host.appear("ctx", { mode: "key" }, async (ev) => {
          await held.promise;
          await host.settings.update(ev, parked);
        });
        // A settings change S overtakes the appear, so its write parks for S;
        // the promotion step follows S.
        host.piWrite("ctx", { mode: "key", car: 1 });
        const original = host.settings.disappear.bind(host.settings);
        const around: unknown[] = [];
        const disappear = vi.spyOn(host.settings, "disappear").mockImplementation((ev) => {
          around.push(host.settings.get("ctx"));
          const taken = original(ev);

          around.push(host.settings.get("ctx"));

          return taken;
        });
        const appear = vi.spyOn(host.settings, "appear");

        host.promote("ctx");
        held.open();
        await settle();

        // S replayed the write onto its settings, and the host holds the
        // result; the step cleared that record, its disappear not ignored, and
        // re-seeded it from what the host holds.
        expect(parked).toHaveBeenCalledOnce();
        expect(host.sent).toEqual([{ mode: "key", car: 1, parked: 1 }]);
        expect(disappear).toHaveBeenCalledOnce();
        expect(around).toEqual([{ mode: "key", car: 1, parked: 1 }, undefined]);
        expect(appear).toHaveBeenCalledOnce();
        expect(host.settings.get("ctx")).toEqual({ mode: "key", car: 1, parked: 1 });
        expect(host.settings.parkedCount).toBe(0);
        expect(host.logger.debug).not.toHaveBeenCalledWith(disappearIgnored);
        expect(host.logger.debug).not.toHaveBeenCalledWith(ignored("appear"));
        host.expectNoHandlerErrors();
      });

      it("an in-order disappear with a re-appear queued behind it clears the record before the re-appear runs", async () => {
        const host = new OrderedHost();
        const beforeSuper = gate();
        const original = host.settings.disappear.bind(host.settings);
        const afterDisappear: unknown[] = [];

        vi.spyOn(host.settings, "disappear").mockImplementation((ev) => {
          const taken = original(ev);

          afterDisappear.push(host.settings.get("ctx"));

          return taken;
        });

        host.appear("ctx", { mode: "one" });
        await settle();
        // An ordinary page flip: the disappear awaits briefly before its base
        // call (a binding release), and the re-appear arrives meanwhile, so
        // the disappear's own token has ended by the time it reaches the base.
        host.holdNextBeforeRecord = beforeSuper.promise;
        host.disappear("ctx");
        host.appear("ctx", { mode: "two" });
        beforeSuper.open();
        await settle();

        expect(afterDisappear).toEqual([undefined]);
        expect(host.logger.debug).not.toHaveBeenCalledWith(disappearIgnored);
        expect(host.settings.get("ctx")).toEqual({ mode: "two" });
        host.expectNoHandlerErrors();
      });

      it("with the re-appear abandoned before its base call, an input of appearance 2 sends nothing", async () => {
        const host = new OrderedHost();
        const appearHeld = gate();

        host.appear("ctx", { mode: "one" });
        await settle();
        host.disappear("ctx");
        // Appearance 2's appear awaits before its base call (a key-style seed)
        // past the limit, so the input behind it runs first.
        host.holdNextBeforeRecord = appearHeld.promise;
        host.appear("ctx", { mode: "two" });
        host.input("ctx", async (ev) => {
          await host.settings.update(ev, put("pressed", 1));
        });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        expect(host.sent).toEqual([]);
        expect(host.logger.debug).toHaveBeenCalledWith(
          "Settings write for ctx skipped: it has no settings record (not live)",
        );

        // The appear reaches its base call at last; a later input writes onto it.
        appearHeld.open();
        await settle();
        host.input("ctx", async (ev) => {
          await host.settings.update(ev, put("pressed", 1));
        });
        await settle();

        expect(host.sent).toEqual([{ mode: "two", pressed: 1 }]);
        host.expectNoHandlerErrors();
      });

      it("a disappear that threw before its base call leaves an ended record no write uses, until a receive recovers it", async () => {
        const host = new OrderedHost();
        const appearHeld = gate();

        host.appear("ctx", { mode: "one" });
        await settle();
        host.disappear("ctx", () => {
          throw new Error("teardown failed");
        });
        host.holdNextBeforeRecord = appearHeld.promise;
        host.appear("ctx", { mode: "two" });
        host.input("ctx", async (ev) => {
          await host.settings.update(ev, put("pressed", 1));
        });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        expect(host.takeHandlerErrors()).toEqual([new Error("teardown failed")]);
        // The record is still appearance 1's: get still returns it, for a
        // handler of that appearance still drawing, but no write uses it.
        expect(host.settings.get("ctx")).toEqual({ mode: "one" });
        expect(host.sent).toEqual([]);
        expect(host.logger.debug).toHaveBeenCalledWith(
          "Settings write for ctx skipped: its settings record is from an appearance that has ended (not live)",
        );

        // Appearance 2's PI change replaces the record, and a later write goes through.
        host.piWrite("ctx", { mode: "two", car: 2 });
        await settle();
        host.input("ctx", async (ev) => {
          await host.settings.update(ev, put("pressed", 1));
        });
        await settle();

        expect(host.sent).toEqual([{ mode: "two", car: 2, pressed: 1 }]);
        host.expectNoHandlerErrors();
      });

      it("a receive that recovers an ended appearance's record drops the writes parked with it, never re-running them", async () => {
        const host = new OrderedHost();
        const pressed = gate();
        const finished = gate();
        const appearHeld = gate();
        const stale = vi.fn(put("stale", 1));

        host.appear("ctx", { mode: "one" });
        // Appearance 1: an input writes while a settings change S1 is queued
        // behind it, so its write parks for S1, and the input keeps running.
        host.input("ctx", async (ev) => {
          await pressed.promise;
          void host.settings.update(ev, stale);
          await finished.promise;
        });
        await settle();
        host.piWrite("ctx", { mode: "one", car: 1 });
        pressed.open();
        await settle();

        expect(host.settings.parkedCount).toBe(1);

        // The page flips: the disappear throws before its base call, so the
        // record, its probes and the parked write survive, and appearance 2's
        // appear awaits before its base call past the limit. S1, whose
        // appearance has ended by the time it runs, is ignored.
        host.disappear("ctx", () => {
          throw new Error("teardown failed");
        });
        host.holdNextBeforeRecord = appearHeld.promise;
        host.appear("ctx", { mode: "two" });
        finished.open();
        await settle();
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        expect(host.takeHandlerErrors()).toEqual([new Error("teardown failed")]);
        expect(host.settings.parkedCount).toBe(1);

        // Appearance 2's PI change recovers the record; appearance 1's parked
        // write is dropped, not re-run onto appearance 2's settings.
        host.piWrite("ctx", { mode: "two", car: 2 });
        await settle();

        expect(stale).not.toHaveBeenCalled();
        expect(host.sent).toEqual([]);
        expect(host.settings.parkedCount).toBe(0);
        expect(host.settings.get("ctx")).toEqual({ mode: "two", car: 2 });
        expect(host.logger.debug).toHaveBeenCalledWith(
          "Settings receive for ctx dropped 1 parked write(s) of an appearance that has ended",
        );
        host.expectNoHandlerErrors();
      });
    });

    describe("the replay (#1824)", () => {
      /**
       * Appearance 1's appear is held while a settings change S1 arrives, then
       * writes three updaters, which park behind S1. S1's receive replays the
       * first, whose send hangs; the other two are still parked.
       */
      async function hangFirstReplay(host: OrderedHost) {
        const held = gate();
        const first = vi.fn(put("first", 1));
        const second = vi.fn(put("second", 2));
        const third = vi.fn(put("third", 3));

        host.appear("ctx", { mode: "one" }, async (ev) => {
          await held.promise;

          for (const updater of [first, second, third]) await host.settings.update(ev, updater);
        });
        host.piWrite("ctx", { mode: "one", car: 1 });
        host.holdSends = true;
        held.open();
        await settle();
        host.holdSends = false;

        expect(host.sent).toEqual([{ mode: "one", car: 1, first: 1 }]);
        expect(first).toHaveBeenCalledOnce();
        expect(second).not.toHaveBeenCalled();
        expect(host.settings.parkedCount).toBe(1);

        return { first, second, third };
      }

      it("(b) a replay whose send never settles holds only itself: the next settings event replays the rest in order", async () => {
        const host = new OrderedHost();
        const { first, second, third } = await hangFirstReplay(host);

        // A settings change S2 queues behind the hung S1, which the order abandons.
        host.piWrite("ctx", { ...host.stored.get("ctx"), car: 2 });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        expect(host.sent).toEqual([
          { mode: "one", car: 1, first: 1 },
          { mode: "one", car: 2, first: 1, second: 2 },
          { mode: "one", car: 2, first: 1, second: 2, third: 3 },
        ]);
        expect(host.settings.parkedCount).toBe(0);

        // The hung send settles at last: S1's receive, now superseded, writes nothing twice.
        host.releaseSends();
        await settle();

        expect(host.sent).toHaveLength(3);
        expect(first).toHaveBeenCalledOnce();
        expect(second).toHaveBeenCalledOnce();
        expect(third).toHaveBeenCalledOnce();
        host.expectNoHandlerErrors();
      });

      it("(b) a receive a newer settings change overtakes mid-loop stops, and the newer one replays the rest in order", async () => {
        const host = new OrderedHost();
        const { second, third } = await hangFirstReplay(host);

        // S2 arrives while S1's first replay is still in flight, then that send settles.
        host.piWrite("ctx", { ...host.stored.get("ctx"), car: 2 });
        host.releaseSends();
        await settle();

        expect(host.logger.debug).toHaveBeenCalledWith(
          "Re-ran 1 parked settings write(s) for ctx on its new settings; 2 left parked for a newer settings event",
        );
        expect(host.logger.debug).toHaveBeenCalledWith(
          "Re-ran 2 parked settings write(s) for ctx on its new settings; 0 left parked for a newer settings event",
        );
        expect(host.sent).toEqual([
          { mode: "one", car: 1, first: 1 },
          { mode: "one", car: 2, first: 1, second: 2 },
          { mode: "one", car: 2, first: 1, second: 2, third: 3 },
        ]);
        expect(second).toHaveBeenCalledOnce();
        expect(third).toHaveBeenCalledOnce();
        expect(host.settings.parkedCount).toBe(0);
        host.expectNoHandlerErrors();
      });

      it("(a) a receive of appearance 1 hung past the limit writes none of its tail into appearance 2", async () => {
        const host = new OrderedHost();
        const { second, third } = await hangFirstReplay(host);

        host.disappear("ctx");
        host.appear("ctx", { mode: "two" });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        // S1's send settles after the re-appear, and S1's receive resumes.
        host.releaseSends();
        await settle();
        host.piWrite("ctx", { mode: "two", car: 2 });
        await settle();

        expect(second).not.toHaveBeenCalled();
        expect(third).not.toHaveBeenCalled();
        expect(host.sent).toEqual([{ mode: "one", car: 1, first: 1 }]);
        expect(host.stored.get("ctx")).toEqual({ mode: "two", car: 2 });
        expect(host.settings.get("ctx")).toEqual({ mode: "two", car: 2 });
        expect(host.settings.parkedCount).toBe(0);
        host.expectNoHandlerErrors();
      });

      it("(a) the steal: appearance 1's resumed receive takes none of appearance 2's parked writes", async () => {
        const host = new OrderedHost();
        const { second, third } = await hangFirstReplay(host);
        const pressed = gate();
        const finished = gate();
        const later = vi.fn(put("later", 1));

        host.disappear("ctx");
        host.appear("ctx", { mode: "two" });
        await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
        await settle();

        // Appearance 2: an input writes while a settings change S2 is queued
        // behind it, so its write parks for S2, and the input is still running.
        host.input("ctx", async (ev) => {
          await pressed.promise;
          void host.settings.update(ev, later);
          await finished.promise;
        });
        host.piWrite("ctx", { mode: "two", car: 2 });
        pressed.open();
        await settle();

        expect(host.settings.parkedCount).toBe(1);

        // S1's send settles and its receive resumes: it takes nothing.
        host.releaseSends();
        await settle();

        expect(later).not.toHaveBeenCalled();
        expect(host.settings.parkedCount).toBe(1);

        // The input ends, S2 runs, and replays appearance 2's write onto S2.
        finished.open();
        await settle();

        expect(later).toHaveBeenCalledOnce();
        expect(second).not.toHaveBeenCalled();
        expect(third).not.toHaveBeenCalled();
        expect(host.sent).toEqual([
          { mode: "one", car: 1, first: 1 },
          { mode: "two", car: 2, later: 1 },
        ]);
        expect(host.settings.parkedCount).toBe(0);
        host.expectNoHandlerErrors();
      });
    });
  });

  it("(b) a receive re-runs at most the writes parked when it started; one parked meanwhile waits for the next settings event", async () => {
    // Hand-built tokens: they let a write park while a loop runs and its own
    // event is not superseded, a schedule the real order makes only where the
    // loop would stop anyway. The bound keeps the loop finite regardless.
    const logger = createLogger();
    const settings = new ContextSettings(logger);
    let releaseFirst: () => void = () => undefined;
    const setSettings = vi
      .fn<SetSettings>(async () => undefined)
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            releaseFirst = resolve;
          }),
      );
    const { action } = fakeAction("ctx", setSettings);
    const meanwhile = vi.fn(put("meanwhile", 1));

    settings.appear(event(action, { mode: "a" }, () => true));
    await settings.update(
      event(action, {}, () => true),
      put("first", 1),
    );
    await settings.update(
      event(action, {}, () => true),
      put("second", 2),
    );

    // S1's receive starts with two parked; its first re-run's send hangs.
    const replaying = settings.receive(event(action, { mode: "b" }, () => false));

    // Meanwhile the record takes an overtaken settings event and a write parks behind it.
    await settings.receive(event(action, { mode: "c" }, () => true));
    await settings.update(
      event(action, {}, () => true),
      meanwhile,
    );
    releaseFirst();
    await replaying;

    expect(setSettings.mock.calls.map(([s]) => s)).toEqual([
      { mode: "b", first: 1 },
      { mode: "c", second: 2 },
    ]);
    expect(meanwhile).not.toHaveBeenCalled();
    expect(settings.parkedCount).toBe(1);
    expect(logger.debug).toHaveBeenCalledWith(
      "Re-ran 2 parked settings write(s) for ctx on its new settings; 1 left parked for a newer settings event",
    );

    await settings.receive(event(action, { mode: "d" }, () => false));

    expect(meanwhile).toHaveBeenCalledOnce();
    expect(setSettings).toHaveBeenLastCalledWith({ mode: "d", meanwhile: 1 });
    expect(settings.parkedCount).toBe(0);
  });

  it("reads the logger through a function at each line, for an owner whose logger is replaced", async () => {
    const first = createLogger();
    const second = createLogger();
    let current: ILogger = first;
    const settings = new ContextSettings(() => current);

    current = second;
    await settings.update(event(fakeAction("ctx").action, {}), addMarker);

    expect(first.debug).not.toHaveBeenCalled();
    expect(second.debug).toHaveBeenCalledOnce();
  });
});
