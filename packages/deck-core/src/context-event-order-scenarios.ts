/**
 * The per-context ordering contract suite every deck adapter runs (#1597,
 * decision 6). Reached as `@iracedeck/deck-core/testing`; never imported by
 * production code.
 *
 * Each scenario is a plain async function over a {@link ContextEventOrderHarness}
 * the adapter's test supplies; it registers its own recording handler through
 * the adapter's real `registerAction`, drives host events through the harness's
 * `emit`, and throws when a rule of `IDeckPlatformAdapter.registerAction`'s
 * contract is broken. Nothing here imports `vitest`: an adapter's test runs the
 * list with `it.each(CONTEXT_EVENT_ORDER_SCENARIOS)("$name", ({ run }) => run(createHarness()))`,
 * one fresh harness per scenario, and `scripts/deck-adapter-order-contract.test.mjs`
 * fails an adapter package whose tests do not.
 *
 * Every drop check is preceded by a delivery check on the same harness, so a
 * harness whose `emit` reaches nothing fails rather than passing vacuously.
 *
 * deck-core's own test runs the list against reference adapters kept beside
 * it (`context-event-order-reference-adapters.test-support.ts`) — one that
 * calls handlers at arrival, one that serialises everything, one that fires
 * broadcasts inside the task, one that decides liveness there, ordered ones
 * that each break one rule of the late appear or the arrival fields, one that
 * routes no PI message although its harness says `"routed"`, one that holds a
 * PI message behind the appear only, and one whose sends reach no PI —
 * asserting scenario by scenario which reference each fails on, so no scenario
 * can pass vacuously, and against one built on `ContextEventOrder` on which
 * every scenario passes.
 *
 * Two rules hold on every host and are checked here: input, a settings change
 * or a step for a context the host never appeared is dropped (no adapter
 * synthesises an appear, since no host hands it the settings with the input),
 * and a host `willAppear` for a context that is already live is delivered as
 * `didReceiveSettings` with that frame's settings, ordered as an exclusive
 * event, never as a second `onWillAppear`.
 *
 * A third is checked since #1761: every event the adapter builds carries its
 * `ContextEventOrder` arrival's `isSuperseded`, which `BaseAction.updateSettings`
 * reads so a write never reverts a newer settings change. A fourth since
 * #1824: every event also carries its arrival's `hasAppearanceEnded`, which
 * stays false through a settings change (a live context's late appear
 * included) and turns true once a disappear or a re-appear arrives, so a write
 * from an appearance that has ended is never applied to the next one. An
 * adapter puts both through `arrivalEventFields`.
 *
 * Since #1864 the suite also holds the Property Inspector channel. A harness
 * states `piMessages`: `"routed"` when its adapter delivers a PI's
 * `sendToPlugin` to the action, ordered as the `sendToPlugin` kind (it waits
 * for an appear or a settings change in flight, never for input, is dropped
 * for a context that is not live or a payload that is not a plain object, and
 * its event carries the arrival fields), and a payload a live context sends
 * through `sendToPropertyInspector` reaches that context's PI once, unchanged,
 * and no other's, which the harness reports through `piSent`; or `"none"` when
 * its host has no PI route, which then delivers no PI message at all. Either
 * way every context's `sendToPropertyInspector` resolves with no PI open. A
 * `"none"` harness is never asked to emit `sendToPlugin` unless it lists it in
 * `hostEvents`, and its `piSent` and `showPropertyInspector` are never called.
 */
import type { ContextHandlerEventKind } from "./context-event-order.js";
import type {
  IDeckActionContext,
  IDeckActionHandler,
  IDeckArrivalFields,
  IDeckDialRotateEvent,
  IDeckEvent,
  IDeckPlatformAdapter,
  IDeckSendToPluginEvent,
  IDeckTouchTapEvent,
} from "./types.js";

/** The action UUID the suite registers its handler under; a harness routes this UUID's events. */
export const CONTEXT_EVENT_ORDER_ACTION_UUID = "com.iracedeck.testing.context-event-order";

/**
 * A host event the harness delivers, named as the handler events are.
 * `sendToPlugin` is a Property Inspector's message (#1864): the suite emits it
 * on a harness whose `piMessages` is `"routed"`, and on a `"none"` one only
 * when its `hostEvents` lists it.
 */
export type ContextEventOrderHostEvent = ContextHandlerEventKind;

/** The input host events, in the order the suite drives them. */
export const CONTEXT_EVENT_ORDER_INPUT_EVENTS: readonly ContextEventOrderHostEvent[] = [
  "keyDown",
  "keyUp",
  "dialDown",
  "dialUp",
  "dialRotate",
  "touchTap",
];

/**
 * Every lifecycle and input host event, for a harness whose host sends them
 * all (Elgato). A PI's `sendToPlugin` is not among them: whether the suite
 * drives it is the harness's `piMessages`.
 */
export const CONTEXT_EVENT_ORDER_HOST_EVENTS: readonly ContextEventOrderHostEvent[] = [
  "willAppear",
  "willDisappear",
  "didReceiveSettings",
  ...CONTEXT_EVENT_ORDER_INPUT_EVENTS,
];

/**
 * What a scenario may ask the host event to carry. Every field is optional and
 * the harness fills its host's defaults for the rest; a scenario that passes
 * none is driving the order, not the payload.
 */
export interface ContextEventOrderPayload {
  readonly settings?: Record<string, unknown>;
  /**
   * `willAppear` only: the controller the context appears as. The suite drives
   * the dial input kinds on a context appeared as `Encoder`, so a host that
   * promotes a Keypad context on dial input sees no promotion in the ordering
   * scenarios. The harness reports it the way its host would — the frame's
   * `controller` on a WebSocket host, a dial-shaped fake action on Elgato.
   */
  readonly controller?: "Keypad" | "Encoder";
  /** `dialRotate` only. */
  readonly ticks?: number;
  /** `dialRotate` only. */
  readonly pressed?: boolean;
  /**
   * `sendToPlugin` only: the PI's payload, put on the host frame exactly as
   * given; the harness fills `{}` when it is absent. Normally a plain object;
   * the suite also passes an array, a string, a number and `null` to check the
   * adapter drops them, which is why it is typed `unknown`.
   */
  readonly message?: unknown;
}

/**
 * The part of `IDeckPlatformAdapter` the suite drives: the registration it
 * puts its recording handler through, and the three broadcasts it counts.
 * Narrowed so a test double of an adapter (deck-core's references) need not
 * implement the whole interface.
 */
export type ContextEventOrderAdapter = Pick<
  IDeckPlatformAdapter,
  "registerAction" | "onKeyDown" | "onDialDown" | "onDialRotate"
>;

/**
 * What an adapter's test supplies to run the suite. Make one per scenario: a
 * scenario leaves contexts live and handlers registered behind it.
 */
export interface ContextEventOrderHarness {
  /** The adapter under test, constructed over a fake host. */
  readonly adapter: ContextEventOrderAdapter;
  /**
   * The host events this host sends, so the suite drives each input kind the
   * adapter dispatches and no other. Elgato sends them all
   * ({@link CONTEXT_EVENT_ORDER_HOST_EVENTS}); Mirabox has no `dialUp` or
   * `touchTap` host event, since its `dialDown` runs the handler's down and
   * up. Must include the three lifecycle events and `keyDown`. A `"none"`
   * harness whose host does send PI frames may list `sendToPlugin` too, so the
   * suite shows the adapter drops them; a `"routed"` one need not.
   */
  readonly hostEvents: readonly ContextEventOrderHostEvent[];
  /**
   * Whether the adapter routes Property Inspector messages (#1864), stated,
   * never omitted. `"routed"` holds both directions: a PI's `sendToPlugin` for
   * a context reaches the action's `onSendToPlugin`, ordered as the
   * `sendToPlugin` kind, and `emit` delivers one through the host's real
   * dispatch; and a payload a live context sends through
   * `sendToPropertyInspector` reaches that context's PI, which
   * {@link piSent} reports. `"none"`: the host has no PI route, so the adapter
   * delivers no PI message and its contexts' `sendToPropertyInspector` is a
   * no-op; the routed scenarios then pass without driving anything.
   */
  readonly piMessages: "routed" | "none";
  /**
   * The payloads the fake host has delivered to `context`'s Property
   * Inspector so far, in delivery order (#1864): what left the adapter
   * through the host's real outbound path, read where the harness can see it,
   * such as the fake SDK's `ui.sendToPropertyInspector` record on Elgato (the
   * context the SDK's `ui.action` named at the send) or the
   * `sendToPropertyInspector` frames a WebSocket host's client wrote for that
   * context. A payload the adapter still holds, or dropped, is not in it. Each
   * entry is the payload as the PI would see it; the suite compares by JSON,
   * so a wire copy is fine.
   *
   * Required on every harness, so delivery is stated, never omitted; only
   * consulted when `piMessages` is `"routed"`, so a `"none"` harness may
   * return `[]`.
   */
  piSent(context: string): readonly unknown[];
  /**
   * The host shows `context`'s Property Inspector, as when the user selects
   * its key (#1864): the fake SDK's `propertyInspectorDidAppear` on Elgato,
   * whose SDK addresses only the PI it saw appear, so a payload sent before
   * that is held until now. A no-op on a WebSocket host, whose frame goes out
   * at the send whether or not a PI is open. Synchronous or not; the suite
   * settles after it either way.
   *
   * Required on every harness, like {@link piSent}; only called when
   * `piMessages` is `"routed"`, so a `"none"` harness may make it a no-op.
   */
  showPropertyInspector(context: string): void | Promise<void>;
  /**
   * Deliver one host event for `context` **synchronously**, through the
   * adapter's real dispatch — a fake SDK emitting to the registered
   * `BridgeAction` on Elgato, the client's routed action event on a WebSocket
   * host — exactly as the host would, and return without awaiting what the
   * dispatch started. The event is for {@link CONTEXT_EVENT_ORDER_ACTION_UUID}.
   * Only called with an event in `hostEvents`, or with `sendToPlugin` when
   * `piMessages` is `"routed"`.
   */
  emit(event: ContextEventOrderHostEvent, context: string, payload?: ContextEventOrderPayload): void;
}

/** One rule of the contract, as a named check over a fresh harness. */
export interface ContextEventOrderScenario {
  readonly name: string;
  /** Throws, with the rule and what happened instead, when the adapter breaks it. */
  run(harness: ContextEventOrderHarness): Promise<void>;
}

/** A promise the scenario opens by hand, standing in for a handler's await. */
interface Gate {
  readonly promise: Promise<void>;
  open(): void;
}

function gate(): Gate {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });

  return { promise, open };
}

/**
 * Let every promise continuation that is ready run, including the chains they
 * start. A bounded microtask loop rather than a timer, so it works under fake
 * timers and takes no dependency on the host's clock; an adapter's dispatch
 * from `emit` to the handler is promise hops only, far fewer than this.
 */
async function settle(): Promise<void> {
  for (let hop = 0; hop < 100; hop += 1) await Promise.resolve();
}

/** The handler calls recorded so far, plus the subscriptions the action-shaped fake holds. */
interface Recording {
  readonly calls: string[];
  readonly subscriptions: Set<string>;
  /** The settings each `onDidReceiveSettings` call carried, in call order. */
  readonly settingsReceived: unknown[];
  /** The message each `onSendToPlugin` call carried, in call order (#1864). */
  readonly messagesReceived: unknown[];
  /** The context handle each handler call carried, in call order. */
  readonly actions: Array<{ readonly kind: ContextHandlerEventKind; readonly action: IDeckActionContext }>;
  readonly handler: IDeckActionHandler;
}

/**
 * The suite's handler: records `<event>` when a handler method starts and
 * `<event>:done` when it finishes, awaiting the gate given for that event in
 * between. Shaped like an action's lifecycle: the appear subscribes the context
 * id after its await, the disappear unsubscribes it, so the leak the contract
 * closes shows up as a subscription left behind.
 */
function record(gates: Partial<Record<ContextHandlerEventKind, Gate>> = {}): Recording {
  const calls: string[] = [];
  const subscriptions = new Set<string>();
  const settingsReceived: unknown[] = [];
  const messagesReceived: unknown[] = [];
  const actions: Recording["actions"] = [];

  const step = async (event: ContextHandlerEventKind, ev: IDeckEvent<unknown>): Promise<void> => {
    calls.push(event);
    actions.push({ kind: event, action: ev.action });

    if (event === "didReceiveSettings") settingsReceived.push(ev.payload.settings);

    const open = gates[event];

    if (open) await open.promise;

    if (event === "willAppear") subscriptions.add(ev.action.id);

    if (event === "willDisappear") subscriptions.delete(ev.action.id);

    calls.push(`${event}:done`);
  };

  const handler: IDeckActionHandler = {
    onWillAppear: (ev) => step("willAppear", ev),
    onWillDisappear: (ev) => step("willDisappear", ev),
    onDidReceiveSettings: (ev) => step("didReceiveSettings", ev),
    onKeyDown: (ev) => step("keyDown", ev),
    onKeyUp: (ev) => step("keyUp", ev),
    onDialDown: (ev) => step("dialDown", ev),
    onDialUp: (ev) => step("dialUp", ev),
    onDialRotate: (ev: IDeckDialRotateEvent<unknown>) => step("dialRotate", ev),
    onTouchTap: (ev: IDeckTouchTapEvent<unknown>) => step("touchTap", ev),
    onSendToPlugin: async (ev: IDeckSendToPluginEvent) => {
      calls.push("sendToPlugin");
      actions.push({ kind: "sendToPlugin", action: ev.action });
      messagesReceived.push(ev.message);

      const open = gates.sendToPlugin;

      if (open) await open.promise;

      calls.push("sendToPlugin:done");
    },
  };

  return { calls, subscriptions, settingsReceived, messagesReceived, actions, handler };
}

function same(actual: readonly string[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every((value, index) => value === expected[index]);
}

/** Throws when the recorded calls are not exactly `expected`, naming the rule. */
function expectCalls(rule: string, actual: readonly string[], expected: readonly string[]): void {
  if (same(actual, expected)) return;

  throw new Error(`${rule}: expected handler calls [${expected.join(", ")}] but saw [${actual.join(", ")}]`);
}

function expectCount(rule: string, what: string, actual: number, expected: number): void {
  if (actual === expected) return;

  throw new Error(`${rule}: expected ${what} to have fired ${expected} time(s) but it fired ${actual}`);
}

/** The input kinds this harness's host sends. */
function supportedInputs(harness: ContextEventOrderHarness): readonly ContextEventOrderHostEvent[] {
  return CONTEXT_EVENT_ORDER_INPUT_EVENTS.filter((event) => harness.hostEvents.includes(event));
}

/** `emit` with the payload an input kind needs. */
function emitInput(harness: ContextEventOrderHarness, event: ContextEventOrderHostEvent, context: string): void {
  harness.emit(event, context, event === "dialRotate" ? { ticks: 1, pressed: false } : undefined);
}

const DIAL_INPUTS: ReadonlySet<ContextEventOrderHostEvent> = new Set(["dialDown", "dialUp", "dialRotate", "touchTap"]);

/** The controller a context is appeared as before `event` is driven on it. */
function controllerFor(event: ContextEventOrderHostEvent): "Keypad" | "Encoder" {
  return DIAL_INPUTS.has(event) ? "Encoder" : "Keypad";
}

/**
 * Appear `context` and deliver a `keyDown` to it, settled, so the harness is
 * shown to reach the handler before a drop check on the same harness.
 */
async function proveDelivery(harness: ContextEventOrderHarness, calls: string[], context: string): Promise<void> {
  harness.emit("willAppear", context);
  await settle();
  harness.emit("keyDown", context);
  await settle();

  expectCalls("the harness delivers events to the handler (delivery check before a drop check)", calls.slice(-4), [
    "willAppear",
    "willAppear:done",
    "keyDown",
    "keyDown:done",
  ]);
}

const slowAppearThenEarlyDisappear: ContextEventOrderScenario = {
  name: "a slow appear, then an early disappear: the disappear starts only after the appear settles",
  async run({ adapter, emit }) {
    const appear = gate();
    const { calls, subscriptions, handler } = record({ willAppear: appear });
    const rule = "a willDisappear waits for the willAppear of its context";

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    emit("willAppear", "ctx-1");
    emit("willDisappear", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear"]);

    appear.open();
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "willDisappear", "willDisappear:done"]);

    if (subscriptions.size !== 0) {
      throw new Error(`${rule}: the context is gone but its appear's subscription was left behind (the #1597 leak)`);
    }
  },
};

const noOvertaking: ContextEventOrderScenario = {
  name: "no overtaking: with an appear in flight, an input then a disappear run in that order, each after the one before settles",
  async run({ adapter, emit }) {
    const appear = gate();
    const press = gate();
    const { calls, handler } = record({ willAppear: appear, keyDown: press });
    const rule = "input waits for an earlier lifecycle event, and a lifecycle event waits for input in flight";

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    emit("willAppear", "ctx-1");
    emit("keyDown", "ctx-1");
    emit("willDisappear", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear"]);

    appear.open();
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "keyDown"]);

    press.open();
    await settle();

    expectCalls(rule, calls, [
      "willAppear",
      "willAppear:done",
      "keyDown",
      "keyDown:done",
      "willDisappear",
      "willDisappear:done",
    ]);
  },
};

const everyInputKindWaitsForLifecycle: ContextEventOrderScenario = {
  name: "every supported input kind waits for an earlier lifecycle event and holds a later one",
  async run(harness) {
    const inputs = supportedInputs(harness);

    if (inputs.length === 0) throw new Error("the harness declares no input host event; it must at least send keyDown");

    // One registration for every kind, as production registers each UUID once:
    // the gates are swapped per kind, and `record` reads them when a call starts.
    const gates: Partial<Record<ContextHandlerEventKind, Gate>> = {};
    const { calls, handler } = record(gates);

    harness.adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    for (const kind of inputs) {
      const appear = gate();
      const input = gate();
      const rule = `${kind} waits for an earlier willAppear and holds a later willDisappear`;
      const context = `ctx-${kind}`;
      const from = calls.length;
      // A host event may be several handler calls (Mirabox's dialDown runs
      // dialUp too): only the lifecycle calls and the kind under test are compared.
      const relevant = (): string[] =>
        calls.slice(from).filter((call) => /^will(Appear|Disappear)/.test(call) || call.startsWith(kind));

      for (const key of Object.keys(gates) as ContextHandlerEventKind[]) delete gates[key];

      gates.willAppear = appear;
      gates[kind] = input;

      harness.emit("willAppear", context, { controller: controllerFor(kind) });
      emitInput(harness, kind, context);
      harness.emit("willDisappear", context);
      await settle();

      expectCalls(rule, relevant(), ["willAppear"]);

      appear.open();
      await settle();

      expectCalls(rule, relevant(), ["willAppear", "willAppear:done", kind]);

      input.open();
      await settle();

      expectCalls(rule, relevant(), [
        "willAppear",
        "willAppear:done",
        kind,
        `${kind}:done`,
        "willDisappear",
        "willDisappear:done",
      ]);
    }
  },
};

const settingsChangeIsExclusive: ContextEventOrderScenario = {
  name: "a settings change is exclusive: input waits for it, and it waits for input in flight",
  async run({ adapter, emit }) {
    const settings = gate();
    const press = gate();
    const { calls, handler } = record({ didReceiveSettings: settings, keyDown: press });
    const rule = "didReceiveSettings waits for every earlier event of its context and holds every later one";
    const upToPress = ["willAppear", "willAppear:done", "didReceiveSettings", "didReceiveSettings:done", "keyDown"];

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    emit("willAppear", "ctx-1");
    await settle();
    emit("didReceiveSettings", "ctx-1");
    emit("keyDown", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "didReceiveSettings"]);

    settings.open();
    await settle();

    expectCalls(rule, calls, upToPress);

    // The press is now in flight on its gate; a second settings change waits for it.
    emit("didReceiveSettings", "ctx-1");
    await settle();

    expectCalls(rule, calls, upToPress);

    press.open();
    await settle();

    expectCalls(rule, calls, [...upToPress, "keyDown:done", "didReceiveSettings", "didReceiveSettings:done"]);
  },
};

const reappearWaitsForTeardown: ContextEventOrderScenario = {
  name: "a re-appear after a disappear runs only after the teardown settles",
  async run({ adapter, emit }) {
    const teardown = gate();
    const { calls, handler } = record({ willDisappear: teardown });
    const rule = "a willAppear after a willDisappear of the same context waits for that teardown";

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    emit("willAppear", "ctx-1");
    await settle();
    emit("willDisappear", "ctx-1");
    emit("willAppear", "ctx-1");
    emit("keyDown", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "willDisappear"]);

    teardown.open();
    await settle();

    expectCalls(rule, calls, [
      "willAppear",
      "willAppear:done",
      "willDisappear",
      "willDisappear:done",
      "willAppear",
      "willAppear:done",
      "keyDown",
      "keyDown:done",
    ]);
  },
};

const lateAppearForLiveContext: ContextEventOrderScenario = {
  name: "a willAppear for a context that is already live is one didReceiveSettings with the frame's settings, never a second onWillAppear",
  async run({ adapter, emit }) {
    const press = gate();
    const { calls, settingsReceived, handler } = record({ keyDown: press });
    const rule =
      "a host willAppear for a live context is delivered as didReceiveSettings carrying the frame's settings, ordered as exclusive";

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    emit("willAppear", "ctx-1", { settings: { marker: 1 } });
    await settle();
    // A press in flight, so the second appear's settings call has something to wait for.
    emit("keyDown", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "keyDown"]);

    emit("willAppear", "ctx-1", { settings: { marker: 2 } });
    await settle();

    // Exclusive: it waits for the press in flight, and never runs as an appear.
    expectCalls(rule, calls, ["willAppear", "willAppear:done", "keyDown"]);

    press.open();
    await settle();

    expectCalls(rule, calls, [
      "willAppear",
      "willAppear:done",
      "keyDown",
      "keyDown:done",
      "didReceiveSettings",
      "didReceiveSettings:done",
    ]);

    const [received] = settingsReceived;

    if (settingsReceived.length !== 1 || (received as { marker?: unknown } | undefined)?.marker !== 2) {
      throw new Error(
        `${rule}: expected one settings call carrying the second frame's settings but saw ${JSON.stringify(settingsReceived)}`,
      );
    }
  },
};

const inputAfterDisappearIsDropped: ContextEventOrderScenario = {
  name: "input after a disappear is dropped",
  async run(harness) {
    const { calls, handler } = record();
    const rule = "an event for a context whose willDisappear has arrived never reaches the handler";

    harness.adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    await proveDelivery(harness, calls, "ctx-1");
    harness.emit("willDisappear", "ctx-1");
    await settle();

    const delivered = [
      "willAppear",
      "willAppear:done",
      "keyDown",
      "keyDown:done",
      "willDisappear",
      "willDisappear:done",
    ];

    expectCalls(rule, calls, delivered);

    for (const kind of supportedInputs(harness)) emitInput(harness, kind, "ctx-1");

    harness.emit("didReceiveSettings", "ctx-1");
    harness.emit("willDisappear", "ctx-1");
    await settle();

    expectCalls(rule, calls, delivered);
  },
};

const inputBeforeAppearIsDropped: ContextEventOrderScenario = {
  name: "input before any appear is dropped",
  async run(harness) {
    const { calls, handler } = record();
    const rule = "an event for a context the host never sent a willAppear for never reaches the handler";

    harness.adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    // Another context first, so the drop below is a drop and not a harness that reaches nothing.
    await proveDelivery(harness, calls, "ctx-2");
    calls.length = 0;

    for (const kind of supportedInputs(harness)) emitInput(harness, kind, "ctx-1");

    harness.emit("didReceiveSettings", "ctx-1");
    harness.emit("willDisappear", "ctx-1");
    await settle();

    expectCalls(rule, calls, []);
  },
};

const twoInputsRunConcurrently: ContextEventOrderScenario = {
  name: "two inputs run concurrently (both start before either settles)",
  async run({ adapter, emit }) {
    const press = gate();
    const { calls, handler } = record({ keyDown: press });
    const rule = "input does not wait for earlier input";

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    emit("willAppear", "ctx-1");
    await settle();
    emit("keyDown", "ctx-1");
    emit("keyDown", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "keyDown", "keyDown"]);

    press.open();
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "keyDown", "keyDown", "keyDown:done", "keyDown:done"]);
  },
};

/** The three broadcast counters the suite subscribes. */
interface Fired {
  keyDown: number;
  dialDown: number;
  dialRotate: number;
}

function subscribeBroadcasts(adapter: ContextEventOrderAdapter): Fired {
  const fired: Fired = { keyDown: 0, dialDown: 0, dialRotate: 0 };

  adapter.onKeyDown(() => {
    fired.keyDown += 1;
  });
  adapter.onDialDown(() => {
    fired.dialDown += 1;
  });
  adapter.onDialRotate(() => {
    fired.dialRotate += 1;
  });

  return fired;
}

function expectFired(rule: string, when: string, fired: Fired, expected: Fired): void {
  expectCount(rule, `the key-down broadcast ${when}`, fired.keyDown, expected.keyDown);
  expectCount(rule, `the dial-down broadcast ${when}`, fired.dialDown, expected.dialDown);
  expectCount(rule, `the dial-rotate broadcast ${when}`, fired.dialRotate, expected.dialRotate);
}

/** What the token scenarios keep of an event: its context handle and its arrival fields. */
type TokenEvent = IDeckArrivalFields & { readonly action: IDeckActionContext };

/**
 * Throws unless `ev` carries an `isSuperseded` that answers `expected` now.
 * `what` names the event and the moment, for the message.
 */
function expectSuperseded(rule: string, what: string, ev: TokenEvent | undefined, expected: boolean): void {
  if (ev === undefined) {
    throw new Error(`${rule}: ${what} never reached the handler (delivery check before a token check)`);
  }

  if (typeof ev.isSuperseded !== "function") {
    throw new Error(
      `${rule}: ${what} carries no isSuperseded; the adapter must put its ContextEventOrder arrival's isSuperseded on every event it builds`,
    );
  }

  const actual = ev.isSuperseded();

  if (actual === expected) return;

  throw new Error(`${rule}: expected ${what} to report isSuperseded() ${expected} but it reported ${actual}`);
}

const arrivalTokenOnEveryEvent: ContextEventOrderScenario = {
  name: "an event's isSuperseded is false while it runs alone, and true once a later settings event or disappear arrives",
  async run(harness) {
    const { adapter, emit } = harness;
    const rule = "every event carries its arrival's isSuperseded (#1761)";
    // Swapped per phase, and read when a call starts, as in the input-kind scenario.
    const gates: Partial<Record<ContextHandlerEventKind, Gate>> = {};
    const seen = new Map<string, TokenEvent>();
    const all: Array<{ readonly kind: ContextHandlerEventKind; readonly ev: TokenEvent }> = [];
    const last = (context: string, kind: ContextHandlerEventKind): TokenEvent | undefined =>
      seen.get(`${context}:${kind}`);

    const step = async (kind: ContextHandlerEventKind, ev: TokenEvent): Promise<void> => {
      seen.set(`${ev.action.id}:${kind}`, ev);
      all.push({ kind, ev });

      const open = gates[kind];

      if (open) await open.promise;
    };

    const handler: IDeckActionHandler = {
      onWillAppear: (ev) => step("willAppear", ev),
      onWillDisappear: (ev) => step("willDisappear", ev),
      onDidReceiveSettings: (ev) => step("didReceiveSettings", ev),
      onKeyDown: (ev) => step("keyDown", ev),
      onKeyUp: (ev) => step("keyUp", ev),
      onDialDown: (ev) => step("dialDown", ev),
      onDialUp: (ev) => step("dialUp", ev),
      onDialRotate: (ev: IDeckDialRotateEvent<unknown>) => step("dialRotate", ev),
      onTouchTap: (ev: IDeckTouchTapEvent<unknown>) => step("touchTap", ev),
      onSendToPlugin: (ev) => step("sendToPlugin", ev),
    };
    const clearGates = (): void => {
      for (const key of Object.keys(gates) as ContextHandlerEventKind[]) delete gates[key];
    };

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    // The lifecycle: an appear, a press and a settings change, each superseded
    // only by a later lifecycle arrival.
    const appear = gate();
    const press = gate();
    const settings = gate();

    gates.willAppear = appear;
    gates.keyDown = press;
    gates.didReceiveSettings = settings;

    emit("willAppear", "ctx-1");
    await settle();

    expectSuperseded(rule, "the willAppear while it runs alone", last("ctx-1", "willAppear"), false);

    // Input supersedes nothing: the press waits behind the appear.
    emit("keyDown", "ctx-1");
    await settle();

    expectSuperseded(rule, "the willAppear after a keyDown arrived", last("ctx-1", "willAppear"), false);

    // A settings change arrives while the appear still runs, queued behind it and the press.
    emit("didReceiveSettings", "ctx-1");
    await settle();

    expectSuperseded(rule, "the willAppear after a didReceiveSettings arrived", last("ctx-1", "willAppear"), true);

    appear.open();
    await settle();

    // The press arrived before the settings change, so it is superseded by it too.
    expectSuperseded(rule, "the keyDown that arrived before a didReceiveSettings", last("ctx-1", "keyDown"), true);

    press.open();
    await settle();

    expectSuperseded(rule, "the didReceiveSettings while it runs alone", last("ctx-1", "didReceiveSettings"), false);

    emit("willDisappear", "ctx-1");
    await settle();

    expectSuperseded(
      rule,
      "the didReceiveSettings after a willDisappear arrived",
      last("ctx-1", "didReceiveSettings"),
      true,
    );

    settings.open();
    await settle();

    expectSuperseded(rule, "the willDisappear, the last event to arrive", last("ctx-1", "willDisappear"), false);

    // A host appear for a live context, delivered as a settings change, carries its token too.
    clearGates();
    emit("willAppear", "ctx-late");
    await settle();

    const late = gate();

    gates.didReceiveSettings = late;
    emit("willAppear", "ctx-late", { settings: { marker: 2 } });
    await settle();

    expectSuperseded(
      rule,
      "the settings change a late willAppear was delivered as, while it runs alone",
      last("ctx-late", "didReceiveSettings"),
      false,
    );

    emit("willDisappear", "ctx-late");
    await settle();

    expectSuperseded(
      rule,
      "the settings change a late willAppear was delivered as, after a willDisappear arrived",
      last("ctx-late", "didReceiveSettings"),
      true,
    );

    late.open();
    await settle();

    // Every input kind this host sends: false alone, true once a settings change arrives behind it.
    for (const kind of supportedInputs(harness)) {
      const context = `ctx-token-${kind}`;
      const input = gate();

      clearGates();
      emit("willAppear", context, { controller: controllerFor(kind) });
      await settle();

      gates[kind] = input;
      emitInput(harness, kind, context);
      await settle();

      expectSuperseded(rule, `the ${kind} while it runs alone`, last(context, kind), false);

      emit("didReceiveSettings", context);
      await settle();

      expectSuperseded(rule, `the ${kind} after a didReceiveSettings arrived`, last(context, kind), true);

      input.open();
      await settle();
    }

    // A PI message (#1864), on a host that routes them, with the truth table of input.
    if (harness.piMessages === "routed") {
      const context = "ctx-token-sendToPlugin";
      const message = gate();

      clearGates();
      emit("willAppear", context);
      await settle();

      gates.sendToPlugin = message;
      emit("sendToPlugin", context, { message: { probe: "arrival-token" } });
      await settle();

      // Whether one arrives at all is the PI scenarios' check, whose delivery probe carries no `event`
      // either; this one checks the token of one that did.
      if (last(context, "sendToPlugin") !== undefined) {
        expectSuperseded(rule, "the sendToPlugin while it runs alone", last(context, "sendToPlugin"), false);

        emit("didReceiveSettings", context);
        await settle();

        expectSuperseded(
          rule,
          "the sendToPlugin after a didReceiveSettings arrived",
          last(context, "sendToPlugin"),
          true,
        );
      }

      message.open();
      await settle();
    }

    // And every other event the adapter built on the way: a release a host
    // event makes alongside its press (Mirabox's knob) included.
    for (const { kind, ev } of all) {
      if (typeof ev.isSuperseded !== "function") {
        throw new Error(`${rule}: a ${kind} for ${ev.action.id} carries no isSuperseded`);
      }
    }
  },
};

/**
 * Throws unless `ev` carries a `hasAppearanceEnded` that answers `expected`
 * now (#1824). `what` names the event and the moment, for the message.
 */
function expectAppearanceEnded(rule: string, what: string, ev: TokenEvent | undefined, expected: boolean): void {
  if (ev === undefined) {
    throw new Error(`${rule}: ${what} never reached the handler (delivery check before a token check)`);
  }

  if (typeof ev.hasAppearanceEnded !== "function") {
    throw new Error(
      `${rule}: ${what} carries no hasAppearanceEnded; the adapter must put its ContextEventOrder arrival's fields on every event it builds, through arrivalEventFields`,
    );
  }

  const actual = ev.hasAppearanceEnded();

  if (actual === expected) return;

  throw new Error(`${rule}: expected ${what} to report hasAppearanceEnded() ${expected} but it reported ${actual}`);
}

const appearanceTokenOnEveryEvent: ContextEventOrderScenario = {
  name: "an event's hasAppearanceEnded stays false through a settings change, and turns true once a disappear or a re-appear arrives",
  async run(harness) {
    const { adapter, emit } = harness;
    const rule =
      "every event carries its arrival's hasAppearanceEnded, and only a disappear or an appear ends it (#1824)";
    // Swapped per phase, and read when a call starts, as in the arrival-token scenario.
    const gates: Partial<Record<ContextHandlerEventKind, Gate>> = {};
    const seen = new Map<string, TokenEvent>();
    const all: Array<{ readonly kind: ContextHandlerEventKind; readonly ev: TokenEvent }> = [];
    const last = (context: string, kind: ContextHandlerEventKind): TokenEvent | undefined =>
      seen.get(`${context}:${kind}`);

    const step = async (kind: ContextHandlerEventKind, ev: TokenEvent): Promise<void> => {
      seen.set(`${ev.action.id}:${kind}`, ev);
      all.push({ kind, ev });

      const open = gates[kind];

      if (open) await open.promise;
    };

    const handler: IDeckActionHandler = {
      onWillAppear: (ev) => step("willAppear", ev),
      onWillDisappear: (ev) => step("willDisappear", ev),
      onDidReceiveSettings: (ev) => step("didReceiveSettings", ev),
      onKeyDown: (ev) => step("keyDown", ev),
      onKeyUp: (ev) => step("keyUp", ev),
      onDialDown: (ev) => step("dialDown", ev),
      onDialUp: (ev) => step("dialUp", ev),
      onDialRotate: (ev: IDeckDialRotateEvent<unknown>) => step("dialRotate", ev),
      onTouchTap: (ev: IDeckTouchTapEvent<unknown>) => step("touchTap", ev),
      onSendToPlugin: (ev) => step("sendToPlugin", ev),
    };
    const clearGates = (): void => {
      for (const key of Object.keys(gates) as ContextHandlerEventKind[]) delete gates[key];
    };

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    // The lifecycle: an appear outlives a settings change, and ends with the disappear's arrival.
    const appear = gate();
    const settings = gate();

    gates.willAppear = appear;
    gates.didReceiveSettings = settings;

    emit("willAppear", "ctx-1");
    await settle();

    expectAppearanceEnded(rule, "the willAppear while it runs alone", last("ctx-1", "willAppear"), false);

    // A settings change supersedes the appear but does not end its appearance.
    emit("didReceiveSettings", "ctx-1");
    await settle();

    expectAppearanceEnded(
      rule,
      "the willAppear after a didReceiveSettings arrived",
      last("ctx-1", "willAppear"),
      false,
    );

    emit("willDisappear", "ctx-1");
    await settle();

    expectAppearanceEnded(rule, "the willAppear after a willDisappear arrived", last("ctx-1", "willAppear"), true);

    appear.open();
    await settle();

    // The settings change arrived before the disappear, so its appearance has ended too.
    expectAppearanceEnded(
      rule,
      "the didReceiveSettings after a willDisappear arrived",
      last("ctx-1", "didReceiveSettings"),
      true,
    );

    settings.open();
    await settle();

    expectAppearanceEnded(rule, "the willDisappear, the last event to arrive", last("ctx-1", "willDisappear"), false);

    const firstAppear = last("ctx-1", "willAppear");
    const teardown = last("ctx-1", "willDisappear");

    // A re-appear: the tokens from before it read true, its own reads false.
    clearGates();
    emit("willAppear", "ctx-1");
    await settle();

    expectAppearanceEnded(rule, "the re-appear while it runs alone", last("ctx-1", "willAppear"), false);
    expectAppearanceEnded(rule, "the first willAppear after a disappear and a re-appear", firstAppear, true);
    expectAppearanceEnded(rule, "the willDisappear after a re-appear arrived", teardown, true);

    // A host appear for a live context is delivered as a settings change, and
    // ends the appearance of no event before it.
    emit("willAppear", "ctx-late");
    await settle();

    const press = gate();

    gates.keyDown = press;
    emit("keyDown", "ctx-late");
    await settle();

    expectAppearanceEnded(rule, "the keyDown while it runs alone", last("ctx-late", "keyDown"), false);

    emit("willAppear", "ctx-late", { settings: { marker: 2 } });
    await settle();

    expectAppearanceEnded(
      rule,
      "the keyDown after a late willAppear arrived for its live context",
      last("ctx-late", "keyDown"),
      false,
    );

    press.open();
    await settle();

    expectAppearanceEnded(
      rule,
      "the settings change a late willAppear was delivered as",
      last("ctx-late", "didReceiveSettings"),
      false,
    );
    expectAppearanceEnded(
      rule,
      "the willAppear after a late willAppear was delivered as a settings change",
      last("ctx-late", "willAppear"),
      false,
    );

    // Every input kind this host sends: false after a settings change, true once a disappear arrives.
    for (const kind of supportedInputs(harness)) {
      const context = `ctx-appearance-${kind}`;
      const input = gate();

      clearGates();
      emit("willAppear", context, { controller: controllerFor(kind) });
      await settle();

      gates[kind] = input;
      emitInput(harness, kind, context);
      await settle();

      expectAppearanceEnded(rule, `the ${kind} while it runs alone`, last(context, kind), false);

      emit("didReceiveSettings", context);
      await settle();

      expectAppearanceEnded(rule, `the ${kind} after a didReceiveSettings arrived`, last(context, kind), false);

      emit("willDisappear", context);
      await settle();

      expectAppearanceEnded(rule, `the ${kind} after a willDisappear arrived`, last(context, kind), true);

      input.open();
      await settle();
    }

    // A PI message (#1864), on a host that routes them, with the truth table of input.
    if (harness.piMessages === "routed") {
      const context = "ctx-appearance-sendToPlugin";
      const message = gate();

      clearGates();
      emit("willAppear", context);
      await settle();

      gates.sendToPlugin = message;
      emit("sendToPlugin", context, { message: { probe: "appearance-token" } });
      await settle();

      // Whether one arrives at all is the PI scenarios' check, whose delivery probe carries no `event`
      // either; this one checks the token of one that did.
      if (last(context, "sendToPlugin") !== undefined) {
        expectAppearanceEnded(rule, "the sendToPlugin while it runs alone", last(context, "sendToPlugin"), false);

        emit("didReceiveSettings", context);
        await settle();

        expectAppearanceEnded(
          rule,
          "the sendToPlugin after a didReceiveSettings arrived",
          last(context, "sendToPlugin"),
          false,
        );

        emit("willDisappear", context);
        await settle();

        expectAppearanceEnded(
          rule,
          "the sendToPlugin after a willDisappear arrived",
          last(context, "sendToPlugin"),
          true,
        );
      }

      message.open();
      await settle();
    }

    // And every other event the adapter built on the way: a release a host
    // event makes alongside its press (Mirabox's knob) included.
    for (const { kind, ev } of all) {
      if (typeof ev.hasAppearanceEnded !== "function") {
        throw new Error(`${rule}: a ${kind} for ${ev.action.id} carries no hasAppearanceEnded`);
      }
    }
  },
};

const broadcastsFireForLiveContextsOnly: ContextEventOrderScenario = {
  name: "broadcasts fire only for a live context",
  async run(harness) {
    const { handler } = record();
    const rule = "onKeyDown / onDialDown / onDialRotate fire for a live context only";
    const fired = subscribeBroadcasts(harness.adapter);
    const dials = harness.hostEvents.includes("dialDown") && harness.hostEvents.includes("dialRotate");

    harness.adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    const each = (): void => {
      harness.emit("keyDown", "ctx-1");

      if (dials) {
        harness.emit("dialDown", "ctx-1");
        harness.emit("dialRotate", "ctx-1", { ticks: 1, pressed: false });
      }
    };
    const counts = (n: number): Fired => ({ keyDown: n, dialDown: dials ? n : 0, dialRotate: dials ? n : 0 });

    // Never appeared: nothing fires.
    each();
    await settle();

    expectFired(rule, "for a context that never appeared", fired, counts(0));

    // Live: each fires once per event.
    harness.emit("willAppear", "ctx-1");
    await settle();
    each();
    await settle();

    expectFired(rule, "for a live context", fired, counts(1));

    // Disappeared: nothing more fires.
    harness.emit("willDisappear", "ctx-1");
    await settle();
    each();
    await settle();

    expectFired(rule, "for a context that disappeared", fired, counts(1));
  },
};

const broadcastFiresAtArrival: ContextEventOrderScenario = {
  name: "a broadcast fires at the input's arrival, while the appear the input waits for is still running",
  async run({ adapter, emit }) {
    const appear = gate();
    const { calls, handler } = record({ willAppear: appear });
    const rule = "a broadcast fires at arrival, not when the handler runs";
    const fired = subscribeBroadcasts(adapter);

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    emit("willAppear", "ctx-1");
    emit("keyDown", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear"]);
    expectCount(rule, "the key-down broadcast while its input waits for the appear", fired.keyDown, 1);

    appear.open();
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "keyDown", "keyDown:done"]);
    expectCount(rule, "the key-down broadcast after the input ran", fired.keyDown, 1);
  },
};

const disappearArrivalStopsBroadcasts: ContextEventOrderScenario = {
  name: "a disappear's arrival stops the broadcasts and the input, while its teardown is still waiting",
  async run({ adapter, emit }) {
    const press = gate();
    const { calls, handler } = record({ keyDown: press });
    const rule = "liveness ends at the willDisappear's arrival, not when its teardown runs";
    const fired = subscribeBroadcasts(adapter);

    adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, handler);

    emit("willAppear", "ctx-1");
    await settle();
    emit("keyDown", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "keyDown"]);
    expectCount(rule, "the key-down broadcast for the press in flight", fired.keyDown, 1);

    // The teardown now waits behind the press in flight; input arriving meanwhile is for a context that is gone.
    emit("willDisappear", "ctx-1");
    emit("keyDown", "ctx-1");
    emit("keyDown", "ctx-1");
    await settle();

    expectCalls(rule, calls, ["willAppear", "willAppear:done", "keyDown"]);
    expectCount(rule, "the key-down broadcast after the disappear arrived", fired.keyDown, 1);

    press.open();
    await settle();

    expectCalls(rule, calls, [
      "willAppear",
      "willAppear:done",
      "keyDown",
      "keyDown:done",
      "willDisappear",
      "willDisappear:done",
    ]);
    expectCount(rule, "the key-down broadcast after the teardown ran", fired.keyDown, 1);
  },
};

/** A PI message the suite sends, distinct per call so a delivery check can tell its own apart. */
function probe(label: string): Record<string, unknown> {
  return { event: "contextEventOrderProbe", label };
}

/**
 * `value` as JSON with every object's keys sorted and array order kept, so a
 * host that rebuilds a payload with its members in another order is still
 * delivering the same payload, while a changed value, a dropped or added
 * member, or a reordered array is not.
 */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, member: unknown) =>
    member !== null && typeof member === "object" && !Array.isArray(member)
      ? Object.fromEntries(Object.entries(member).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : member,
  );
}

/**
 * Deliver one PI message to `context` and check it reached the handler,
 * settled, carrying the payload given: the delivery check before a PI drop
 * check, and before an ordering check that would otherwise pass on a harness
 * whose `emit("sendToPlugin")` reaches nothing. Appears the context first when
 * `appear` is set.
 */
async function provePiDelivery(
  harness: ContextEventOrderHarness,
  recording: Recording,
  context: string,
  { appear }: { readonly appear: boolean },
): Promise<void> {
  if (appear) {
    harness.emit("willAppear", context);
    await settle();
  }

  // No `event` member: a routed host delivers any plain object, so one that
  // filters on the request event's shape fails here rather than skipping the
  // token checks, whose probes carry none either.
  const message = { probe: `delivery-${context}-${recording.messagesReceived.length}` };
  // Taken before the emit, so an adapter that changes the object in place and hands it on is caught.
  const sentJson = canonical(message);
  const from = recording.calls.length;

  harness.emit("sendToPlugin", context, { message });
  await settle();

  const rule = 'a PI message reaches onSendToPlugin on a "routed" harness (delivery check before a PI check)';

  expectCalls(rule, recording.calls.slice(from), ["sendToPlugin", "sendToPlugin:done"]);

  const received = recording.messagesReceived.at(-1);

  if (canonical(received) !== sentJson) {
    throw new Error(`${rule}: expected the message ${sentJson} but saw ${JSON.stringify(received)}`);
  }

  const receivedBy = recording.actions.findLast((entry) => entry.kind === "sendToPlugin")?.action.id;

  if (receivedBy !== context) {
    throw new Error(`${rule}: the message emitted for ${context} reached the handler as ${String(receivedBy)}'s`);
  }
}

const piMessagesOrdered: ContextEventOrderScenario = {
  name: "a PI message waits for an appear or a settings change in flight, never for input, and input never waits for it (routed hosts)",
  async run(harness) {
    if (harness.piMessages !== "routed") return;

    const { emit } = harness;
    const gates: Partial<Record<ContextHandlerEventKind, Gate>> = {};
    const recording = record(gates);
    const { calls } = recording;
    const rule =
      "a PI message (sendToPlugin) waits for every earlier appear, settings change and disappear of its context, never for input, and input never waits for it (#1864)";

    harness.adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, recording.handler);

    await provePiDelivery(harness, recording, "ctx-delivery", { appear: true });

    // A request arriving while the appear still runs is answered after it.
    const appear = gate();
    let from = calls.length;

    gates.willAppear = appear;
    emit("willAppear", "ctx-1");
    emit("sendToPlugin", "ctx-1", { message: probe("behind-appear") });
    await settle();

    expectCalls(rule, calls.slice(from), ["willAppear"]);

    appear.open();
    await settle();

    expectCalls(rule, calls.slice(from), ["willAppear", "willAppear:done", "sendToPlugin", "sendToPlugin:done"]);

    // A press in flight: the PI message runs at once.
    const press = gate();

    delete gates.willAppear;
    gates.keyDown = press;
    from = calls.length;
    emit("keyDown", "ctx-1");
    await settle();
    emit("sendToPlugin", "ctx-1", { message: probe("beside-press") });
    await settle();

    expectCalls(rule, calls.slice(from), ["keyDown", "sendToPlugin", "sendToPlugin:done"]);

    press.open();
    await settle();

    expectCalls(rule, calls.slice(from), ["keyDown", "sendToPlugin", "sendToPlugin:done", "keyDown:done"]);

    // A settings change in flight: a request arriving meanwhile is answered
    // after it, from the settings it applied, and a press arriving once the
    // message runs still does not wait for it.
    const settings = gate();
    const answering = gate();

    delete gates.keyDown;
    gates.didReceiveSettings = settings;
    gates.sendToPlugin = answering;
    from = calls.length;
    emit("didReceiveSettings", "ctx-1");
    emit("sendToPlugin", "ctx-1", { message: probe("behind-settings") });
    await settle();

    expectCalls(rule, calls.slice(from), ["didReceiveSettings"]);

    settings.open();
    await settle();

    expectCalls(rule, calls.slice(from), ["didReceiveSettings", "didReceiveSettings:done", "sendToPlugin"]);

    emit("keyDown", "ctx-1");
    await settle();

    expectCalls(rule, calls.slice(from), [
      "didReceiveSettings",
      "didReceiveSettings:done",
      "sendToPlugin",
      "keyDown",
      "keyDown:done",
    ]);

    answering.open();
    await settle();

    expectCalls(rule, calls.slice(from), [
      "didReceiveSettings",
      "didReceiveSettings:done",
      "sendToPlugin",
      "keyDown",
      "keyDown:done",
      "sendToPlugin:done",
    ]);

    // A PI message in flight: a press runs at once, and a disappear waits for the message.
    const message = gate();

    delete gates.didReceiveSettings;
    gates.sendToPlugin = message;
    from = calls.length;
    emit("sendToPlugin", "ctx-1", { message: probe("held") });
    await settle();
    emit("keyDown", "ctx-1");
    emit("willDisappear", "ctx-1");
    await settle();

    expectCalls(rule, calls.slice(from), ["sendToPlugin", "keyDown", "keyDown:done"]);

    message.open();
    await settle();

    expectCalls(rule, calls.slice(from), [
      "sendToPlugin",
      "keyDown",
      "keyDown:done",
      "sendToPlugin:done",
      "willDisappear",
      "willDisappear:done",
    ]);
  },
};

const piMessagesDroppedWhenNotLive: ContextEventOrderScenario = {
  name: "a PI message for a context that is not live, or whose payload is not a plain object, is dropped (routed hosts)",
  async run(harness) {
    if (harness.piMessages !== "routed") return;

    const gates: Partial<Record<ContextHandlerEventKind, Gate>> = {};
    const recording = record(gates);
    const { calls } = recording;
    const rule = "a PI message reaches onSendToPlugin only for a live context and a plain-object payload (#1864)";
    const expectDropped = async (what: string, context: string, message: unknown): Promise<void> => {
      const from = calls.length;

      harness.emit("sendToPlugin", context, { message });
      await settle();

      expectCalls(`${rule}: ${what}`, calls.slice(from), []);
    };

    harness.adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, recording.handler);

    // Never appeared.
    await provePiDelivery(harness, recording, "ctx-live", { appear: true });
    await expectDropped("for a context the host never appeared", "ctx-never", probe("never-appeared"));

    // Disappeared.
    await provePiDelivery(harness, recording, "ctx-gone", { appear: true });
    harness.emit("willDisappear", "ctx-gone");
    await settle();
    await expectDropped("for a context whose willDisappear has arrived", "ctx-gone", probe("disappeared"));

    // Disappearing: the willDisappear has arrived but its teardown has not run, held behind a
    // settings change still in flight. Liveness ends at the arrival, so the message is dropped then.
    await provePiDelivery(harness, recording, "ctx-closing", { appear: true });

    const settling = gate();

    gates.didReceiveSettings = settling;
    harness.emit("didReceiveSettings", "ctx-closing");
    await settle();
    harness.emit("willDisappear", "ctx-closing");
    await settle();

    const from = calls.length;

    harness.emit("sendToPlugin", "ctx-closing", { message: probe("disappearing") });
    await settle();
    settling.open();
    await settle();
    delete gates.didReceiveSettings;

    expectCalls(
      `${rule}: for a context whose willDisappear has arrived while its teardown waits behind a settings change`,
      calls.slice(from),
      ["didReceiveSettings:done", "willDisappear", "willDisappear:done"],
    );

    // A payload that is not a plain object, on a live context.
    for (const payload of [["openSettings"], "openSettings", 42, null]) {
      await provePiDelivery(harness, recording, "ctx-live", { appear: false });
      await expectDropped(`with the payload ${JSON.stringify(payload)}`, "ctx-live", payload);
    }
  },
};

/** Where a send stands after the suite's settle. */
type SendOutcome =
  | { readonly state: "pending" }
  | { readonly state: "resolved" }
  | { readonly state: "rejected"; readonly error: unknown };

/**
 * Throws unless `action.sendToPropertyInspector` resolves within the suite's
 * settle, without a synchronous throw or a rejection. `what` names the
 * context handle, for the message.
 */
async function expectSendResolves(rule: string, what: string, action: IDeckActionContext | undefined): Promise<void> {
  if (action === undefined) {
    throw new Error(`${rule}: ${what} never reached the handler (delivery check before a send check)`);
  }

  if (typeof action.sendToPropertyInspector !== "function") {
    throw new Error(`${rule}: ${what} has no sendToPropertyInspector; every context an adapter builds needs one`);
  }

  let outcome: SendOutcome = { state: "pending" };

  try {
    action.sendToPropertyInspector({ event: "contextEventOrderProbe", what }).then(
      () => {
        outcome = { state: "resolved" };
      },
      (error: unknown) => {
        outcome = { state: "rejected", error };
      },
    );
  } catch (error) {
    throw new Error(`${rule}: ${what}'s sendToPropertyInspector threw (${String(error)}); it must resolve`, {
      cause: error,
    });
  }

  await settle();

  // Set by the callbacks above, which the compiler's narrowing cannot see.
  const settled = outcome as SendOutcome;

  if (settled.state === "rejected") {
    throw new Error(`${rule}: ${what}'s sendToPropertyInspector rejected (${String(settled.error)}); it must resolve`);
  }

  if (settled.state === "pending") {
    throw new Error(
      `${rule}: ${what}'s sendToPropertyInspector did not resolve; with no PI open it must still resolve`,
    );
  }
}

const piSendResolves: ContextEventOrderScenario = {
  name: "a context's sendToPropertyInspector resolves with no PI open, and a host with no PI route delivers no PI message",
  async run(harness) {
    const recording = record();
    const { calls, actions } = recording;
    const rule = "sendToPropertyInspector resolves and never throws, whatever the host does with it (#1864)";
    const actionOf = (kind: ContextHandlerEventKind, context: string): IDeckActionContext | undefined =>
      actions.findLast((entry) => entry.kind === kind && entry.action.id === context)?.action;

    harness.adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, recording.handler);

    harness.emit("willAppear", "ctx-1");
    await settle();

    await expectSendResolves(rule, "the willAppear's context", actionOf("willAppear", "ctx-1"));

    if (harness.piMessages === "routed") {
      harness.emit("sendToPlugin", "ctx-1", { message: probe("send") });
      await settle();

      // Whether it arrives at all is the PI scenarios' check; the handle of one that did must send too.
      const fromMessage = actionOf("sendToPlugin", "ctx-1");

      if (fromMessage !== undefined) await expectSendResolves(rule, "the sendToPlugin's context", fromMessage);
    }

    harness.emit("willDisappear", "ctx-1");
    await settle();

    await expectSendResolves(rule, "the willDisappear's context", actionOf("willDisappear", "ctx-1"));

    if (harness.piMessages !== "none") return;

    // No PI route: every host event the harness lists reaches the handler, never as a PI message.
    const noRoute = 'a "none" harness delivers no PI message, whatever host event it emits (#1864)';

    for (const kind of supportedInputs(harness)) {
      const context = `ctx-none-${kind}`;

      harness.emit("willAppear", context, { controller: controllerFor(kind) });
      await settle();
      emitInput(harness, kind, context);
      harness.emit("didReceiveSettings", context);
      harness.emit("willDisappear", context);
      await settle();
    }

    if (harness.hostEvents.includes("sendToPlugin")) {
      harness.emit("willAppear", "ctx-none-pi");
      await settle();

      for (const message of [probe("no-route"), {}, ["openSettings"], "openSettings", null]) {
        harness.emit("sendToPlugin", "ctx-none-pi", { message });
      }

      await settle();
      harness.emit("willDisappear", "ctx-none-pi");
      await settle();
    }

    if (calls.includes("sendToPlugin")) {
      throw new Error(`${noRoute}: onSendToPlugin was called with ${JSON.stringify(recording.messagesReceived)}`);
    }
  },
};

/** How a delivery check orders the send and the PI's appearance. */
type ShowOrder = "send, then show" | "show, then send";

/**
 * Send `payload` through `action` (the handle `context`'s handler was given),
 * in `order` with `harness.showPropertyInspector(context)`, settled, and throw
 * unless `harness.piSent(context)` then holds it exactly once, unchanged, and
 * the caller's object is unchanged too. Never awaits the send itself, so a send
 * that never settles fails here rather than hanging the suite; whether the send
 * resolves is `piSendResolves`' check.
 */
async function expectDeliveredOnce(
  harness: ContextEventOrderHarness,
  rule: string,
  context: string,
  what: string,
  action: IDeckActionContext | undefined,
  payload: Record<string, unknown>,
  order: ShowOrder,
): Promise<void> {
  if (action === undefined) {
    throw new Error(`${rule}: ${what} never reached the handler (delivery check before a PI send check)`);
  }

  const json = canonical(payload);
  let outcome: SendOutcome = { state: "pending" };
  const send = (): void => {
    try {
      action.sendToPropertyInspector(payload).then(
        () => {
          outcome = { state: "resolved" };
        },
        (error: unknown) => {
          outcome = { state: "rejected", error };
        },
      );
    } catch (error) {
      throw new Error(`${rule}: ${what}'s sendToPropertyInspector threw (${String(error)})`, { cause: error });
    }
  };

  if (order === "show, then send") {
    await harness.showPropertyInspector(context);
    await settle();
    send();
    await settle();
  } else {
    send();
    await settle();
    await harness.showPropertyInspector(context);
    await settle();
  }

  const sent = harness.piSent(context);
  const copies = sent.filter((entry) => canonical(entry) === json).length;

  if (copies !== 1) {
    throw new Error(
      `${rule}: ${json}, sent through ${what} (${order}), reached ${context}'s PI ${copies} time(s), expected once; piSent("${context}") is ${JSON.stringify(sent)}`,
    );
  }

  if (canonical(payload) !== json) {
    throw new Error(
      `${rule}: the adapter changed the payload it was handed, from ${json} to ${JSON.stringify(payload)}`,
    );
  }

  // Set by the callbacks above, which the compiler's narrowing cannot see. Read once the PI has been shown, so
  // a send a host settles only then is not taken for a hung one.
  const settled = outcome as SendOutcome;

  if (settled.state !== "resolved") {
    throw new Error(
      `${rule}: ${json}, sent through ${what} (${order}), was delivered but its sendToPropertyInspector ${settled.state === "rejected" ? `rejected (${String(settled.error)})` : "did not resolve"}; it must resolve`,
    );
  }
}

const piSendDelivers: ContextEventOrderScenario = {
  name: "a payload a live context sends to its Property Inspector reaches that PI once, unchanged, and no other context's (routed hosts)",
  async run(harness) {
    if (harness.piMessages !== "routed") return;

    const recording = record();
    const { actions } = recording;
    const rule =
      "a live context's sendToPropertyInspector delivers to that context's PI, once and unchanged, whether the PI is shown before or after the send, and never to another context's PI (#1864)";
    const actionOf = (kind: ContextHandlerEventKind, context: string): IDeckActionContext | undefined =>
      actions.findLast((entry) => entry.kind === kind && entry.action.id === context)?.action;
    const sentBy = new Map<string, string[]>([
      ["ctx-1", []],
      ["ctx-2", []],
    ]);
    const deliver = async (
      context: "ctx-1" | "ctx-2",
      what: string,
      action: IDeckActionContext | undefined,
      label: string,
      order: ShowOrder,
    ): Promise<void> => {
      const payload = probe(label);

      await expectDeliveredOnce(harness, rule, context, what, action, payload, order);
      sentBy.get(context)?.push(canonical(payload));
    };

    harness.adapter.registerAction(CONTEXT_EVENT_ORDER_ACTION_UUID, recording.handler);
    harness.emit("willAppear", "ctx-1");
    harness.emit("willAppear", "ctx-2");
    await settle();

    // Sent while no PI is shown: a host that holds a payload until its PI appears (Elgato) delivers it then.
    await deliver("ctx-1", "ctx-1's willAppear handle", actionOf("willAppear", "ctx-1"), "held", "send, then show");
    // Sent while that PI is shown.
    await deliver("ctx-1", "ctx-1's willAppear handle", actionOf("willAppear", "ctx-1"), "shown", "show, then send");
    // Sent for another context while ctx-1's PI is the one shown: it must not land there.
    await deliver("ctx-2", "ctx-2's willAppear handle", actionOf("willAppear", "ctx-2"), "other", "send, then show");

    // The handle an action answers a PI's request through: a "routed" harness must route the
    // message to its own context's handler, and that handle must deliver too.
    harness.emit("sendToPlugin", "ctx-1", { message: probe("request") });
    await settle();

    await deliver(
      "ctx-1",
      "ctx-1's sendToPlugin handle",
      actionOf("sendToPlugin", "ctx-1"),
      "answer",
      "send, then show",
    );

    // After the last send and show, each PI holds exactly its own payloads, each once: no extra or
    // altered copy, no late duplicate, and none of the other context's.
    for (const [context, other] of [
      ["ctx-1", "ctx-2"],
      ["ctx-2", "ctx-1"],
    ] as const) {
      const own = sentBy.get(context) ?? [];
      const theirs = sentBy.get(other) ?? [];
      const received = harness.piSent(context).map((entry) => canonical(entry));
      const strays = received.filter((entry) => theirs.includes(entry));

      if (strays.length > 0) {
        throw new Error(`${rule}: ${other}'s payloads [${strays.join(",")}] reached ${context}'s PI too`);
      }

      if (JSON.stringify([...received].sort()) !== JSON.stringify([...own].sort())) {
        throw new Error(
          `${rule}: ${context}'s PI received [${received.join(", ")}], expected exactly its own payloads [${own.join(", ")}], each once`,
        );
      }
    }
  },
};

/**
 * The contract suite, in the order the spec lists its rules, then the checks
 * the review added. Run each against a fresh harness; every scenario throws on
 * the rule it checks and resolves otherwise.
 */
export const CONTEXT_EVENT_ORDER_SCENARIOS: readonly ContextEventOrderScenario[] = [
  slowAppearThenEarlyDisappear,
  noOvertaking,
  inputAfterDisappearIsDropped,
  inputBeforeAppearIsDropped,
  twoInputsRunConcurrently,
  broadcastsFireForLiveContextsOnly,
  broadcastFiresAtArrival,
  disappearArrivalStopsBroadcasts,
  everyInputKindWaitsForLifecycle,
  settingsChangeIsExclusive,
  reappearWaitsForTeardown,
  lateAppearForLiveContext,
  arrivalTokenOnEveryEvent,
  appearanceTokenOnEveryEvent,
  piMessagesOrdered,
  piMessagesDroppedWhenNotLive,
  piSendResolves,
  piSendDelivers,
];
