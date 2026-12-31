/**
 * A deck host for an action test of the settings writes (#1794): one context
 * of one action, its lifecycle events run through the REAL `ContextEventOrder`
 * as an adapter runs them, each event built when its task runs with the
 * settings the host delivered at arrival and the arrival's `isSuperseded` and
 * `hasAppearanceEnded` (`arrivalEventFields`, #1761, #1824).
 *
 * Pair it with the fake base in `context-settings-action.test-support.ts`, so
 * the action's writes go through the real `ContextSettings`.
 *
 * The host stores the context's settings as one whole object, replaced by each
 * plugin write the moment it is sent and by each Property Inspector change
 * ({@link OrderedActionHost.piWrite}). It never echoes a plugin write back.
 * With `holdSends`, a send's promise settles only when the test releases it
 * ({@link OrderedActionHost.releaseSends}, {@link OrderedActionHost.drain}): a
 * synthetic delayed settlement, not a model of any adapter (none holds the
 * promise; the Mirabox and Ulanzi `setSettings` return without awaiting an
 * acknowledgement). It keeps the handler parked in its awaited write while
 * newer events queue behind it, which is where a PI change can arrive before
 * the plugin's write is reflected. Without it every send settles at once. A
 * test runs its cases over both:
 *
 * ```ts
 * describe.each([
 *   ["settle at once", false],
 *   ["settle only when released", true],
 * ] as const)("over a host whose sends %s", (_case, holdSends) => {
 *   it("…", async () => {
 *     const host = new OrderedActionHost(new MyAction(), { holdSends });
 *
 *     host.appear({});
 *     host.piWrite({ mode: "b" }); // arrives while the appear runs
 *     await host.drain();
 *
 *     expect(host.stored).toEqual({ mode: "b", keyStyle: "split" });
 *     host.expectNoHandlerErrors();
 *   });
 * });
 * ```
 */
import { arrivalEventFields, ContextEventOrder } from "@iracedeck/deck-core/testing";
import { silentLogger } from "@iracedeck/logger";

/** A context's stored settings, as the host keeps them. */
export type HostSettings = Record<string, unknown>;

/** The lifecycle handlers the host delivers to; every action has them. */
export interface LifecycleAction {
  onWillAppear(ev: never): Promise<void>;
  onDidReceiveSettings(ev: never): Promise<void>;
  onWillDisappear(ev: never): Promise<void>;
}

export interface OrderedActionHostOptions {
  /** The context id; `ctx-1` by default. */
  readonly contextId?: string;
  /** A key (the default) or a dial context: what `isKey` / `isDial` answer. */
  readonly surface?: "key" | "dial";
  /**
   * Whether each send settles only when the test releases it: a synthetic
   * delayed settlement that keeps the handler parked in its awaited write
   * while newer events queue behind it.
   */
  readonly holdSends?: boolean;
}

type LifecycleKind = "willAppear" | "didReceiveSettings" | "willDisappear";

/** The most rounds of release-and-settle {@link OrderedActionHost.drain} runs before it gives up. */
const DRAIN_ROUND_LIMIT = 100;

/** Lets every pending promise chain and immediate callback run. */
function settle(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export class OrderedActionHost {
  /** The settings the host stores for the context; `undefined` before it first appears. */
  stored: HostSettings | undefined;
  /** Every plugin write, in the order it was sent. */
  readonly sent: HostSettings[] = [];
  /** Errors the action's handlers rejected with. */
  readonly handlerErrors: unknown[] = [];
  /** The context the host hands the action on every event. */
  readonly context: {
    readonly id: string;
    readonly deviceId: string;
    readonly deviceType: number;
    isKey(): boolean;
    isDial(): boolean;
    /** No screen of its own: the host is about settings, and a dial draws nothing here. */
    dialCanvas(): null;
    setSettings(settings: HostSettings): Promise<void>;
    setTitle(title: string): Promise<void>;
    setImage(image: string): Promise<void>;
    setTriggerDescription(): Promise<void>;
  };

  private readonly order = new ContextEventOrder(silentLogger);
  private readonly held: (() => void)[] = [];
  /** The handlers delivered and not yet settled. */
  private readonly running = new Set<Promise<unknown>>();
  private readonly holdSends: boolean;

  constructor(
    private readonly action: LifecycleAction,
    options: OrderedActionHostOptions = {},
  ) {
    const surface = options.surface ?? "key";

    this.holdSends = options.holdSends ?? false;
    this.context = {
      id: options.contextId ?? "ctx-1",
      deviceId: "dev-1",
      deviceType: 0,
      isKey: () => surface === "key",
      isDial: () => surface === "dial",
      dialCanvas: () => null,
      setSettings: async (settings) => {
        this.stored = structuredClone(settings);
        this.sent.push(structuredClone(settings));

        if (this.holdSends) await new Promise<void>((resolve) => this.held.push(resolve));
      },
      setTitle: async () => {},
      setImage: async () => {},
      setTriggerDescription: async () => {},
    };
  }

  /** The context appears with `settings` stored on it. */
  appear(settings: HostSettings): void {
    this.stored = structuredClone(settings);
    this.deliver("willAppear");
  }

  /** The Property Inspector writes its whole form: the host stores it and tells the plugin. */
  piWrite(settings: HostSettings): void {
    this.stored = structuredClone(settings);
    this.deliver("didReceiveSettings");
  }

  /** The context disappears; the host keeps its settings for the next appearance. */
  disappear(): void {
    this.deliver("willDisappear");
  }

  /** Settle every send held so far. */
  releaseSends(): void {
    for (const release of this.held.splice(0)) release();
  }

  /**
   * Lets everything run, releasing each held send in turn, until every
   * delivered handler has settled and no send is held. Throws when they have
   * not after {@link DRAIN_ROUND_LIMIT} rounds, so a handler left blocked never
   * reads as one that finished.
   */
  async drain(): Promise<void> {
    for (let round = 0; round < DRAIN_ROUND_LIMIT; round += 1) {
      this.releaseSends();
      await settle();

      if (this.running.size === 0 && this.held.length === 0) return;
    }

    throw new Error(
      `drain: ${this.running.size} handler(s) still running and ${this.held.length} send(s) held after ${DRAIN_ROUND_LIMIT} rounds`,
    );
  }

  /** Throws when a handler rejected, naming the errors. */
  expectNoHandlerErrors(): void {
    if (this.handlerErrors.length > 0) {
      throw new Error(`Handlers rejected: ${this.handlerErrors.map(String).join("; ")}`);
    }
  }

  private deliver(kind: LifecycleKind): void {
    // The frame's settings, as the host sends them at arrival.
    const settings = structuredClone(this.stored ?? {});
    const result = this.order.enqueue(this.context.id, kind, (arrival) => {
      const ev = { action: this.context, payload: { settings }, ...arrivalEventFields(arrival) } as never;

      if (kind === "willAppear") return this.action.onWillAppear(ev);

      if (kind === "didReceiveSettings") return this.action.onDidReceiveSettings(ev);

      return this.action.onWillDisappear(ev);
    });

    if (!result) return;

    this.running.add(result);
    void result
      .catch((error: unknown) => {
        this.handlerErrors.push(error);
      })
      .finally(() => this.running.delete(result));
  }
}
