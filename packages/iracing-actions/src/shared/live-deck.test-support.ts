/**
 * A deck of keys and dials over a recorded race, with everything between the
 * telemetry and the image real: the SDK controller and its poll, the
 * translator, the neutral state, the settings, the bindings and the actions. Only the SDK's
 * shared memory, the settings file and the device are stand-ins, and the
 * clock is the test's fake one.
 *
 * It answers two questions about a change to how keys are drawn (#2140): are
 * the images the same as before, and does drawing them cost no more. The
 * recording has no traction control, so {@link tractionControlAt} lays it over
 * the ticks.
 *
 * The caller owns the fake timers: `vi.useFakeTimers()` before
 * {@link LiveDeck.start}, and it moves the clock with {@link LiveDeck.play}.
 */
import {
  _resetBindingDispatcher,
  _resetPluginConfig,
  _resetSimCommander,
  _resetSimState,
  type BaseAction,
  type IDeckActionContext,
  type IDeckDialDownEvent,
  type IDeckDialRotateEvent,
  type IDeckDialUpEvent,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckKeyUpEvent,
  type IDeckTouchTapEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  initializeBindingDispatcher,
  initializeSimCommander,
  initializeSimState,
  initPluginConfig,
  SD_PLUS_STRIP_CANVAS,
} from "@iracedeck/deck-core";
import { _resetSDK, createCameraStateGroup, createIracingCommander, initializeSDK } from "@iracedeck/deck-iracing";
import { _resetEventBus, getEventBus, initializeEventBus } from "@iracedeck/event-bus";
import type { SDKBundle, TelemetryData } from "@iracedeck/iracing-sdk";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { createReplayStateGroup } from "@iracedeck/replay-engine";
import { _resetGlobalSettings, initGlobalSettings } from "@iracedeck/settings";
import {
  _resetSimEventsIracing,
  createIracingStateSource,
  getLiveRacePositions,
  initializeSimEventsIracing,
  onTranslatorTick,
} from "@iracedeck/sim-events-iracing";
import { raceSessionInfo, raceTicks } from "@iracedeck/sim-events-iracing/testing";

/** One key or dial of the deck: which action, and its stored settings. */
export interface DeckSlot {
  readonly id: string;
  readonly action: BaseAction;
  readonly settings: Record<string, unknown>;
  readonly surface?: "key" | "dial";
}

/** What a slot was sent: its newest image and how many it has had. */
export interface SlotOutput {
  image: string;
  draws: number;
}

/** The four traction control values the ticks at `seconds` carry; `undefined` for one the car lacks. */
export function tractionControlAt(seconds: number): readonly (number | undefined)[] {
  const step = Math.floor(seconds / 4);

  // A slot that steps and reaches 0, one that steps more slowly and is not a
  // whole number, one the car lacks, and one that never changes.
  return [step % 6, 1.5 + (Math.floor(seconds / 9) % 4), undefined, 7];
}

/** The key `setup-traction`'s tests bind; slot 4's decrease is left unbound, for the warning. */
const bindingOf = (key: string): string =>
  JSON.stringify({
    type: "keyboard",
    key,
    code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key.toUpperCase(),
    modifiers: [],
  });
const BINDING = bindingOf("f3");
const BOUND = [
  "setupTractionTcToggle",
  ...[1, 2, 3, 4].map((slot) => `setupTractionTcSlot${slot}Increase`),
  ...[1, 2, 3].map((slot) => `setupTractionTcSlot${slot}Decrease`),
];

/** Longer than any key holds a drawing back. */
const SETTLE_MS = 250;

/** What the SDK reads of iRacing's shared memory. */
export interface SimMemory {
  isConnected(): boolean;
  /** The newest tick, or `null` with none since the last read. */
  getTelemetry(): TelemetryData | null;
  getSessionInfo(): unknown;
}

/** iRacing's shared memory, one tape tick at a time, a tick readable once as the real one is. */
class TapeSdk implements SimMemory {
  connected = true;
  tick: TelemetryData | null = null;
  session: unknown = raceSessionInfo();

  isConnected(): boolean {
    return this.connected;
  }

  getTelemetry(): TelemetryData | null {
    const tick = this.tick;

    this.tick = null;

    return tick;
  }

  getSessionInfo(): unknown {
    return this.connected ? this.session : null;
  }
}

/** Points the SDK's reads of the shared memory at `memory`. */
function readsFrom(sdk: SDKBundle["sdk"], memory: SimMemory): void {
  Object.assign(sdk, {
    isConnected: () => memory.isConnected(),
    connect: () => memory.isConnected(),
    disconnect: () => {},
    getTelemetry: () => memory.getTelemetry(),
    getSessionInfo: () => memory.getSessionInfo(),
  });
}

export interface LiveDeckOptions {
  readonly slots: readonly DeckSlot[];
  /** Moves the fake clock on, running the timers it passes: `vi.advanceTimersByTimeAsync`. */
  readonly advance: (ms: number) => Promise<unknown>;
  /** The sim to read instead of the recorded race; {@link LiveDeck.play} and `setConnected` are then not for use. */
  readonly memory?: SimMemory;
  /** Lays values the recording lacks over a tick, by its session time. */
  readonly overlay?: (tick: TelemetryData, seconds: number) => Partial<TelemetryData>;
  /** Splits the recorded field into two classes. */
  readonly twoClasses?: boolean;
  /** Bindings that have a key, beside `setup-traction`'s. */
  readonly bound?: readonly string[];
  /** Bindings with a key of their own, by setting, to tell which was tapped. */
  readonly boundTo?: Readonly<Record<string, string>>;
  /** Global settings beside the bindings. */
  readonly globalSettings?: Readonly<Record<string, unknown>>;
  /** Called once the SDK, the state and the commander are there, before any key appears. */
  readonly onInstalled?: (bundle: SDKBundle) => void;
  /** Called with every image a key or dial is sent. */
  readonly onDraw?: (id: string, image: string) => void;
}

export class LiveDeck {
  readonly outputs = new Map<string, SlotOutput>();
  private readonly tape = new TapeSdk();
  private readonly contexts = new Map<string, IDeckActionContext>();

  /** What was logged as an error: a listener or a step of the translator that threw, which costs a tick and stops nothing. */
  private readonly errors: string[] = [];
  private readonly logger: ILogger = {
    ...silentLogger,
    error: (message) => void this.errors.push(message),
    withLevel: () => this.logger,
    createScope: () => this.logger,
  };

  constructor(private readonly options: LiveDeckOptions) {
    this.tape.session = raceSessionInfo({ twoClasses: options.twoClasses });
  }

  async start(): Promise<void> {
    const bound = [...BOUND, ...(this.options.bound ?? [])];
    const boundTo = Object.entries(this.options.boundTo ?? {});
    const stored = {
      ...Object.fromEntries(bound.map((key) => [key, BINDING])),
      ...Object.fromEntries(boundTo.map(([setting, key]) => [setting, bindingOf(key)])),
      showDisconnectedState: true,
      ...this.options.globalSettings,
    };

    initPluginConfig({ version: "9.9.9", platform: "stream-deck" });
    initializeBindingDispatcher();
    initGlobalSettings(
      { onDidReceiveGlobalSettings: () => {}, getGlobalSettings: () => {}, setGlobalSettings: () => {} },
      this.logger,
      { path: "", load: async () => stored, save: () => {}, flush: async () => {}, flushSync: () => true },
    );
    initializeEventBus();

    const bundle = initializeSDK(this.logger);
    const { sdk, controller } = bundle;

    readsFrom(sdk, this.options.memory ?? this.tape);
    initializeSimEventsIracing(getEventBus(), controller, this.logger);

    const replay = createReplayStateGroup({ onTick: onTranslatorTick });

    initializeSimState(
      createIracingStateSource(this.logger, {
        replay,
        camera: createCameraStateGroup({ replay, onTick: onTranslatorTick, racePositions: getLiveRacePositions }),
      }),
    );
    initializeSimCommander(createIracingCommander(this.logger, { racePositions: getLiveRacePositions }));
    this.options.onInstalled?.(bundle);
    await this.options.advance(0);

    for (const slot of this.options.slots) await this.appear(slot.id);
  }

  /** The key or dial comes on the screen. */
  async appear(id: string): Promise<void> {
    const slot = this.slotOf(id);
    const context = this.contextOf(slot);

    this.contexts.set(id, context);
    await slot.action.onWillAppear({
      action: context,
      payload: { settings: { ...slot.settings, addedWithVersion: "9.9.9" }, controller: "Keypad" },
      isSuperseded: () => false,
      hasAppearanceEnded: () => false,
    } as unknown as IDeckWillAppearEvent<Record<string, unknown>>);
  }

  /** The key or dial leaves the screen, as on a change of page. */
  async disappear(id: string): Promise<void> {
    const slot = this.slotOf(id);

    await slot.action.onWillDisappear({
      action: this.contexts.get(id)!,
      payload: { settings: slot.settings },
      isSuperseded: () => false,
      hasAppearanceEnded: () => false,
    } as unknown as IDeckWillDisappearEvent<Record<string, unknown>>);
  }

  /**
   * Plays the race between two session times, `onSecond` called after each
   * whole second of it, once every key has had time to draw its newest value.
   */
  async play(from: number, until: number, onSecond?: (second: number) => void | Promise<void>): Promise<void> {
    let previous: number | null = null;
    let second = Math.floor(from);

    for (const tick of raceTicks({ from, until, twoClasses: this.options.twoClasses })) {
      const time = tick.SessionTime as number;
      const [tc1, tc2, tc3, tc4] = tractionControlAt(time);

      await this.options.advance(previous === null ? 0 : Math.round(time * 1000) - Math.round(previous * 1000));
      previous = time;
      this.tape.tick = {
        ...tick,
        dcTractionControl: tc1,
        dcTractionControl2: tc2,
        dcTractionControl3: tc3,
        dcTractionControl4: tc4,
        ...this.options.overlay?.(tick, time),
      } as TelemetryData;

      if (onSecond && Math.floor(time) > second) {
        second = Math.floor(time);
        await this.options.advance(SETTLE_MS);
        await onSecond(second);
      }
    }
  }

  /** What the sim says of the session from now on, in place of the recording's. */
  setSession(session: unknown): void {
    this.tape.session = session;
  }

  /** Draws every key and dial afresh, whether or not it thinks it has anything new to show. */
  async drawAll(): Promise<void> {
    for (const slot of this.options.slots) {
      await slot.action.onDidReceiveSettings({
        action: this.contexts.get(slot.id)!,
        payload: { settings: { ...slot.settings, addedWithVersion: "9.9.9" }, controller: "Keypad" },
        isSuperseded: () => false,
        hasAppearanceEnded: () => false,
      } as unknown as IDeckDidReceiveSettingsEvent<Record<string, unknown>>);
    }

    await this.options.advance(0);
  }

  async keyDown(id: string): Promise<void> {
    const slot = this.slotOf(id);

    await slot.action.onKeyDown({
      action: this.contexts.get(id)!,
      payload: { settings: slot.settings, controller: "Keypad" },
    } as unknown as IDeckKeyDownEvent<Record<string, unknown>>);
  }

  async keyUp(id: string): Promise<void> {
    const slot = this.slotOf(id);

    await slot.action.onKeyUp({
      action: this.contexts.get(id)!,
      payload: { settings: slot.settings, controller: "Keypad" },
    } as unknown as IDeckKeyUpEvent<Record<string, unknown>>);
  }

  /** A dial turned by `ticks` detents, positive clockwise. */
  async rotate(id: string, ticks: number, pressed = false): Promise<void> {
    await this.slotOf(id).action.onDialRotate(
      this.dialEvent<IDeckDialRotateEvent<Record<string, unknown>>>(id, { ticks, pressed }),
    );
  }

  async dialDown(id: string): Promise<void> {
    await this.slotOf(id).action.onDialDown(this.dialEvent<IDeckDialDownEvent<Record<string, unknown>>>(id));
  }

  async dialUp(id: string): Promise<void> {
    await this.slotOf(id).action.onDialUp(this.dialEvent<IDeckDialUpEvent<Record<string, unknown>>>(id));
  }

  /** The dial's screen tapped, or held with `hold`. */
  async touch(id: string, hold = false): Promise<void> {
    await this.slotOf(id).action.onTouchTap(
      this.dialEvent<IDeckTouchTapEvent<Record<string, unknown>>>(id, { hold, tapPos: [0, 0] }),
    );
  }

  private dialEvent<E>(id: string, payload: Record<string, unknown> = {}): E {
    const { settings } = this.slotOf(id);

    return {
      action: this.contexts.get(id)!,
      payload: { settings, controller: "Encoder", ...payload },
    } as unknown as E;
  }

  /** The sim goes away or comes back; the clock moves on for the controller to see it. */
  async setConnected(connected: boolean): Promise<void> {
    this.tape.connected = connected;
    this.tape.tick = null;
    await this.options.advance(12_000);
  }

  /** @throws Error when something failed behind the images, which would otherwise pass for a change in them */
  async stop(): Promise<void> {
    try {
      for (const id of this.contexts.keys()) await this.disappear(id);
    } finally {
      _resetSimCommander();
      _resetSimState();
      _resetSimEventsIracing();
      _resetEventBus();
      _resetSDK();
      _resetGlobalSettings();
      _resetBindingDispatcher();
      _resetPluginConfig();
    }

    if (this.errors.length > 0) throw new Error(`Errors while the deck ran: ${this.errors.join("; ")}`);
  }

  private slotOf(id: string): DeckSlot {
    const slot = this.options.slots.find((candidate) => candidate.id === id);

    if (!slot) throw new Error(`No key "${id}" on the deck`);

    return slot;
  }

  private contextOf(slot: DeckSlot): IDeckActionContext {
    const output: SlotOutput = { image: "", draws: 0 };
    const isDial = slot.surface === "dial";
    const draw = async (image: string): Promise<void> => {
      output.image = image;
      output.draws += 1;
      this.options.onDraw?.(slot.id, image);
    };

    this.outputs.set(slot.id, output);

    return {
      id: slot.id,
      isKey: () => !isDial,
      isDial: () => isDial,
      // A dial's `setImage` is its static name card.
      setImage: isDial ? async () => {} : draw,
      setTitle: async () => {},
      setSettings: async () => {},
      setFeedback: async () => {},
      setFeedbackLayout: async () => {},
      setTriggerDescription: async () => {},
      dialCanvas: () => (isDial ? SD_PLUS_STRIP_CANVAS : null),
      setDialCanvas: draw,
      sendToPropertyInspector: async () => {},
    };
  }
}
