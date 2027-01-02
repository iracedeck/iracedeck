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
  _resetIntentHolds,
  _resetPluginConfig,
  _resetSimCommander,
  _resetSimConnection,
  _resetSimHub,
  _resetSimState,
  getBindingDispatcher,
  initializeBindingDispatcher,
  initializeSimCommander,
  initializeSimConnection,
  initializeSimHub,
  initializeSimState,
  initPluginConfig,
} from "@iracedeck/deck-core";
import { createFakeSimConnection } from "@iracedeck/deck-core/testing";
import { createIracingCommander } from "@iracedeck/deck-iracing";
import { silentLogger } from "@iracedeck/logger";
import { _resetGlobalSettings, initGlobalSettings, updateGlobalSettings } from "@iracedeck/settings";
import type { CarState, SimCommander } from "@iracedeck/sim-contract";
import { createFakeStateSource, simState } from "@iracedeck/sim-contract/testing";
import { type Mock, type MockInstance, vi } from "vitest";

export interface NeutralDeckOptions {
  /** The plugin's version, which a new key is stamped with; no stamp without one. */
  readonly version?: string;
  /** What carries the commands out instead of iRacing's commander, for a test of what is asked for. */
  readonly commander?: SimCommander;
}

const BOUND_KEY = JSON.stringify({ type: "keyboard", key: "f3", code: "F3", modifiers: [] });
const SIMHUB_ROLE = JSON.stringify({ type: "simhub", role: "Test role" });

export class NeutralDeck {
  /** The bindings tapped, by the name iRacing's table gives them. Each tap goes out. */
  readonly tap: Mock<(binding: string) => Promise<boolean>> = vi.fn(async () => true);
  /** The bindings pressed as one sequence, as for a black box. */
  readonly tapSequence: Mock<(bindings: string[], holdMs?: number) => Promise<boolean>> = vi.fn(async () => true);
  /** The bindings held down, by the key or dial that holds them, and those let go. */
  readonly hold: Mock<(contextId: string, binding: string) => Promise<boolean>> = vi.fn(async () => true);
  readonly release: Mock<(contextId: string) => Promise<void>> = vi.fn(async () => {});
  private readonly source = createFakeStateSource();
  private fetch: MockInstance<typeof globalThis.fetch> | undefined;

  static async start(options: NeutralDeckOptions = {}): Promise<NeutralDeck> {
    const deck = new NeutralDeck();

    if (options.version) initPluginConfig({ version: options.version, platform: "stream-deck" });

    initializeBindingDispatcher();

    const bindings = getBindingDispatcher();

    vi.spyOn(bindings, "tap").mockImplementation((binding) => deck.tap(binding));
    vi.spyOn(bindings, "tapSequence").mockImplementation((keys, holdMs) => deck.tapSequence(keys, holdMs));
    vi.spyOn(bindings, "hold").mockImplementation((contextId, binding) => deck.hold(contextId, binding));
    vi.spyOn(bindings, "release").mockImplementation((contextId) => deck.release(contextId));
    initGlobalSettings(
      { onDidReceiveGlobalSettings: () => {}, getGlobalSettings: () => {}, setGlobalSettings: () => {} },
      silentLogger,
      { path: "", load: async () => ({}), save: () => {}, flush: async () => {}, flushSync: () => true },
    );
    initializeSimState(deck.source);
    initializeSimCommander(options.commander ?? createIracingCommander(silentLogger, { racePositions: () => null }));
    await Promise.resolve();

    return deck;
  }

  stop(): void {
    _resetIntentHolds();
    _resetSimCommander();
    _resetSimConnection();
    _resetSimState();
    _resetGlobalSettings();
    _resetBindingDispatcher();
    _resetPluginConfig();
    _resetSimHub();
    this.fetch?.mockRestore();
  }

  /** One update of the sim, in which the car reports `values` and nothing else; `null` is the sim gone. */
  car(values: Partial<CarState> | null): void {
    this.state(values && { car: values });
  }

  /** The same for any of the groups. */
  state(values: NonNullable<Parameters<typeof simState>[0]> | null): void {
    this.source.set(values && simState(values));
  }

  /** The sim closes for good, which ends every hold. For a test with fake timers. */
  async closeSim(): Promise<void> {
    this.state(null);
    initializeSimConnection(createFakeSimConnection({ connected: false }).connection, { absentDelayMs: 1 });
    await vi.advanceTimersByTimeAsync(1);
  }

  /** Changes plugin-wide settings. */
  set(settings: Record<string, unknown>): void {
    updateGlobalSettings(settings);
  }

  /** Gives each of these bindings a key; one never named has none, and its keys show the warning. */
  bind(...bindings: readonly string[]): void {
    this.set(Object.fromEntries(bindings.map((binding) => [binding, BOUND_KEY])));
  }

  /** Gives each of these bindings a SimHub role instead of a key. */
  bindToSimHub(...bindings: readonly string[]): void {
    this.set(Object.fromEntries(bindings.map((binding) => [binding, SIMHUB_ROLE])));
  }

  /** SimHub answers from here on, which it doesn't in a test that never says so. */
  startSimHub(): void {
    this.fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response("[]"));
    vi.spyOn(initializeSimHub(), "isReachable").mockReturnValue(true);
  }

  /** How long the last hold lasts at least, for a key let go sooner. */
  minHoldMs(): number | undefined {
    return vi.mocked(getBindingDispatcher().hold).mock.lastCall?.[3];
  }

  /** How many keys and dials are waiting for the sim's next update, as one listener per action. */
  listenerCount(): number {
    return this.source.listenerCount();
  }
}
