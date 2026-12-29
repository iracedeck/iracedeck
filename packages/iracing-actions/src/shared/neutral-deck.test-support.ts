/**
 * What an action on the neutral contract (#714) needs around it in a test, all
 * of it real but the three ends: the sim is a state the test sets, a key press
 * is a spy, and the settings are kept in memory. So the test mocks no module:
 * `BaseAction` decides when a key is drawn, and what is pressed is what
 * iRacing's table of routes says.
 *
 * ```ts
 * let deck: NeutralDeck;
 * beforeEach(async () => {
 *   deck = await NeutralDeck.start();
 * });
 * afterEach(() => deck.stop());
 * ```
 */
import {
  _resetBindingDispatcher,
  _resetPluginConfig,
  _resetSimCommander,
  _resetSimState,
  getBindingDispatcher,
  initializeBindingDispatcher,
  initializeSimCommander,
  initializeSimState,
  initPluginConfig,
} from "@iracedeck/deck-core";
import { createIracingCommander } from "@iracedeck/deck-iracing";
import { silentLogger } from "@iracedeck/logger";
import { _resetGlobalSettings, initGlobalSettings, updateGlobalSettings } from "@iracedeck/settings";
import type { CarState } from "@iracedeck/sim-contract";
import { createFakeStateSource, simState } from "@iracedeck/sim-contract/testing";
import { type Mock, vi } from "vitest";

export interface NeutralDeckOptions {
  /** The plugin's version, which a new key is stamped with; no stamp without one. */
  readonly version?: string;
}

const BOUND_KEY = JSON.stringify({ type: "keyboard", key: "f3", code: "F3", modifiers: [] });

export class NeutralDeck {
  /** The bindings tapped, by the name iRacing's table gives them. Each tap goes out. */
  readonly tap: Mock<(binding: string) => Promise<boolean>> = vi.fn(async () => true);
  private readonly source = createFakeStateSource();

  static async start(options: NeutralDeckOptions = {}): Promise<NeutralDeck> {
    const deck = new NeutralDeck();

    if (options.version) initPluginConfig({ version: options.version, platform: "stream-deck" });

    initializeBindingDispatcher();
    vi.spyOn(getBindingDispatcher(), "tap").mockImplementation((binding) => deck.tap(binding));
    initGlobalSettings(
      { onDidReceiveGlobalSettings: () => {}, getGlobalSettings: () => {}, setGlobalSettings: () => {} },
      silentLogger,
      { path: "", load: async () => ({}), save: () => {}, flush: async () => {}, flushSync: () => true },
    );
    initializeSimState(deck.source);
    initializeSimCommander(createIracingCommander(silentLogger));
    await Promise.resolve();

    return deck;
  }

  stop(): void {
    _resetSimCommander();
    _resetSimState();
    _resetGlobalSettings();
    _resetBindingDispatcher();
    _resetPluginConfig();
  }

  /** One update of the sim, in which the car reports `values` and nothing else; `null` is the sim gone. */
  car(values: Partial<CarState> | null): void {
    this.state(values && { car: values });
  }

  /** The same for any of the groups. */
  state(values: NonNullable<Parameters<typeof simState>[0]> | null): void {
    this.source.set(values && simState(values));
  }

  /** Changes plugin-wide settings. */
  set(settings: Record<string, unknown>): void {
    updateGlobalSettings(settings);
  }

  /** Gives each of these bindings a key; one never named has none, and its keys show the warning. */
  bind(...bindings: readonly string[]): void {
    this.set(Object.fromEntries(bindings.map((binding) => [binding, BOUND_KEY])));
  }

  /** How many keys and dials are waiting for the sim's next update, as one listener per action. */
  listenerCount(): number {
    return this.source.listenerCount();
  }
}
