/**
 * @iracedeck/plugin-runtime
 *
 * The composition root the deck plugins share (#1349). A plugin's `plugin.ts`
 * builds its adapter (and, on Stream Deck, its extension), takes its product
 * (`@iracedeck/iracing-runtime`'s, for iRacing, #2293) and calls `startPlugin`;
 * everything else happens here, in phases.
 */
export type {
  ActionCatalog,
  CreateLogger,
  NativeLoadStatus,
  PluginProduct,
  RaceEngineerDeps,
  RaceEngineerModule,
  ReplayModule,
  RunningSim,
  SimCameraGroups,
  SimCommanderDeps,
  SimFinishDeps,
  SimInput,
  SimModule,
  SimNativeAddon,
  SimProcess,
  SimStateDeps,
  SimSubscriber,
  SimSubscriberDeps,
  SimTrackReaders,
} from "./product.js";
export type { ActionRegistration, HostSim, PluginExtension, PluginExtensionContext, PluginHost } from "./types.js";
export { startPlugin } from "./start-plugin.js";
