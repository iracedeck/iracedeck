/**
 * Phase 8 (#1814): the opt-in usage data client. It fills `UsageSources` —
 * everything `@iracedeck/usage-data` reads that is not the sim, so that
 * package imports none of the packages these facts come from — takes the sim
 * phase's `sim.usage`, and constructs the client.
 *
 * Construct-only: nothing here loads, subscribes or arms. The id lists and the
 * build facts are read now, because every producer and the registered catalog
 * exist by this phase; every subscription and live read is a function the
 * client calls once it starts. `startServices` starts it after
 * `initGlobalSettings` and registers its exit flush; `initSettings` hands the
 * window its commands and the preview; `registerActions` wraps every action in
 * its recorder.
 *
 * Decision record: `docs/superpowers/specs/2026-11-28-issue-1814-usage-data.md`
 * (§5.8, and §5.3 for the warning and error sources).
 */
import { SETTINGS_WINDOW_OPEN_WARNING_ID, SETTINGS_WINDOW_SERVER_WARNING_ID } from "@iracedeck/app-constants";
import { getScenarioEngine } from "@iracedeck/audio-scenarios";
import { splitVoiceId } from "@iracedeck/callout-script";
import { getPluginPlatform, getPluginVersion } from "@iracedeck/deck-core";
import {
  CAMERA_CATALOG_REJECTED_WARNING_ID,
  ELEVATION_WARNING_ID,
  SESSION_STRING_WARNING_ID,
} from "@iracedeck/deck-iracing";
import { observeBoundaryReports } from "@iracedeck/logger";
import {
  onWarningRaised,
  raisedWarningIds,
  resolveActiveRaceEngineerVoice,
  resolveSettingsStorePath,
  SETTINGS_FILE_REJECTED_WARNING_ID,
  SETUP_WARNING_QUALIFYING_PATTERN_WARNING_ID,
  SETUP_WARNING_RACE_PATTERN_WARNING_ID,
} from "@iracedeck/settings";
import { createUsageData, resolveUsageDataPath, type UsageData, type UsageSources } from "@iracedeck/usage-data";
import { VOICE_PACK_CUSTOM, VOICE_PACK_NONE } from "@iracedeck/usage-report";
import { VOICE_SCRIPT_WARNING_ID } from "@iracedeck/voice-packs";

import { BINDING_SETTING_KEYS } from "../actions.js";
import { readBuildInfo, usageBuildInfo } from "../build-info.js";
import { NATIVE_ADDON_WARNING_IDS, simulatedNativeAddons, usageNativeAddons } from "../native-addons.js";
import type { Core, Sim, VoicePacks } from "../types.js";

/**
 * The deck maker of each plugin platform (`getPluginPlatform()`): the `<host>`
 * of the usage report's device model slugs. Not the platform itself, which
 * names the plugin (`stream-deck`) rather than whose decks it drives.
 */
export const USAGE_DEVICE_HOSTS: Readonly<Record<string, string>> = Object.freeze({
  "stream-deck": "elgato",
  mirabox: "mirabox",
  ulanzi: "ulanzi",
});

/** The device host of a platform; a platform this table does not know reports under its own name. */
export function usageDeviceHostOf(platform: string): string {
  return USAGE_DEVICE_HOSTS[platform] ?? platform;
}

/**
 * Every `_warnings` banner id the plugin raises (spec §5.3), each from its
 * producer's exported constant, so a renamed id moves here with it. A raised
 * id outside this list counts as `warning:other`, so a producer added later
 * costs nothing but an `other` until it is listed.
 *
 * Deliberately absent: the voice-pack removal banners, whose ids carry the pack
 * id (`voice-pack-remove:<packId>`) and so are never listed and count as
 * `other`; and the voice-pack catalog override, which is a log line
 * (`warnIfCatalogOverride`), not a banner.
 */
export const USAGE_WARNING_IDS: readonly string[] = Object.freeze([
  SETUP_WARNING_QUALIFYING_PATTERN_WARNING_ID,
  SETUP_WARNING_RACE_PATTERN_WARNING_ID,
  SETTINGS_FILE_REJECTED_WARNING_ID,
  SETTINGS_WINDOW_SERVER_WARNING_ID,
  SETTINGS_WINDOW_OPEN_WARNING_ID,
  ...Object.values(NATIVE_ADDON_WARNING_IDS),
  VOICE_SCRIPT_WARNING_ID,
  ELEVATION_WARNING_ID,
  CAMERA_CATALOG_REJECTED_WARNING_ID,
  SESSION_STRING_WARNING_ID,
]);

/** The pack provenances that name a pack iRaceDeck publishes, so its id may be reported. */
const REPORTABLE_PACK_PROVENANCE: ReadonlySet<string> = new Set(["catalog", "bundled-seed"]);

/**
 * The active Race Engineer voice as the report carries it: `<pack>::<voice>`
 * when its pack was installed from our catalog or seeded bundled, `custom` for
 * any other pack (sideloaded, the development root, one no longer installed),
 * `none` when there is no voice at all. Read at seal.
 */
export function classifyActiveVoice(voicePacks: Pick<VoicePacks, "state" | "service">): string {
  const active = resolveActiveRaceEngineerVoice(voicePacks.state.raceEngineerVoices);

  if (active === null) return VOICE_PACK_NONE;

  const parts = splitVoiceId(active);

  if (parts === null) return VOICE_PACK_CUSTOM;

  const pack = voicePacks.service.installed().find((installed) => installed.id === parts.packId);

  return pack !== undefined && REPORTABLE_PACK_PROVENANCE.has(pack.provenance) ? active : VOICE_PACK_CUSTOM;
}

/**
 * Fill `UsageSources`. Exported for its test, which checks every member is
 * filled from its source.
 *
 * @internal
 */
export function buildUsageSources(
  core: Pick<Core, "adapter" | "nativeAddons" | "nativeLoadDiagnosis">,
  voicePacks: VoicePacks,
): UsageSources {
  // A simulated block (#1694's manual-test switch) raises real banners; they
  // say nothing about this install, so they are never counted.
  const simulatedWarnings = new Set(
    simulatedNativeAddons(core.nativeAddons).map((addon) => NATIVE_ADDON_WARNING_IDS[addon]),
  );
  const isReal = (id: string): boolean => !simulatedWarnings.has(id);

  return {
    build: usageBuildInfo(readBuildInfo(core.adapter)),
    deviceHost: usageDeviceHostOf(getPluginPlatform()),
    nativeAddons: () => usageNativeAddons(core.nativeAddons, core.nativeLoadDiagnosis.causes),
    bindingKeys: BINDING_SETTING_KEYS,
    classifyVoice: () => classifyActiveVoice(voicePacks),
    // The catalog the Race Engineer phase registered; read once, since
    // registration happens only at startup.
    calloutIds: Array.from(getScenarioEngine().contracts(), (contract) => contract.id),
    onCalloutStarted: (listener) => getScenarioEngine().onCalloutStarted(listener),
    onBoundaryReport: (listener) => observeBoundaryReports(listener),
    warningIds: USAGE_WARNING_IDS,
    raisedWarnings: () => raisedWarningIds().filter(isReal),
    onWarningRaised: (listener) =>
      onWarningRaised((id) => {
        if (isReal(id)) listener(id);
      }),
  };
}

/**
 * Construct the usage data client (#1814). `voicePacks` must be the voice-pack
 * phase's handoff (the active voice's pack and provenance), and this phase runs
 * after the Race Engineer's, whose registered catalog is the callout id list.
 * Its usage file is `usage-data.json` beside the settings file, so
 * `IRACEDECK_SETTINGS_PATH` moves it too.
 */
export function initUsageData(core: Core, sim: Pick<Sim, "usage">, voicePacks: VoicePacks): UsageData {
  return createUsageData({
    sources: buildUsageSources(core, voicePacks),
    sim: sim.usage,
    path: resolveUsageDataPath(resolveSettingsStorePath({ platform: getPluginPlatform(), env: process.env })),
    version: getPluginVersion(),
    logger: core.adapter.createLogger("UsageData"),
  });
}
