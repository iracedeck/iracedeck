/**
 * Phase 9 (#1349; 7 until #1112, 8 until #1814): the plugin-owned settings store, the settings window, the
 * startup notices (first run, changelog), the global-settings listener with
 * its one-shot store-ready block and its every-arrival banner re-assertions,
 * and the PI-appear re-pushes.
 *
 * Since #1377 the body only sequences named steps from `./settings/`, each
 * handed what it needs as a parameter:
 *
 * 1. `createNativeAddonWarnings` — the failed native components' banners (#1373), worded by
 *    their diagnosed cause (#1694): read lazily by the listener, and set once more when the
 *    diagnosis settles (the body arms that last, after the listener).
 * 2. `createAudioDeviceSync` — the device-list push (deduped) and the saved-device apply.
 * 3. `createStartupNotices` — the serialised first-run + changelog run and its sim-exit handler,
 *    which the body registers first; a first run that opened Getting Started stamps the usage
 *    data asked marker through the service (#1814).
 * 4. `initSettingsStore` — the file store and its exit flush, adjacent.
 * 5. `initSettingsWindow` — the channel publisher, the CPU profile capture, the update check,
 *    the controller and `openSettingsWindow`; it reads the store's path eagerly, and hands the
 *    window the track data folder (#1112) for its Open folder button, the sim phase's camera
 *    catalog (#1653) for the Camera groups card's Remove button, and the usage data service
 *    (#1814) for the Usage data card's commands and its preview.
 * 6. `createStoreReadyStep` — the one-shot block, which arms the notices with the window's opener,
 *    publishes the settings file's and the track data folder's paths, and starts the window's server.
 * 7. `createCalloutTestModeLog` — the log line that says the Race Engineer's test mode is on (#2200).
 * 8. `createSettingsListener` / `createPropertyInspectorAppearHandler` — the two listeners,
 *    composed from the steps above.
 *
 * Each step's constructor is either free of side effects or makes exactly the
 * recorded calls `start-plugin.test.ts` pins for it, so the phase's call order
 * is the order of the lines below.
 */
import { onIRacingTerminated } from "@iracedeck/deck-iracing";
import { onGlobalSettingsChange } from "@iracedeck/settings";
import type { UsageData } from "@iracedeck/usage-data";

import type { Audio, Core, Settings, Sim, TrackData, VoicePacks } from "../types.js";
import { createAudioDeviceSync } from "./settings/audio-devices.js";
import { createCalloutTestModeLog } from "./settings/callout-test-mode-log.js";
import { createPropertyInspectorAppearHandler, createSettingsListener } from "./settings/listeners.js";
import { createNativeAddonWarnings } from "./settings/native-addon-warnings.js";
import { initSettingsStore } from "./settings/settings-store.js";
import { initSettingsWindow } from "./settings/settings-window.js";
import { createStartupNotices } from "./settings/startup-notices.js";
import { createStoreReadyStep } from "./settings/store-ready.js";

export function initSettings(
  core: Core,
  audio: Audio,
  voicePacks: VoicePacks,
  trackData: Pick<TrackData, "directory">,
  sim: Pick<Sim, "cameraCatalog">,
  usage: Pick<UsageData, "service">,
): Settings {
  // A native component that failed to load gets an error banner (#1373), worded
  // by its cause (#1694). The cause may still be being diagnosed, so the listener
  // reads the records at each settings arrival — `_warnings` is run-scoped — and
  // they are also set once when the diagnosis settles, so they do not wait for
  // the next arrival.
  const nativeAddonWarnings = createNativeAddonWarnings({
    statuses: core.nativeAddons,
    diagnosis: core.nativeLoadDiagnosis,
    createLogger: () => core.adapter.createLogger("NativeAddons"),
  });
  const audioDevices = createAudioDeviceSync();
  // A first run that opened Getting Started has asked the usage data question
  // (#1814): the service stamps the asked marker, so the window never asks again.
  const notices = createStartupNotices({
    core,
    logger: core.adapter.createLogger("VersionCheck"),
    onGettingStartedOpened: () => usage.service.markAskedAfterFirstRun(),
  });

  // Re-run the startup notices when iRacing exits (issue #870) — see
  // `onSimExited` for when that is pending.
  onIRacingTerminated(notices.onSimExited);

  const store = initSettingsStore(core);
  const trackDataPath = trackData.directory;
  const settingsWindow = initSettingsWindow({
    core,
    store,
    voicePacks,
    trackDataPath,
    cameraCatalog: sim.cameraCatalog,
    usage: usage.service,
  });
  const storeReady = createStoreReadyStep({ audio, voicePacks, store, trackDataPath, settingsWindow, notices });

  onGlobalSettingsChange(
    createSettingsListener({
      audioDevices,
      storeReady,
      voicePacks,
      nativeAddonWarnings: nativeAddonWarnings.current,
      calloutTestModeLog: createCalloutTestModeLog(() => core.adapter.createLogger("RaceEngineer")),
    }),
  );
  nativeAddonWarnings.setOnSettle();
  core.adapter.onPropertyInspectorDidAppear(createPropertyInspectorAppearHandler({ audioDevices, voicePacks }));

  return { store, openSettingsWindow: settingsWindow.openSettingsWindow };
}
