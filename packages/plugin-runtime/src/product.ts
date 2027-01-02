/**
 * What a plugin is for (#2293): the sim it reads and drives, its actions, and
 * the two optional parts. A plugin shell hands one `PluginProduct` to
 * `startPlugin` beside its `PluginHost`, which says what deck software it runs
 * on. Nothing in this package names a sim: a phase takes its part from here.
 *
 * An optional part that a product leaves out is absent, never a stand-in that
 * does nothing, so each phase tests for it once.
 *
 * Decision record: `docs/superpowers/specs/2027-01-02-issue-2293-startup-takes-its-sim.md`.
 */
import type { CameraGroupUnseenDays } from "@iracedeck/app-constants";
import type { FocusResult, IDeckPlatformAdapter, PlatformFeatureFlags, PointerMoveResult } from "@iracedeck/deck-core";
import type { StateSection } from "@iracedeck/diagnostics";
import type { IEventBus } from "@iracedeck/event-bus";
import type { ILogger } from "@iracedeck/logger";
import type { ReplaySessionStore } from "@iracedeck/replay-store";
import type { SwappedBindingPair } from "@iracedeck/settings";
import type { SimCommander, SimStateSource } from "@iracedeck/sim-contract";
import type { TrackStore } from "@iracedeck/track-store";
import type { UsageSim } from "@iracedeck/usage-data";

import type { ActionRegistration, HostSim } from "./types.js";

/** Makes a logger with a scope of its own: the adapter's `createLogger`. */
export type CreateLogger = (scope: string) => ILogger;

/** How a native add-on loaded. */
export type NativeLoadStatus =
  | { readonly kind: "native" }
  | { readonly kind: "mock"; readonly reason: "platform" | "forced" }
  | { readonly kind: "load-failed"; readonly error: string };

/** The sim's own native add-on, and the words that report a load that failed (#1373, #1694). */
export interface SimNativeAddon {
  /** Its name in the Telemetry Snapshot, the usage report and `IRACEDECK_SIMULATE_NATIVE_BLOCK`: a lowercase slug. */
  readonly key: string;
  /** The `_warnings` ID of its banner. */
  readonly warningId: string;
  /** The log line's subject, naming the file a support log needs. */
  readonly logSubject: string;
  /** The log line's consequence, after "failed to load; ". */
  readonly logConsequence: string;
  /** What the banner calls it, after "iRaceDeck could not load its ". */
  readonly component: string;
  /** What the banner says does not work, after "so ". */
  readonly bannerConsequence: string;
  /** How it loaded. Read once, at startup. */
  loadStatus(): NativeLoadStatus;
}

/**
 * The sim's program on this computer. Any phase may subscribe, also before
 * `watchProcess`. The members are handed on by themselves, so none may need `this`.
 */
export interface SimProcess {
  /** Call `listener` each time the sim starts. Returns the unsubscribe. */
  readonly onStarted: (listener: () => void) => () => void;
  /** Call `listener` each time the sim exits, once `isRunning` answers false. Returns the unsubscribe. */
  readonly onExited: (listener: () => void) => () => void;
  readonly isRunning: () => boolean;
  /** Whether the sim runs as administrator and the plugin does not, so its keys can't reach the sim (#610). */
  readonly hasElevationMismatch: () => boolean;
}

/** What the plugin has learned about tracks, for the sim's own reading of them. */
export type SimTrackReaders = Pick<TrackStore, "load" | "loadFuelLaps" | "loadPitZone">;

export interface SimStateDeps {
  readonly bus: IEventBus;
  readonly createLogger: CreateLogger;
  readonly tracks: SimTrackReaders;
  /** This build's platform feature flags (`Core.features`). */
  readonly features: Readonly<Partial<PlatformFeatureFlags>>;
}

export interface SimCommanderDeps {
  readonly createLogger: CreateLogger;
}

export interface SimFinishDeps {
  readonly bus: IEventBus;
  readonly createLogger: CreateLogger;
  /** The source `createState` returned. */
  readonly state: SimStateSource;
  /** The settings file, for a store of the sim's that lives beside it. */
  readonly settingsPath: string;
}

/** Keys, the clipboard, the sim's window and the pointer. */
export interface SimInput {
  sendKeyDown(scanCodes: number[]): void;
  sendKeyUp(scanCodes: number[]): void;
  sendKeySequence(chords: number[][]): void;
  setClipboardText(text: string): boolean;
  focusWindow(): FocusResult;
  /** Move the pointer into the sim's window, at fractions of its client area. */
  movePointer(xFraction: number, yFraction: number): PointerMoveResult;
  /** Whether the sim runs as administrator and the plugin does not (#610), asked of Windows now. */
  getElevationStatus(): { readonly mismatch: boolean };
}

/** The camera groups the sim has shown, for the settings window's Camera groups card (#1653, #1987). */
export interface SimCameraGroups {
  remove(name: string): void;
  /** Remove the groups not seen for `days`, or all of them for null, but keep those of the running session. */
  removeUnseen(days: CameraGroupUnseenDays | null): void;
}

/** One thing that follows the running sim. */
export interface SimSubscriber {
  /** Its name, for the startup order. */
  readonly name: string;
  start(): void;
}

export interface SimSubscriberDeps {
  readonly createLogger: CreateLogger;
  /** The input `createInput` returned. */
  readonly input: SimInput;
  /** The replay store, when the product has a replay: the sim opens and closes its session. */
  readonly replayStore?: ReplaySessionStore;
}

/**
 * The sim once it is started, with one reader for each part that reads it: what
 * a deck host needs is never added to the Race Engineer's surface.
 */
export interface RunningSim<EngineerRuntime = unknown> {
  readonly host: HostSim;
  readonly usage: UsageSim;
  readonly cameraGroups?: SimCameraGroups;
  /**
   * What the Race Engineer reads. Its type is the engineer module's own, which
   * this package passes on unread. Called last in the sim phase, and only when
   * the product has a Race Engineer.
   */
  createEngineerRuntime(): EngineerRuntime;
  /** What follows the sim, in the order it starts. Called once, by the services phase. */
  subscribers(deps: SimSubscriberDeps): readonly SimSubscriber[];
}

/**
 * A sim, started in steps because the startup order needs them apart: each is
 * called where its calls belong (`start-plugin.ts`). The sim makes the state
 * and the commander; the sim phase installs them in deck-core.
 */
export interface SimModule<EngineerRuntime = unknown> {
  readonly native: SimNativeAddon;
  readonly process: SimProcess;
  /** Every banner ID the sim raises, for usage data. Its add-on's is `native.warningId`. */
  readonly warningIds: readonly string[];
  /** The Telemetry Snapshot's `sim` section. Must answer before the sim has started. */
  readonly stateSection: StateSection;
  /** Connect to the sim. Must install deck-core's `SimConnection`. */
  connect(createLogger: CreateLogger): void;
  /** Start reading the sim, and return the state every button and callout reads (#714). */
  createState(deps: SimStateDeps): SimStateSource;
  createCommander(deps: SimCommanderDeps): SimCommander;
  /** Everything else the sim starts, once its state and commander are installed. */
  finishStart(deps: SimFinishDeps): RunningSim<EngineerRuntime>;
  /** Called once, by the input phase. */
  createInput(): SimInput;
  /** Start following the sim's process; `process` answers from here on. */
  watchProcess(adapter: IDeckPlatformAdapter, logger: ILogger): void;
}

/** The plugin's actions and the settings they bind. */
export interface ActionCatalog {
  /** Every action all its deck hosts register, in order. */
  readonly registrations: readonly ActionRegistration[];
  /** Every key binding's settings key, for usage data. */
  readonly bindingSettingKeys: readonly string[];
  /** Run by the services phase, as data because neutral migrations run between them. */
  readonly bindingMigrations: {
    /** Old key to new key. */
    readonly renames: Readonly<Record<string, string>>;
    /** Pairs that were stored the wrong way round. */
    readonly swappedDefaults: readonly SwappedBindingPair[];
    /** Defaults an older version could not read, by setting key: an empty stored binding gets its default, once (#2279). */
    readonly unreadableDefaults: Readonly<Record<string, string>>;
    /** Stored once for whoever has never had them. */
    readonly seeds: Readonly<Record<string, string>>;
  };
  /** Carry over bindings of retired modes, once the settings are loaded. */
  migrateRetiredBindings(): void;
  /** Called once, before the first action is constructed. */
  beforeRegister(createLogger: CreateLogger): void;
}

/** What the Race Engineer's wiring is handed. */
export interface RaceEngineerDeps<EngineerRuntime> {
  readonly logger: ILogger;
  readonly sim: EngineerRuntime;
  /** The live voice state: a rescan's new driver names reach the wiring through it. */
  readonly voice: { readonly driverNames: readonly string[] };
  /** Whether this build carries the rejoin traffic warnings (#1113). */
  readonly trafficRejoin: boolean;
}

/** The Race Engineer and the radar. The function properties are handed on by themselves, so none may need `this`. */
export interface RaceEngineerModule<EngineerRuntime = unknown> {
  /** The Telemetry Snapshot's `raceEngineer` section. Must answer before the engineer has started. */
  readonly stateSection: StateSection;
  /** Apply the settings to the radar and the engineer's channels. Run at startup and on every settings change. */
  readonly applyAudioState: () => void;
  /** Act on a change of the two on/off settings. Does nothing until armed. */
  syncFeatureGates(logger: ILogger): void;
  readonly armFeatureGateSync: () => void;
  readonly isRaceEngineerEnabled: () => boolean;
  readonly isRadarEnabled: () => boolean;
  /** Stop every clip of the engineer's, so its files can be replaced. */
  readonly stopPlayback: () => void;
  /** Play one of the settings window's tests; a kind it does not know is ignored. */
  runPreview(kind: string, logger: ILogger): void;
  /** Register the callouts. Called after the scenario engine exists and before it gets its scripts. */
  wire(bus: IEventBus, deps: RaceEngineerDeps<EngineerRuntime>): void;
}

/** The replay engine. What it records is kept by this package, whatever the sim. */
export interface ReplayModule {
  configure(createLogger: CreateLogger): void;
}

export interface PluginProduct<EngineerRuntime = unknown> {
  readonly sim: SimModule<EngineerRuntime>;
  readonly actions: ActionCatalog;
  readonly raceEngineer?: RaceEngineerModule<EngineerRuntime>;
  readonly replay?: ReplayModule;
}
