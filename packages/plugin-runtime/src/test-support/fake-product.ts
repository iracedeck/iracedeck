/**
 * A product for no sim at all (#2293): every member lands in the recorder's
 * `callLog` as `sim.<member>`, `running.<member>`, `actions.<member>`,
 * `raceEngineer.<member>` or `replay.<member>`, so a phase's order assertions
 * see the product's calls interleaved with its other collaborators'. Its data
 * is its own words, never a real sim's: a test that finds "iRacing" in a phase's
 * output has found a name the phase should have taken from the product.
 *
 * `implement("sim.createState", …)` gives one of them a real return value. To
 * leave an optional part out, spread the product without it.
 */
import type {
  ActionCatalog,
  PluginProduct,
  RaceEngineerModule,
  ReplayModule,
  RunningSim,
  SimModule,
} from "../product.js";
import { fakeActionInstance, fakeUsageDescriptor } from "./module-mocks.js";
import { callLog, stub } from "./recorder.js";

/** The UUIDs of the fake product's registrations, in order. */
export const FAKE_ACTION_UUIDS = ["shared.a", "shared.b"] as const;

/** The fake product's binding keys: the usage data phase hands them on as `bindingKeys`. */
export const FAKE_BINDING_SETTING_KEYS: readonly string[] = ["blackBoxFuel", "pitSpeedLimiter"];

/** A running sim whose every call is recorded. It has camera groups; its subscribers are `first` and `second`. */
export function createFakeRunningSim(): RunningSim {
  return {
    host: stub("running.host"),
    usage: stub("running.usage"),
    cameraGroups: stub("running.cameraGroups"),
    createEngineerRuntime: stub("running.createEngineerRuntime"),
    subscribers: () => {
      callLog.push("running.subscribers");

      return ["first", "second"].map((name) => ({ name, start: stub(`running.subscribers.${name}.start`) }));
    },
  };
}

export function createFakeSim(running: RunningSim = createFakeRunningSim()): SimModule {
  return {
    native: {
      key: "fakesim",
      warningId: "native-addon-fakesim",
      logSubject: "Fake Sim native addon (fakesim_native.node)",
      logConsequence: "Fake Sim will read as not running",
      component: "Fake Sim component",
      bannerConsequence: "keys cannot read or control Fake Sim",
      loadStatus: stub("sim.native.loadStatus"),
    },
    process: {
      onStarted: stub("sim.process.onStarted"),
      onExited: stub("sim.process.onExited"),
      isRunning: stub("sim.process.isRunning"),
      hasElevationMismatch: stub("sim.process.hasElevationMismatch"),
    },
    warningIds: ["fakesim-elevation", "fakesim-session"],
    stateSection: { read: stub("sim.stateSection.read"), headline: stub("sim.stateSection.headline") },
    connect: stub("sim.connect"),
    createState: stub("sim.createState"),
    createCommander: stub("sim.createCommander"),
    finishStart: () => {
      callLog.push("sim.finishStart");

      return running;
    },
    createInput: stub("sim.createInput"),
    watchProcess: stub("sim.watchProcess"),
  };
}

export function createFakeActions(uuids: readonly string[] = FAKE_ACTION_UUIDS): ActionCatalog {
  return {
    registrations: uuids.map((uuid) => ({
      uuid,
      scope: uuid,
      create: fakeActionInstance,
      usage: fakeUsageDescriptor(uuid),
    })),
    bindingSettingKeys: FAKE_BINDING_SETTING_KEYS,
    bindingMigrations: { renames: {}, swappedDefaults: [], unreadableDefaults: {}, seeds: {} },
    migrateRetiredBindings: stub("actions.migrateRetiredBindings"),
    beforeRegister: stub("actions.beforeRegister"),
  };
}

export function createFakeRaceEngineer(): RaceEngineerModule {
  return {
    stateSection: {
      read: stub("raceEngineer.stateSection.read"),
      headline: stub("raceEngineer.stateSection.headline"),
    },
    applyAudioState: stub("raceEngineer.applyAudioState"),
    syncFeatureGates: stub("raceEngineer.syncFeatureGates"),
    armFeatureGateSync: stub("raceEngineer.armFeatureGateSync"),
    isRaceEngineerEnabled: stub("raceEngineer.isRaceEngineerEnabled"),
    isRadarEnabled: stub("raceEngineer.isRadarEnabled"),
    stopPlayback: stub("raceEngineer.stopPlayback"),
    runPreview: stub("raceEngineer.runPreview"),
    wire: stub("raceEngineer.wire"),
  };
}

export function createFakeReplay(): ReplayModule {
  return { configure: stub("replay.configure") };
}

/** A product with both optional parts. */
export function createFakeProduct(): Required<PluginProduct> {
  return {
    sim: createFakeSim(),
    actions: createFakeActions(),
    raceEngineer: createFakeRaceEngineer(),
    replay: createFakeReplay(),
  };
}
