/**
 * Reference adapters for the ordering contract suite's own test (#1597,
 * decision 6): the lasting positive controls. Each dispatches host events to
 * the registered handler the way a real adapter does, over a fake action
 * context, and differs only in what it orders and when it decides:
 *
 * - {@link UnorderedReferenceAdapter} calls the handler at arrival and fires
 *   every broadcast, as every adapter did before #1597. Each ordering and
 *   liveness scenario must fail on it.
 * - {@link SerialReferenceAdapter} runs every event of a context one after
 *   another, with liveness and broadcasts decided at arrival. The concurrency
 *   scenario must fail on it.
 * - {@link InTaskBroadcastReferenceAdapter} is the serial one with its
 *   broadcasts fired when the task runs instead of at arrival. The
 *   broadcast-at-arrival scenario must fail on it.
 * - {@link InTaskLivenessReferenceAdapter} is the serial one with liveness
 *   ended by the disappear task — set at the appear's arrival but cleared
 *   only after the disappear handler has run, the shape the adapters had —
 *   and read at arrival. The disappear-arrival scenario must fail on it.
 * - {@link OrderedReferenceAdapter} routes every event through
 *   `ContextEventOrder`, as the real adapters do, and delivers a host appear
 *   for a live context as a settings change: the pattern an adapter's
 *   `registerAction` follows, and the proof that every scenario is passable.
 * - {@link LateAppearDropReferenceAdapter} is the ordered one without that
 *   rule, letting the order drop the host's late appear. The late-appear
 *   scenario must fail on it.
 * - {@link NoArrivalTokenReferenceAdapter} is the ordered one that leaves the
 *   arrival's `isSuperseded` off the events it builds (#1761), while still
 *   carrying `hasAppearanceEnded`. The arrival-token scenario must fail on it,
 *   and the appearance-token scenario pass.
 * - {@link NoAppearanceTokenReferenceAdapter} is the ordered one that leaves
 *   the arrival's `hasAppearanceEnded` off the events it builds (#1824). The
 *   appearance-token scenario must fail on it, and only that one.
 * - {@link SettingsEndsAppearanceReferenceAdapter} is the ordered one that
 *   passes the arrival's `isSuperseded` as `hasAppearanceEnded`, standing for
 *   the rule that a settings change ends no appearance (#1824). The
 *   appearance-token scenario must fail on it, and only that one.
 * - {@link NoPiMessageReferenceAdapter} is the ordered one that declares
 *   `piMessages: "routed"` and never calls `onSendToPlugin` (#1864). The two
 *   routed PI scenarios must fail on it, on their delivery checks, and nothing
 *   else.
 * - {@link PiBehindAppearOnlyReferenceAdapter} is the ordered one that holds a
 *   PI message behind its context's appear only, so it overtakes a settings
 *   change in flight (#1864). The PI ordering scenario must fail on it, and
 *   nothing else.
 * - {@link NoPiSendReferenceAdapter} is the ordered one that routes PI messages
 *   in but whose contexts' `sendToPropertyInspector` resolves without
 *   delivering anything (#1864): routed inbound only. The PI delivery scenario
 *   must fail on it, and nothing else.
 *
 * Each dispatches a PI message (`sendToPlugin`, #1864) by its own discipline:
 * at arrival (unordered), on the context's chain (the serial ones) or through
 * `ContextEventOrder` (the ordered ones), dropping a payload that is not a
 * plain object as every adapter must. Their harnesses declare
 * `piMessages: "routed"`. A context's `sendToPropertyInspector` delivers its
 * payload to that context's PI at once, as a WebSocket host's frame goes out
 * at the send, and the harness's `piSent` reads what each context's PI got;
 * `showPropertyInspector` is a no-op. A subclass varies both through
 * `deliverToPi` and `showPi`. {@link ReferenceOptions} lets the suite's own
 * test build an ordered reference whose sends reject or never settle, or which
 * delivers any payload, to prove the send and payload checks bite.
 *
 * They implement {@link ContextEventOrderAdapter}, the slice of the platform
 * adapter the suite drives, not `IDeckPlatformAdapter` itself: declaring that
 * interface here would make deck-core an adapter package to
 * `scripts/deck-adapter-order-contract.test.mjs`. Test support only: not
 * exported from the barrel or the testing entry.
 */
import type { ILogger } from "@iracedeck/logger";

import {
  CONTEXT_EVENT_ORDER_HOST_EVENTS,
  type ContextEventOrderAdapter,
  type ContextEventOrderHarness,
  type ContextEventOrderHostEvent,
  type ContextEventOrderPayload,
} from "./context-event-order-scenarios.js";
import { arrivalEventFields, type ContextEventArrival, ContextEventOrder } from "./context-event-order.js";
import { isPropertyInspectorMessage } from "./property-inspector-message.js";
import type {
  IDeckActionContext,
  IDeckActionHandler,
  IDeckArrivalFields,
  IDeckDialRotateEvent,
  IDeckEvent,
} from "./types.js";

const silentLogger: ILogger = {
  trace: () => undefined,
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  withLevel: () => silentLogger,
  createScope: () => silentLogger,
};

type Controller = "Keypad" | "Encoder";

/** How the suite's own test varies a reference beyond the rule its class breaks. */
export interface ReferenceOptions {
  /**
   * Every context's `sendToPropertyInspector`, in place of the default, which
   * hands the payload to the reference's `deliverToPi` and resolves. A send
   * given here delivers nothing.
   */
  readonly send?: (payload: Readonly<Record<string, unknown>>) => Promise<void>;
  /** Deliver a PI message whatever its payload, instead of dropping one that is not a plain object. */
  readonly unfilteredPiMessages?: boolean;
}

type Send = (payload: Readonly<Record<string, unknown>>) => Promise<void>;

/** A fake action context: an id, the controller it appeared as, its PI send, and every other method a no-op. */
function fakeContext(id: string, controller: Controller, send: Send): IDeckActionContext {
  return {
    id,
    setImage: async () => undefined,
    setTitle: async () => undefined,
    setSettings: async () => undefined,
    isKey: () => controller === "Keypad",
    isDial: () => controller === "Encoder",
    setFeedback: async () => undefined,
    setFeedbackLayout: async () => undefined,
    setTriggerDescription: async () => undefined,
    dialCanvas: () => null,
    setDialCanvas: async () => undefined,
    sendToPropertyInspector: send,
  };
}

/**
 * Call the handler method `event` names with a deck-core event built now, as an
 * adapter's task does, carrying the arrival fields given.
 */
function dispatch(
  handler: IDeckActionHandler,
  event: ContextEventOrderHostEvent,
  context: string,
  controller: Controller,
  payload: ContextEventOrderPayload,
  fields: IDeckArrivalFields,
  options: ReferenceOptions,
  send: Send,
): Promise<void> | void {
  const action = fakeContext(context, controller, send);
  const base: IDeckEvent<unknown> = {
    action,
    payload: { settings: payload.settings ?? {} },
    ...fields,
  };

  switch (event) {
    case "willAppear":
      return handler.onWillAppear?.(base);
    case "willDisappear":
      return handler.onWillDisappear?.(base);
    case "didReceiveSettings":
      return handler.onDidReceiveSettings?.(base);
    case "keyDown":
      return handler.onKeyDown?.(base);
    case "keyUp":
      return handler.onKeyUp?.(base);
    case "dialDown":
      return handler.onDialDown?.(base);
    case "dialUp":
      return handler.onDialUp?.(base);
    case "dialRotate": {
      const rotate: IDeckDialRotateEvent<unknown> = {
        ...base,
        payload: { settings: base.payload.settings, ticks: payload.ticks ?? 1, pressed: payload.pressed ?? false },
      };

      return handler.onDialRotate?.(rotate);
    }
    case "touchTap":
      return handler.onTouchTap?.({ ...base, payload: { ...base.payload, tapPos: [0, 0], hold: false } });
    case "sendToPlugin": {
      const message = payload.message === undefined ? {} : payload.message;

      // Every adapter drops a payload that is not a plain object (#1864).
      if (!options.unfilteredPiMessages && !isPropertyInspectorMessage(message)) return;

      return handler.onSendToPlugin?.({ action, message: message as Record<string, unknown>, ...fields });
    }
  }
}

/** The registration, controller and broadcast bookkeeping the references share. */
abstract class ReferenceAdapter implements ContextEventOrderAdapter {
  constructor(protected readonly options: ReferenceOptions = {}) {}

  protected readonly handlers = new Map<string, IDeckActionHandler>();
  protected readonly controllers = new Map<string, Controller>();
  protected readonly keyDownCallbacks: Array<() => void> = [];
  protected readonly dialDownCallbacks: Array<() => void> = [];
  protected readonly dialRotateCallbacks: Array<() => void> = [];
  /** What each context's PI has been handed, in order: the harness's `piSent`. */
  protected readonly piDelivered = new Map<string, unknown[]>();

  registerAction(uuid: string, handler: IDeckActionHandler): void {
    this.handlers.set(uuid, handler);
  }

  onKeyDown(callback: () => void): void {
    this.keyDownCallbacks.push(callback);
  }

  onDialDown(callback: () => void): void {
    this.dialDownCallbacks.push(callback);
  }

  onDialRotate(callback: () => void): void {
    this.dialRotateCallbacks.push(callback);
  }

  /**
   * The harness the suite runs over this adapter: every lifecycle and input
   * host event, PI messages routed both ways, events to every registered
   * handler.
   */
  harness(): ContextEventOrderHarness {
    return {
      adapter: this,
      hostEvents: CONTEXT_EVENT_ORDER_HOST_EVENTS,
      piMessages: "routed",
      emit: (event, context, payload = {}) => {
        if (event === "willAppear" && payload.controller !== undefined) {
          this.controllers.set(context, payload.controller);
        }

        for (const handler of this.handlers.values()) this.emit(handler, event, context, payload);
      },
      piSent: (context) => [...(this.piDelivered.get(context) ?? [])],
      showPropertyInspector: (context) => this.showPi(context),
    };
  }

  /** Hand `payload` to `context`'s PI: recorded at once, as a WebSocket host's frame goes out at the send. */
  protected deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
    const delivered = this.piDelivered.get(context) ?? [];

    delivered.push(payload);
    this.piDelivered.set(context, delivered);
  }

  /** The host shows `context`'s PI; nothing to do for a reference that delivers at the send. */
  protected showPi(_context: string): void {
    // Delivered at the send already.
  }

  /** A context's `sendToPropertyInspector`: the option's, or one that delivers through `deliverToPi`. */
  private sendFor(context: string): Send {
    return (
      this.options.send ??
      (async (payload) => {
        this.deliverToPi(context, payload);
      })
    );
  }

  protected broadcast(event: ContextEventOrderHostEvent): void {
    const callbacks =
      event === "keyDown"
        ? this.keyDownCallbacks
        : event === "dialDown"
          ? this.dialDownCallbacks
          : event === "dialRotate"
            ? this.dialRotateCallbacks
            : [];

    for (const callback of callbacks) callback();
  }

  /**
   * The handler call for one host event, built when called, as a task does;
   * the event carries the arrival fields given (#1761, #1824), none by default.
   */
  protected call(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
    fields: IDeckArrivalFields = {},
  ): Promise<void> | void {
    return dispatch(
      handler,
      event,
      context,
      this.controllers.get(context) ?? "Keypad",
      payload,
      fields,
      this.options,
      this.sendFor(context),
    );
  }

  /** One host event at arrival, synchronous: what each reference does with it is the difference between them. */
  protected abstract emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void;
}

/** Every adapter before #1597: the handler is called at arrival, and every broadcast fires. */
export class UnorderedReferenceAdapter extends ReferenceAdapter {
  protected emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void {
    this.broadcast(event);
    void this.call(handler, event, context, payload);
  }
}

/** Strict FIFO per context; liveness, drops and broadcasts at arrival. */
export class SerialReferenceAdapter extends ReferenceAdapter {
  private readonly live = new Set<string>();
  private readonly tails = new Map<string, Promise<void>>();

  protected emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void {
    if (event === "willAppear") {
      this.live.add(context);
    } else if (!this.live.has(context)) {
      return;
    } else if (event === "willDisappear") {
      this.live.delete(context);
    }

    this.broadcast(event);
    this.chain(context, () => this.call(handler, event, context, payload));
  }

  protected chain(context: string, task: () => Promise<void> | void): void {
    const tail = this.tails.get(context) ?? Promise.resolve();

    this.tails.set(
      context,
      tail.then(task).catch(() => undefined),
    );
  }
}

/** The serial reference, with its broadcasts fired when the task runs rather than at arrival. */
export class InTaskBroadcastReferenceAdapter extends SerialReferenceAdapter {
  private readonly liveAtArrival = new Set<string>();

  protected override emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void {
    if (event === "willAppear") {
      this.liveAtArrival.add(context);
    } else if (!this.liveAtArrival.has(context)) {
      return;
    } else if (event === "willDisappear") {
      this.liveAtArrival.delete(context);
    }

    this.chain(context, () => {
      this.broadcast(event);

      return this.call(handler, event, context, payload);
    });
  }
}

/**
 * The serial reference, with liveness ended by the disappear task — set at the
 * appear's arrival, as the adapters set their controller entry, but cleared
 * only once the disappear handler has run, as they deleted it — and read at
 * arrival for the drop decision and the broadcast.
 */
export class InTaskLivenessReferenceAdapter extends SerialReferenceAdapter {
  private readonly liveUntilTeardown = new Set<string>();

  protected override emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void {
    if (event === "willAppear") {
      this.liveUntilTeardown.add(context);
    } else if (!this.liveUntilTeardown.has(context)) {
      return;
    }

    this.broadcast(event);
    this.chain(context, async () => {
      await this.call(handler, event, context, payload);

      if (event === "willDisappear") this.liveUntilTeardown.delete(context);
    });
  }
}

/**
 * The pattern a real adapter follows: broadcasts behind `isLive`, every handler
 * call through `enqueue` with the arrival's fields on its event through
 * `arrivalEventFields`, and a host `willAppear` for a live context delivered as
 * a settings change.
 */
export class OrderedReferenceAdapter extends ReferenceAdapter {
  protected readonly order = new ContextEventOrder(silentLogger);

  protected emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void {
    if (this.order.isLive(context)) this.broadcast(event);

    // A host appear for a context that is already live is a settings change,
    // not a second appear: converted at arrival, so the order's own drop of a
    // live willAppear (frame settings included) is a safety net never reached.
    if (event === "willAppear" && this.order.isLive(context)) {
      void this.order.enqueue(context, "didReceiveSettings", (arrival) =>
        this.call(handler, "didReceiveSettings", context, payload, this.fields(arrival)),
      );

      return;
    }

    // Discarded on purpose: the harness's `emit` returns nothing, and a
    // discarded result is safe (never an unhandled rejection) but silent.
    void this.order.enqueue(context, event, (arrival) =>
      this.call(handler, event, context, payload, this.fields(arrival)),
    );
  }

  /** The arrival fields the events carry: the arrival's own, picked by `arrivalEventFields`, here. */
  protected fields(arrival: ContextEventArrival): IDeckArrivalFields {
    return arrivalEventFields(arrival);
  }
}

/**
 * The ordered reference without the live-appear rule: a host `willAppear` for
 * a context that is already live reaches the order unconverted and is dropped
 * there, frame settings included. The late-appear scenario must fail on it.
 */
export class LateAppearDropReferenceAdapter extends OrderedReferenceAdapter {
  protected override emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void {
    if (this.order.isLive(context)) this.broadcast(event);

    void this.order.enqueue(context, event, (arrival) =>
      this.call(handler, event, context, payload, this.fields(arrival)),
    );
  }
}

/**
 * The ordered reference that leaves the arrival's `isSuperseded` off every
 * event it builds, as an adapter did before #1761. It still carries
 * `hasAppearanceEnded`, so it breaks one rule: the arrival-token scenario must
 * fail on it, and only that one.
 */
export class NoArrivalTokenReferenceAdapter extends OrderedReferenceAdapter {
  protected override fields(arrival: ContextEventArrival): IDeckArrivalFields {
    return { hasAppearanceEnded: arrival.hasAppearanceEnded };
  }
}

/**
 * The ordered reference that leaves the arrival's `hasAppearanceEnded` off
 * every event it builds, as an adapter did before #1824. The appearance-token
 * scenario must fail on it, and only that one.
 */
export class NoAppearanceTokenReferenceAdapter extends OrderedReferenceAdapter {
  protected override fields(arrival: ContextEventArrival): IDeckArrivalFields {
    return { isSuperseded: arrival.isSuperseded };
  }
}

/**
 * The ordered reference that passes the arrival's `isSuperseded` as its
 * `hasAppearanceEnded`: an appearance it reports as ended on every settings
 * change, a live context's late appear included. It stands for the rule that
 * only a disappear or an appear ends an appearance (#1824); the
 * appearance-token scenario must fail on it, and only that one.
 */
export class SettingsEndsAppearanceReferenceAdapter extends OrderedReferenceAdapter {
  protected override fields(arrival: ContextEventArrival): IDeckArrivalFields {
    return { isSuperseded: arrival.isSuperseded, hasAppearanceEnded: arrival.isSuperseded };
  }
}

/**
 * The ordered reference that declares `piMessages: "routed"` (its harness is
 * the shared one) but never calls `onSendToPlugin`: a PI message reaches the
 * order as nothing at all (#1864). Every context it builds still has a
 * `sendToPropertyInspector` that resolves. The two routed PI scenarios must
 * fail on it, on their delivery checks, and nothing else.
 */
export class NoPiMessageReferenceAdapter extends OrderedReferenceAdapter {
  protected override emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void {
    if (event === "sendToPlugin") return;

    super.emit(handler, event, context, payload);
  }
}

/**
 * The ordered reference that holds a PI message behind its context's appear
 * and nothing else (#1864). The order still takes the message at arrival — its
 * liveness drop, its arrival token, and every later exclusive event waiting
 * for it until the handler has finished — but the handler is called as soon as
 * the context's latest appear has settled, ahead of a settings change still in
 * flight. The PI ordering scenario must fail on it, on that settings change,
 * and nothing else.
 */
export class PiBehindAppearOnlyReferenceAdapter extends OrderedReferenceAdapter {
  /** Each context's latest appear task, settled either way: all a PI message here waits for. */
  private readonly appears = new Map<string, Promise<void>>();

  protected override emit(
    handler: IDeckActionHandler,
    event: ContextEventOrderHostEvent,
    context: string,
    payload: ContextEventOrderPayload,
  ): void {
    if (event === "willAppear" && !this.order.isLive(context)) {
      const appear = this.order.enqueue(context, event, (arrival) =>
        this.call(handler, event, context, payload, this.fields(arrival)),
      );

      this.appears.set(
        context,
        (appear ?? Promise.resolve()).catch(() => undefined),
      );

      return;
    }

    if (event !== "sendToPlugin") {
      super.emit(handler, event, context, payload);

      return;
    }

    let arrival: ContextEventArrival | undefined;
    let finished: () => void = () => undefined;
    const handled = new Promise<void>((resolve) => {
      finished = resolve;
    });

    // The order's own task only takes the arrival when the order releases it,
    // and holds the context's later exclusive events until the handler below
    // has finished.
    const accepted = this.order.enqueue(context, event, (given) => {
      arrival = given;

      return handled;
    });

    if (accepted === undefined) return;

    // Read through to that arrival. The handler can run before the release
    // (behind a settings change in flight, which is the rule this breaks),
    // where no scenario reads a token, so a read before it throws rather than
    // answering for an arrival it has not seen.
    const released = (): ContextEventArrival => {
      if (arrival === undefined) throw new Error("a PI message's token was read before the order released it");

      return arrival;
    };
    const fields: IDeckArrivalFields = {
      isSuperseded: () => released().isSuperseded(),
      hasAppearanceEnded: () => released().hasAppearanceEnded(),
    };

    void (this.appears.get(context) ?? Promise.resolve())
      .then(() => this.call(handler, event, context, payload, fields))
      .catch(() => undefined)
      .finally(finished);
  }
}

/**
 * The ordered reference that routes PI messages in, but whose contexts'
 * `sendToPropertyInspector` resolves without reaching any PI (#1864): a host
 * routed inbound only, the gap `piSendResolves` alone cannot see. The PI
 * delivery scenario must fail on it, and nothing else.
 */
export class NoPiSendReferenceAdapter extends OrderedReferenceAdapter {
  protected override deliverToPi(): void {
    // Nothing reaches a PI.
  }
}
