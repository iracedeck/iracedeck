/**
 * The per-context ordering contract (#1597) on the Elgato adapter: deck-core's
 * `CONTEXT_EVENT_ORDER_SCENARIOS` run through the adapter's real dispatch, plus
 * the Elgato-specific checks the shared suite cannot make.
 *
 * The fake SDK below models `@elgato/streamdeck` 3.0's dispatch, not its state:
 * one connection emitter that calls every listener of a host event in
 * registration order without awaiting it (`@elgato/utils` `event-emitter.js`),
 * the per-action routes `actions.registerAction` adds in the SDK's own order,
 * each awaiting only its own listener and filtering on the manifest id
 * (`actions/service.js` `registerAction`), and the SDK-wide `onKeyDown` /
 * `onDialDown` / `onDialRotate` listeners on the same emitter. It deliberately
 * has no action store: the real SDK drops input for a context missing from
 * it, but then the suite would measure the SDK and not the adapter, whose own
 * `ContextEventOrder` gate is what the contract requires.
 *
 * Its `ui` models the SDK's `UIController` (`ui.js`, #1864): `ui.onSendToPlugin`,
 * `ui.onDidAppear` and `ui.onDidDisappear` on the same emitter (the per-action
 * `sendToPlugin` route is `route(ui.onSendToPlugin, …)`), and `ui.action`,
 * kept by a listener registered before anything else, as the SDK's `ui`
 * singleton registers its own when the module loads, with the SDK's
 * appearance count. `ui.sendToPropertyInspector` records a send to `ui.action`
 * and drops one while no PI is visible, as the SDK does.
 */
import type StreamDeck from "@elgato/streamdeck";
import { EFFECTIVE_SETTINGS_REQUEST_EVENT } from "@iracedeck/app-constants";
import { type IDeckActionContext, type IDeckActionHandler, type IDeckSendToPluginEvent } from "@iracedeck/deck-core";
import {
  CONTEXT_EVENT_ORDER_ACTION_UUID,
  CONTEXT_EVENT_ORDER_HOST_EVENTS,
  CONTEXT_EVENT_ORDER_SCENARIOS,
  type ContextEventOrderHarness,
  type ContextEventOrderHostEvent,
  type ContextEventOrderPayload,
  EffectiveSettingsChannel,
} from "@iracedeck/deck-core/testing";
import { silentLogger } from "@iracedeck/logger";
import { describe, expect, it, vi } from "vitest";

import { ElgatoPlatformAdapter } from "./adapter.js";

type Controller = "Keypad" | "Encoder" | "Neo";

/** What the fake host sends: the suite's events and the PI's visibility. */
type FakeHostEvent = ContextEventOrderHostEvent | "propertyInspectorDidAppear" | "propertyInspectorDidDisappear";

/** A host message as the SDK's connection emits it. */
interface Frame {
  readonly event: FakeHostEvent;
  /** The manifest id (UUID) of the action. */
  readonly action: string;
  readonly context: string;
  readonly device: string;
  /** A PI's `sendToPlugin` carries its message here as is, which need not be an object. */
  readonly payload: unknown;
}

type ConnectionListener = (frame: Frame) => unknown;

/** What the SDK hands a listener: `new ActionEvent(action, frame)`. */
interface SdkActionEvent {
  readonly type: string;
  readonly action: Record<string, unknown> & {
    readonly id: string;
    readonly manifestId: string;
    readonly device: { readonly id: string; readonly type?: number };
  };
  readonly payload: unknown;
}

type SdkListener = (ev: SdkActionEvent) => unknown;

/** The SDK's per-action route order (`actions/service.js` `registerAction`), for the events the suite drives. */
const ROUTES: ReadonlyArray<readonly [FakeHostEvent, string]> = [
  ["dialDown", "onDialDown"],
  ["dialUp", "onDialUp"],
  ["dialRotate", "onDialRotate"],
  ["sendToPlugin", "onSendToPlugin"],
  ["didReceiveSettings", "onDidReceiveSettings"],
  ["keyDown", "onKeyDown"],
  ["keyUp", "onKeyUp"],
  ["propertyInspectorDidAppear", "onPropertyInspectorDidAppear"],
  ["propertyInspectorDidDisappear", "onPropertyInspectorDidDisappear"],
  ["touchTap", "onTouchTap"],
  ["willAppear", "onWillAppear"],
  ["willDisappear", "onWillDisappear"],
];

const KEY_EVENTS: ReadonlySet<FakeHostEvent> = new Set(["keyDown", "keyUp"]);
const DIAL_EVENTS: ReadonlySet<FakeHostEvent> = new Set(["dialDown", "dialUp", "dialRotate", "touchTap"]);

/** A `KeyAction` / `DialAction` / `NeoInfobarAction` as far as the adapter reads one. */
function sdkAction(frame: Frame, controller: Controller): SdkActionEvent["action"] {
  return {
    id: frame.context,
    manifestId: frame.action,
    controllerType: controller,
    device: { id: frame.device, type: 7 },
    isKey: () => controller === "Keypad",
    isDial: () => controller === "Encoder",
    isNeoInfobar: () => controller === "Neo",
    setImage: async () => undefined,
    setTitle: async () => undefined,
    setSettings: async () => undefined,
    setFeedback: async () => undefined,
    setFeedbackLayout: async () => undefined,
    setTriggerDescription: async () => undefined,
    showAlert: async () => undefined,
  };
}

/** The SDK's `ActionContext`, which a `willDisappear` carries: no methods, the controller as a property. */
function sdkActionContext(frame: Frame, controller: Controller): SdkActionEvent["action"] {
  return { id: frame.context, manifestId: frame.action, controllerType: controller, device: { id: frame.device } };
}

/**
 * The fake SDK over one connection emitter. `emit` delivers one host message
 * synchronously to every listener, in registration order, as the SDK's
 * connection does, and returns without awaiting what they started.
 */
function createFakeSdk() {
  const listeners = new Map<string, ConnectionListener[]>();
  /** The controller each context last appeared as: what the host would stamp on its later frames. */
  const controllers = new Map<string, Controller>();
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), trace: vi.fn() };
  const scopes: string[] = [];
  /** What reached a PI: `ui.sendToPropertyInspector` while `ui.action` was set, in call order. */
  const sent: Array<{ readonly context: string; readonly payload: unknown }> = [];

  const on = (event: string, listener: ConnectionListener): void => {
    const list = listeners.get(event) ?? [];

    list.push(listener);
    listeners.set(event, list);
  };

  const controllerOf = (frame: Frame): Controller => {
    if (KEY_EVENTS.has(frame.event)) return "Keypad";

    if (DIAL_EVENTS.has(frame.event)) return "Encoder";

    return controllers.get(frame.context) ?? "Keypad";
  };

  const actionEvent = (frame: Frame): SdkActionEvent => {
    const controller = controllerOf(frame);
    const action = frame.event === "willDisappear" ? sdkActionContext(frame, controller) : sdkAction(frame, controller);

    return { type: frame.event, action, payload: frame.payload };
  };

  const sdkWide =
    (event: FakeHostEvent) =>
    (listener: SdkListener): void =>
      on(event, (frame) => listener(actionEvent(frame)));

  // The SDK's `UIController` constructor: the PI's action, tracked before any
  // other listener exists, so it is set when every later listener runs.
  let uiAction: SdkActionEvent["action"] | undefined;
  let appearanceStackCount = 0;
  const isCurrent = (action: SdkActionEvent["action"]): boolean =>
    uiAction?.id === action.id && uiAction.manifestId === action.manifestId && uiAction.device.id === action.device.id;

  on("propertyInspectorDidAppear", (frame) => {
    const { action } = actionEvent(frame);

    if (isCurrent(action)) {
      appearanceStackCount++;
    } else {
      appearanceStackCount = 1;
      uiAction = action;
    }
  });
  on("propertyInspectorDidDisappear", (frame) => {
    const { action } = actionEvent(frame);

    if (isCurrent(action)) {
      appearanceStackCount--;

      if (appearanceStackCount <= 0) uiAction = undefined;
    }
  });

  const ui = {
    get action(): SdkActionEvent["action"] | undefined {
      return uiAction;
    },
    onDidAppear: sdkWide("propertyInspectorDidAppear"),
    onDidDisappear: sdkWide("propertyInspectorDidDisappear"),
    onSendToPlugin: sdkWide("sendToPlugin"),
    // The SDK reads `ui.action` synchronously, then awaits the connection.
    sendToPropertyInspector: vi.fn(async (payload: unknown): Promise<void> => {
      if (uiAction) sent.push({ context: uiAction.id, payload });
    }),
  };

  const scopeLogger = { ...log, createScope: () => scopeLogger, setLevel: vi.fn() };

  const sd = {
    logger: {
      createScope: (scope: string) => {
        scopes.push(scope);

        return scopeLogger;
      },
      setLevel: vi.fn(),
    },
    ui,
    actions: {
      onKeyDown: sdkWide("keyDown"),
      onDialDown: sdkWide("dialDown"),
      onDialRotate: sdkWide("dialRotate"),
      registerAction: (action: Record<string, unknown> & { manifestId: string }): void => {
        for (const [event, method] of ROUTES) {
          const listener = action[method];

          if (typeof listener !== "function") continue;

          const bound = (listener as SdkListener).bind(action);

          on(event, async (frame) => {
            const ev = actionEvent(frame);

            if (ev.action.manifestId == action.manifestId) await bound(ev);
          });
        }
      },
    },
  };

  /**
   * Hand one host message to every listener of its event, in registration
   * order, awaiting none, as the SDK's emitter does; returns what each listener
   * returned (the SDK discards it), so a test can see a route's rejection.
   */
  const deliver = (event: FakeHostEvent, context: string, payload: ContextEventOrderPayload): unknown[] => {
    // A PI's message is the frame's payload as the PI sent it; the visibility frames carry none.
    if (
      event === "sendToPlugin" ||
      event === "propertyInspectorDidAppear" ||
      event === "propertyInspectorDidDisappear"
    ) {
      const body = event === "sendToPlugin" ? ("message" in payload ? payload.message : {}) : undefined;
      const frame: Frame = { event, action: CONTEXT_EVENT_ORDER_ACTION_UUID, context, device: "dev-1", payload: body };

      return [...(listeners.get(event) ?? [])].map((listener) => listener(frame));
    }

    const body: Record<string, unknown> = {
      settings: payload.settings ?? {},
      coordinates: { row: 0, column: 0 },
    };

    if (event === "willAppear" || event === "willDisappear" || event === "didReceiveSettings") {
      body.controller = controllers.get(context) ?? "Keypad";
      body.isInMultiAction = false;
    }

    if (event === "dialRotate") {
      body.ticks = payload.ticks ?? 1;
      body.pressed = payload.pressed ?? false;
    }

    if (event === "touchTap") {
      body.tapPos = [0, 0];
      body.hold = false;
    }

    const frame: Frame = { event, action: CONTEXT_EVENT_ORDER_ACTION_UUID, context, device: "dev-1", payload: body };

    return [...(listeners.get(event) ?? [])].map((listener) => listener(frame));
  };

  /** The harness's `emit`: a `willAppear` sets the controller the context's later frames carry. */
  const emit = (event: ContextEventOrderHostEvent, context: string, payload: ContextEventOrderPayload = {}): void => {
    if (event === "willAppear") controllers.set(context, payload.controller ?? "Keypad");

    deliver(event, context, payload);
  };

  /** Appear a context as any controller, a Neo Infobar included, which the suite never drives. */
  const appearAs = (context: string, controller: Controller): void => {
    controllers.set(context, controller);
    deliver("willAppear", context, {});
  };

  /** The user selects `context`'s key in the Stream Deck app: its PI becomes visible. */
  const piAppear = (context: string): void => {
    deliver("propertyInspectorDidAppear", context, {});
  };

  /** The user selects something else: `context`'s PI is no longer visible. */
  const piDisappear = (context: string): void => {
    deliver("propertyInspectorDidDisappear", context, {});
  };

  /** How many listeners the host event has: one per bridge route plus one per SDK-wide subscriber. */
  const listenerCount = (event: FakeHostEvent): number => listeners.get(event)?.length ?? 0;

  return {
    sd: sd as unknown as typeof StreamDeck,
    emit,
    deliver,
    appearAs,
    piAppear,
    piDisappear,
    listenerCount,
    log,
    scopes,
    sent,
    ui,
  };
}

function createHarness(): ContextEventOrderHarness {
  const fake = createFakeSdk();
  /** The context whose PI the user has selected, as the host tracks it. */
  let shown: string | undefined;

  return {
    adapter: new ElgatoPlatformAdapter(fake.sd),
    hostEvents: CONTEXT_EVENT_ORDER_HOST_EVENTS,
    // The fake SDK's per-action `sendToPlugin` route is the real dispatch in,
    // and its `ui.sendToPropertyInspector` the real path out.
    piMessages: "routed",
    emit: fake.emit,
    // What the SDK handed the PI `ui.action` named at the send: a payload the
    // adapter's route still holds is not in it.
    piSent: (context) => fake.sent.filter((entry) => entry.context === context).map((entry) => entry.payload),
    // Selecting a key: the host closes the PI on view and shows this one, and
    // a PI already on view does not appear again.
    showPropertyInspector: (context) => {
      if (shown === context) return;

      if (shown !== undefined) fake.piDisappear(shown);

      shown = context;
      fake.piAppear(context);
    },
  };
}

describe("ElgatoPlatformAdapter per-context ordering contract (#1597)", () => {
  it.each(CONTEXT_EVENT_ORDER_SCENARIOS)("$name", async ({ run }) => run(createHarness()));
});

describe("ElgatoPlatformAdapter per-context ordering, Elgato specifics (#1597)", () => {
  const UUID = CONTEXT_EVENT_ORDER_ACTION_UUID;

  function setup(handler: IDeckActionHandler) {
    const fake = createFakeSdk();
    const adapter = new ElgatoPlatformAdapter(fake.sd);

    adapter.registerAction(UUID, handler);

    return { fake, adapter };
  }

  it("calls a handler with nothing ahead of it inside the SDK's own callback, as before the order existed", async () => {
    const calls: string[] = [];
    const { fake } = setup({
      onWillAppear: async () => {
        calls.push("willAppear");
      },
      onKeyDown: async () => {
        calls.push("keyDown");
      },
    });

    fake.emit("willAppear", "ctx-1");
    expect(calls).toEqual(["willAppear"]);

    // Let the appear's promise settle, so the press overlaps nothing.
    await new Promise((resolve) => setTimeout(resolve, 0));
    fake.emit("keyDown", "ctx-1");
    expect(calls).toEqual(["willAppear", "keyDown"]);
  });

  it("hands the SDK's route the handler's rejection, so a failing handler is reported as it was", async () => {
    const failure = new Error("handler blew up");
    const { fake } = setup({
      onWillAppear: async () => undefined,
      onKeyDown: async () => {
        throw failure;
      },
    });

    fake.emit("willAppear", "ctx-1");
    const [route] = fake.deliver("keyDown", "ctx-1", {});

    await expect(route).rejects.toBe(failure);
  });

  it("still runs the events behind a handler that threw", async () => {
    const calls: string[] = [];
    const { fake } = setup({
      onWillAppear: async () => {
        calls.push("willAppear");
        throw new Error("appear failed");
      },
      onKeyDown: async () => {
        calls.push("keyDown");
      },
    });

    const [appear] = fake.deliver("willAppear", "ctx-1", {});
    const [press] = fake.deliver("keyDown", "ctx-1", {});

    await expect(appear).rejects.toThrow("appear failed");
    await press;
    expect(calls).toEqual(["willAppear", "keyDown"]);
  });

  it("never makes a Neo Infobar context live: its settings, PI messages and disappear never reach the handler, and nothing is warned", async () => {
    const handler = {
      onWillAppear: vi.fn(),
      onDidReceiveSettings: vi.fn(),
      onSendToPlugin: vi.fn(),
      onWillDisappear: vi.fn(),
    };
    const { fake } = setup(handler);

    fake.appearAs("ctx-infobar", "Neo");
    fake.emit("didReceiveSettings", "ctx-infobar");
    fake.emit("sendToPlugin", "ctx-infobar", { message: { event: "probe" } });
    fake.emit("willDisappear", "ctx-infobar");
    await Promise.resolve();

    expect(handler.onWillAppear).not.toHaveBeenCalled();
    expect(handler.onDidReceiveSettings).not.toHaveBeenCalled();
    expect(handler.onSendToPlugin).not.toHaveBeenCalled();
    expect(handler.onWillDisappear).not.toHaveBeenCalled();
    expect(fake.log.warn).not.toHaveBeenCalled();
  });

  it("delivers a second willAppear for a live context as one settings change carrying its settings", async () => {
    const handler = { onWillAppear: vi.fn(), onDidReceiveSettings: vi.fn() };
    const { fake } = setup(handler);

    fake.emit("willAppear", "ctx-1", { settings: { mode: "first" } });
    fake.emit("willAppear", "ctx-1", { settings: { mode: "second" } });
    await Promise.resolve();

    expect(handler.onWillAppear).toHaveBeenCalledOnce();
    expect(handler.onWillAppear.mock.calls[0][0].payload.settings).toEqual({ mode: "first" });
    expect(handler.onDidReceiveSettings).toHaveBeenCalledOnce();
    expect(handler.onDidReceiveSettings.mock.calls[0][0].action.id).toBe("ctx-1");
    expect(handler.onDidReceiveSettings.mock.calls[0][0].payload.settings).toEqual({ mode: "second" });
    expect(fake.scopes).toContain("Lifecycle");
    expect(fake.log.debug).toHaveBeenCalledWith(
      "Context ctx-1: willAppear arrived while live, delivered as a settings change",
    );
  });

  it("logs a drop for a context that never appeared through its own ContextEventOrder scope, warning once", () => {
    const { fake } = setup({ onKeyDown: vi.fn() });

    fake.emit("keyDown", "ctx-ghost");
    fake.emit("keyDown", "ctx-ghost");

    expect(fake.scopes).toContain("ContextEventOrder");
    expect(fake.log.warn).toHaveBeenCalledExactlyOnceWith(
      "Dropped keyDown for ctx-ghost: it never appeared (the host sent no willAppear for it)",
    );
  });

  it("bridges a UUID once: registering it again replaces the handler and adds no second SDK route", () => {
    const first = { onWillAppear: vi.fn(), onKeyDown: vi.fn() };
    const second = { onWillAppear: vi.fn(), onKeyDown: vi.fn() };
    const { fake, adapter } = setup(first);

    expect(fake.listenerCount("keyDown")).toBe(1);

    adapter.registerAction(UUID, second);

    expect(fake.listenerCount("keyDown")).toBe(1);

    fake.emit("willAppear", "ctx-1");
    fake.emit("keyDown", "ctx-1");

    expect(first.onWillAppear).not.toHaveBeenCalled();
    expect(first.onKeyDown).not.toHaveBeenCalled();
    expect(second.onWillAppear).toHaveBeenCalledOnce();
    expect(second.onKeyDown).toHaveBeenCalledOnce();
  });

  it("gates the broadcast on the context the SDK-wide listener is handed, not on any context being live", () => {
    const { fake, adapter } = setup({ onWillAppear: vi.fn(), onKeyDown: vi.fn() });
    const broadcast = vi.fn();

    adapter.onKeyDown(broadcast);
    fake.emit("willAppear", "ctx-live");
    fake.emit("keyDown", "ctx-other");

    expect(broadcast).not.toHaveBeenCalled();

    fake.emit("keyDown", "ctx-live");

    expect(broadcast).toHaveBeenCalledOnce();
  });
});

describe("ElgatoPlatformAdapter Property Inspector channel (#1864)", () => {
  const UUID = CONTEXT_EVENT_ORDER_ACTION_UUID;

  /** Let every queued task and its promise chain settle. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  /** A promise the test opens by hand, to hold a handler mid-run. */
  function gate(): { readonly promise: Promise<void>; open(): void } {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });

    return { promise, open };
  }

  /**
   * An adapter over the fake SDK with a handler that records the context
   * handle of every event it is given, by kind and context, so a test can send
   * through the handle an action would hold.
   */
  function setup(overrides: Partial<IDeckActionHandler> = {}) {
    const fake = createFakeSdk();
    const adapter = new ElgatoPlatformAdapter(fake.sd);
    const handles = new Map<string, IDeckActionContext>();
    const keep =
      (kind: string) =>
      async (ev: { action: IDeckActionContext }): Promise<void> => {
        handles.set(`${kind}:${ev.action.id}`, ev.action);
      };
    const handler: IDeckActionHandler = {
      onWillAppear: keep("willAppear"),
      onWillDisappear: keep("willDisappear"),
      onSendToPlugin: keep("sendToPlugin"),
      ...overrides,
    };

    adapter.registerAction(UUID, handler);

    /** The handle the last `kind` event for `context` carried. */
    const handle = (kind: string, context: string): IDeckActionContext => {
      const found = handles.get(`${kind}:${context}`);

      if (found === undefined) throw new Error(`no ${kind} reached the handler for ${context}`);

      return found;
    };

    return { fake, adapter, handle };
  }

  it("sends at once while the SDK's ui.action is the context", async () => {
    const { fake, handle } = setup();

    fake.emit("willAppear", "ctx-1");
    fake.piAppear("ctx-1");
    await handle("willAppear", "ctx-1").sendToPropertyInspector({ event: "now" });

    expect(fake.sent).toEqual([{ context: "ctx-1", payload: { event: "now" } }]);
  });

  it("holds the latest payload while no PI is visible, each new one replacing the last, and sends it once that PI appears", async () => {
    const { fake, handle } = setup();

    fake.emit("willAppear", "ctx-1");
    const action = handle("willAppear", "ctx-1");

    await expect(action.sendToPropertyInspector({ value: 1 })).resolves.toBeUndefined();
    await action.sendToPropertyInspector({ value: 2 });

    expect(fake.sent).toEqual([]);
    expect(fake.ui.sendToPropertyInspector).not.toHaveBeenCalled();

    fake.piAppear("ctx-1");
    await settle();

    expect(fake.sent).toEqual([{ context: "ctx-1", payload: { value: 2 } }]);

    // Sent once: the next appearance of the same PI finds nothing held.
    fake.piDisappear("ctx-1");
    fake.piAppear("ctx-1");
    await settle();

    expect(fake.sent).toHaveLength(1);
  });

  it("never hands one context's payload to another context's visible PI, and flushes it only on its own PI's appearance", async () => {
    const { fake, handle } = setup();

    fake.emit("willAppear", "ctx-1");
    fake.emit("willAppear", "ctx-2");
    fake.piAppear("ctx-2");
    await handle("willAppear", "ctx-1").sendToPropertyInspector({ for: "ctx-1" });

    expect(fake.sent).toEqual([]);

    fake.piDisappear("ctx-2");
    fake.piAppear("ctx-2");
    await settle();

    expect(fake.sent).toEqual([]);

    fake.piDisappear("ctx-2");
    fake.piAppear("ctx-1");
    await settle();

    expect(fake.sent).toEqual([{ context: "ctx-1", payload: { for: "ctx-1" } }]);
  });

  it("answers a request that arrives before propertyInspectorDidAppear once the PI appears", async () => {
    const { fake } = setup({
      // What BaseAction's effective-settings channel does: answer through the event's own context.
      onSendToPlugin: async (ev) => {
        if (ev.message.event === "request") await ev.action.sendToPropertyInspector({ event: "answer" });
      },
    });

    fake.emit("willAppear", "ctx-1");
    fake.emit("sendToPlugin", "ctx-1", { message: { event: "request" } });
    await settle();

    expect(fake.sent).toEqual([]);

    fake.piAppear("ctx-1");
    await settle();

    expect(fake.sent).toEqual([{ context: "ctx-1", payload: { event: "answer" } }]);
  });

  it("drops the held payload at the arrival of the context's willDisappear, before its teardown runs", async () => {
    const held = gate();
    const onWillDisappear = vi.fn(async () => undefined);
    const { fake, handle } = setup({ onSendToPlugin: () => held.promise, onWillDisappear });

    fake.emit("willAppear", "ctx-1");
    await handle("willAppear", "ctx-1").sendToPropertyInspector({ value: "stale" });

    // A PI message in flight keeps the disappear queued behind it.
    fake.emit("sendToPlugin", "ctx-1", { message: { event: "slow" } });
    fake.emit("willDisappear", "ctx-1");
    await settle();

    expect(onWillDisappear).not.toHaveBeenCalled();

    fake.piAppear("ctx-1");
    await settle();

    expect(fake.sent).toEqual([]);

    held.open();
    await settle();

    expect(onWillDisappear).toHaveBeenCalledOnce();
  });

  it("holds nothing for a send made after the context's willDisappear arrived and before it appeared again, so the later appearance never shows it", async () => {
    const held = gate();
    const { fake } = setup({
      onSendToPlugin: async (ev) => {
        await held.promise;
        await ev.action.sendToPropertyInspector({ value: "after-disappear" });
      },
    });

    fake.emit("willAppear", "ctx-1");
    fake.emit("sendToPlugin", "ctx-1", { message: { event: "request" } });
    fake.emit("willDisappear", "ctx-1");
    held.open();
    await settle();

    fake.emit("willAppear", "ctx-1");
    fake.piAppear("ctx-1");
    await settle();

    expect(fake.sent).toEqual([]);
    expect(fake.log.debug).toHaveBeenCalledWith(
      "Dropped a Property Inspector payload for ctx-1: the context is not live",
    );
  });

  it("an ended appearance's request, run once the context has appeared again, gets no answer for the new appearance to show", async () => {
    // The route cannot tell which appearance a send came from; the channel
    // answers no request whose appearance has ended (#1940), so nothing the
    // old appearance would send outlives its disappear.
    const settling = gate();
    const request = { event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: 1 };
    const channel = new EffectiveSettingsChannel(silentLogger, () => ({ "dial.mode": "old" }));
    const { fake } = setup({
      onDidReceiveSettings: () => settling.promise,
      onSendToPlugin: (ev) => channel.handle(ev),
    });

    fake.emit("willAppear", "ctx-1");
    fake.emit("didReceiveSettings", "ctx-1");
    fake.emit("sendToPlugin", "ctx-1", { message: request });
    fake.emit("willDisappear", "ctx-1");
    fake.emit("willAppear", "ctx-1");
    settling.open();
    await settle();
    fake.piAppear("ctx-1");
    await settle();

    expect(fake.sent).toEqual([]);

    // The new appearance's own request is answered.
    fake.emit("sendToPlugin", "ctx-1", { message: request });
    await settle();

    expect(fake.sent).toEqual([
      { context: "ctx-1", payload: { event: "effectiveSettings", version: 1, values: { "dial.mode": "old" } } },
    ]);
  });

  it("gives the willDisappear's context a send that does nothing, even with its PI visible", async () => {
    const { fake, handle } = setup();

    fake.emit("willAppear", "ctx-1");
    fake.piAppear("ctx-1");
    fake.emit("willDisappear", "ctx-1");
    await settle();

    await expect(handle("willDisappear", "ctx-1").sendToPropertyInspector({ value: 1 })).resolves.toBeUndefined();
    expect(fake.ui.sendToPropertyInspector).not.toHaveBeenCalled();

    fake.emit("willAppear", "ctx-1");
    fake.piDisappear("ctx-1");
    fake.piAppear("ctx-1");
    await settle();

    expect(fake.sent).toEqual([]);
  });

  it("delivers a plain-object payload, carrying its arrival fields, and never one that is not a plain object", async () => {
    const onSendToPlugin = vi.fn(async () => undefined);
    const { fake } = setup({ onSendToPlugin });

    fake.emit("willAppear", "ctx-1");

    for (const message of [["openSettings"], "openSettings", 42, null, true]) {
      fake.emit("sendToPlugin", "ctx-1", { message });
    }

    await settle();

    expect(onSendToPlugin).not.toHaveBeenCalled();
    expect(fake.log.warn).not.toHaveBeenCalled();

    fake.emit("sendToPlugin", "ctx-1", { message: { event: "request" } });
    await settle();

    expect(onSendToPlugin).toHaveBeenCalledOnce();
    const [ev] = onSendToPlugin.mock.calls[0] as unknown as [IDeckSendToPluginEvent];

    expect(ev.action.id).toBe("ctx-1");
    expect(ev.message).toEqual({ event: "request" });
    expect(ev.isSuperseded?.()).toBe(false);
    expect(ev.hasAppearanceEnded?.()).toBe(false);
  });

  it("lets the adapter's own SDK-wide listener and the action's route both see a command frame", async () => {
    const onSendToPlugin = vi.fn(async () => undefined);
    const { fake, adapter } = setup({ onSendToPlugin });
    const openSettings = vi.fn();

    adapter.onOpenSettingsRequest(openSettings);
    fake.emit("willAppear", "ctx-1");
    fake.emit("sendToPlugin", "ctx-1", { message: { event: "openSettings" } });
    await settle();

    expect(openSettings).toHaveBeenCalledOnce();
    expect(onSendToPlugin).toHaveBeenCalledOnce();
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("socket closed");
      },
    ],
    ["rejects", () => Promise.reject(new Error("socket closed"))],
  ])("resolves and logs at debug when the SDK's send %s", async (_how, failure) => {
    const { fake, handle } = setup();

    fake.emit("willAppear", "ctx-1");
    fake.piAppear("ctx-1");
    fake.ui.sendToPropertyInspector.mockImplementationOnce(failure as () => Promise<void>);

    await expect(handle("willAppear", "ctx-1").sendToPropertyInspector({ value: 1 })).resolves.toBeUndefined();
    expect(fake.scopes).toContain("PropertyInspector");
    expect(fake.log.debug).toHaveBeenCalledWith("Property Inspector send for ctx-1 failed: Error: socket closed");
  });

  it("logs nothing and creates no logger scope until the channel has something to say", () => {
    const fake = createFakeSdk();

    new ElgatoPlatformAdapter(fake.sd);
    fake.piAppear("ctx-1");

    expect(fake.scopes).toEqual([]);
  });
});
