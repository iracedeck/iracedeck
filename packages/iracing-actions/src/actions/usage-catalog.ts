/**
 * The usage descriptor of every registered action (#1814, spec §5.3): the
 * action's zod settings schema and the dotted paths to its key and dial mode
 * fields. `plugin-runtime`'s registrations take theirs from here, and usage
 * data reports an action's settings by `usage-report`'s type rule over that
 * schema and its mode as the mode field's value when it is a member of the
 * field's enum (`other` otherwise, `-` for an action with no mode).
 *
 * **Keyed by the action key, never declaring one.** A descriptor carries no
 * key: the report's key is `usageKeyOf(uuid)`, the last segment of the
 * registration UUID, which is already a published contract. The catalog is
 * indexed by that same key so `usageDescriptorFor(uuid)` finds a registration's
 * descriptor; the legacy Camera Cycle UUID is its own key, `camera-cycle`, and
 * builds Camera Controls, so it carries Camera Controls' descriptor.
 *
 * **Mode paths come from the comms catalog** wherever it names the same field
 * (`COMMS_CATALOG[<key>]._meta.modeSetting`, and `<key>-dial` for a dial), so
 * the PI's status line and usage data read one record. Three paths are written
 * here because the comms catalog has none for them: Pit Crew's and Session
 * Info's `mode` (neither issues an iRacing command, so neither has a comms
 * entry) and Fuel Service's `dial.mode` (its comms entry is shared by both
 * surfaces and records the keypad's `mode`). Two dial entries of
 * the comms catalog name a control-less slot (`dial.rotation` on Replay
 * Markers and Splits & Reference, whose dial schemas have no such field), so
 * those descriptors carry `dialMode: null`: their dials report `-`, never the
 * key's mode.
 *
 * **Stored settings are read as the action reads them.** Camera Controls and
 * Race Admin migrate legacy values before they parse, so their descriptors
 * carry the actions' own migrations (`migrate`); a Camera Controls dial that
 * stores no Mode also reads the Mode the action resolves for it (#1806), not
 * the schema's default.
 *
 * **Keys are literal.** {@link UsageCatalogKey} is the catalog's own key
 * union, so `usageDescriptor("fuel-service")` in a registration compiles and a
 * misspelt key does not.
 *
 * `usage-catalog.test.ts` holds every path to a closed enum in its schema,
 * every registration of the three plugins to a descriptor and back, and the
 * type rule over every schema here with planted sentinels.
 */
import { type UsageActionDescriptor, usageKeyOf } from "@iracedeck/usage-data";

import { AiSpotterControlsSettings } from "./ai-spotter-controls/ai-spotter-controls.js";
import { AudioControlsSettings } from "./audio-controls/audio-controls-settings.js";
import { BlackBoxSelectorSettings } from "./black-box-selector/black-box-selector.js";
import { CameraControlsSettings } from "./camera-controls/camera-controls.js";
import { resolvedDialMode, withDialMode } from "./camera-controls/camera-dial-default.js";
import { migrateFocusOnExitingToMostExciting } from "./camera-controls/migrate-focus-on-exiting.js";
import { CameraEditorAdjustmentsSettings } from "./camera-editor-adjustments/camera-editor-adjustments.js";
import { CameraEditorControlsSettings } from "./camera-editor-controls/camera-editor-controls.js";
import { CarControlSettings } from "./car-control/car-control.js";
import { ChatSettings } from "./chat/chat.js";
import { CockpitMiscSettings } from "./cockpit-misc/cockpit-misc.js";
import { COMMS_CATALOG } from "./comms-catalog.js";
import { ForceFeedbackSettings } from "./force-feedback/force-feedback.js";
import { FuelServiceSettings } from "./fuel-service/fuel-service-settings.js";
import { LookDirectionSettings } from "./look-direction/look-direction.js";
import { MediaCaptureSettings } from "./media-capture/media-capture.js";
import { Settings as PitCrewSettings } from "./pit-crew/pit-crew.js";
import { PitQuickActionsSettings } from "./pit-quick-actions/pit-quick-actions.js";
import { migrateUseViewedCarToDriverTarget } from "./race-admin/migrate-use-viewed-car.js";
import { RaceAdminSettings } from "./race-admin/race-admin.js";
import { ReplayControlSettings } from "./replay-control/replay-control.js";
import { ReplayMarkersSettings } from "./replay-markers/replay-markers-settings.js";
import { ReplayNavigationSettings } from "./replay-navigation/replay-navigation.js";
import { ReplaySpeedSettings } from "./replay-speed/replay-speed.js";
import { ReplayTransportSettings } from "./replay-transport/replay-transport.js";
import { SessionInfoSettings } from "./session-info/session-info-settings.js";
import { SetupAeroSettings } from "./setup-aero/setup-aero.js";
import { SetupBrakesSettings } from "./setup-brakes/setup-brakes-settings.js";
import { SetupChassisSettings } from "./setup-chassis/setup-chassis.js";
import { SetupEngineSettings } from "./setup-engine/setup-engine.js";
import { SetupFuelSettings } from "./setup-fuel/setup-fuel.js";
import { SetupHybridSettings } from "./setup-hybrid/setup-hybrid.js";
import { SetupTractionSettings } from "./setup-traction/setup-traction.js";
import { SplitsDeltaCycleSettings } from "./splits-delta-cycle/splits-delta-cycle.js";
import { SwitchProfileSettings } from "./switch-profile/switch-profile.js";
import { TelemetryControlSettings } from "./telemetry-control/telemetry-control.js";
import { TelemetryDisplaySettings } from "./telemetry-display/telemetry-display.js";
import { TireServiceSettings } from "./tire-service/tire-service.js";
import { ToggleUiElementsSettings } from "./toggle-ui-elements/toggle-ui-elements.js";
import { ViewAdjustmentSettings } from "./view-adjustment/view-adjustment.js";

/**
 * The mode setting the comms catalog records for `commsKey`, or `undefined`
 * when it has no such entry (the catalog test then fails on the descriptor,
 * rather than the plugin failing to load).
 */
function commsMode(commsKey: string): string | undefined {
  return Object.hasOwn(COMMS_CATALOG, commsKey) ? COMMS_CATALOG[commsKey]._meta.modeSetting : undefined;
}

/** A key-only action's descriptor, its mode path from the comms catalog. */
function keyed(settings: UsageActionDescriptor["settings"], key: string): UsageActionDescriptor {
  return Object.freeze({ settings, mode: commsMode(key) });
}

/** A key and dial action's descriptor, both mode paths from the comms catalog. */
function keyedWithDial(settings: UsageActionDescriptor["settings"], key: string): UsageActionDescriptor {
  return Object.freeze({ settings, mode: commsMode(key), dialMode: commsMode(`${key}-dial`) });
}

/** A key and dial action whose dial only rotates: its comms entry names a control-less `dial.rotation`. */
function keyedWithModelessDial(settings: UsageActionDescriptor["settings"], key: string): UsageActionDescriptor {
  return Object.freeze({ settings, mode: commsMode(key), dialMode: null });
}

/** An action's own stored-settings migration, as a descriptor carries it. */
type Migration = NonNullable<UsageActionDescriptor["migrate"]>;

/**
 * Camera Controls' stored settings as the action reads them: the legacy
 * `focus-on-exiting` target renamed (its `parseSettings`), and on a dial that
 * stores no Mode, the Mode the action resolves for it (#1806), judged from the
 * settings as delivered, before the base stamps them.
 */
const migrateCameraControls: Migration = (raw, surface) => {
  const { migrated } = migrateFocusOnExitingToMostExciting(raw);

  return surface === "dial" ? withDialMode(migrated, resolvedDialMode(raw)) : migrated;
};

/** Race Admin's stored settings as the action reads them: a legacy `useViewedCar` mapped to `driverTarget`. */
const migrateRaceAdmin: Migration = (raw) => migrateUseViewedCarToDriverTarget(raw).migrated;

/** Camera Controls, under both its UUIDs. */
const CAMERA_CONTROLS: UsageActionDescriptor = Object.freeze({
  ...keyedWithDial(CameraControlsSettings, "camera-focus"),
  migrate: migrateCameraControls,
});

/**
 * Every registered action's descriptor, by action key (`usageKeyOf(uuid)`).
 * The Stream Deck-only Switch Profile is here too: a key absent from a host's
 * registrations is simply never looked up there.
 */
const CATALOG = {
  "ai-spotter-controls": keyed(AiSpotterControlsSettings, "ai-spotter-controls"),
  "audio-controls": keyedWithDial(AudioControlsSettings, "audio-controls"),
  "black-box-selector": keyedWithDial(BlackBoxSelectorSettings, "black-box-selector"),
  "camera-focus": CAMERA_CONTROLS,
  // The legacy Camera Cycle UUID builds Camera Controls (#1806).
  "camera-cycle": CAMERA_CONTROLS,
  "camera-editor-adjustments": keyedWithDial(CameraEditorAdjustmentsSettings, "camera-editor-adjustments"),
  "camera-editor-controls": keyed(CameraEditorControlsSettings, "camera-editor-controls"),
  "car-control": keyed(CarControlSettings, "car-control"),
  chat: keyed(ChatSettings, "chat"),
  "cockpit-misc": keyedWithDial(CockpitMiscSettings, "cockpit-misc"),
  "force-feedback": keyedWithDial(ForceFeedbackSettings, "force-feedback"),
  // One comms entry serves both surfaces (#759), so the dial's own mode field is named here.
  "fuel-service": Object.freeze({
    settings: FuelServiceSettings,
    mode: commsMode("fuel-service"),
    dialMode: "dial.mode",
  }),
  "look-direction": keyed(LookDirectionSettings, "look-direction"),
  "media-capture": keyed(MediaCaptureSettings, "media-capture"),
  // No comms entry: Pit Crew drives the plugin's own audio, never iRacing.
  "pit-crew": Object.freeze({ settings: PitCrewSettings, mode: "mode" }),
  "pit-quick-actions": keyed(PitQuickActionsSettings, "pit-quick-actions"),
  "race-admin": Object.freeze({ ...keyed(RaceAdminSettings, "race-admin"), migrate: migrateRaceAdmin }),
  "replay-control": keyedWithDial(ReplayControlSettings, "replay-control"),
  // The dial's comms entry names a control-less `dial.rotation`: the dial has no mode field.
  "replay-markers": keyedWithModelessDial(ReplayMarkersSettings, "replay-markers"),
  "replay-navigation": keyed(ReplayNavigationSettings, "replay-navigation"),
  "replay-speed": keyed(ReplaySpeedSettings, "replay-speed"),
  "replay-transport": keyed(ReplayTransportSettings, "replay-transport"),
  // No comms entry: a display-only action.
  "session-info": Object.freeze({ settings: SessionInfoSettings, mode: "mode" }),
  "setup-aero": keyedWithDial(SetupAeroSettings, "setup-aero"),
  "setup-brakes": keyedWithDial(SetupBrakesSettings, "setup-brakes"),
  "setup-chassis": keyedWithDial(SetupChassisSettings, "setup-chassis"),
  "setup-engine": keyedWithDial(SetupEngineSettings, "setup-engine"),
  "setup-fuel": keyedWithDial(SetupFuelSettings, "setup-fuel"),
  "setup-hybrid": keyedWithDial(SetupHybridSettings, "setup-hybrid"),
  "setup-traction": keyedWithDial(SetupTractionSettings, "setup-traction"),
  // The dial's comms entry names a control-less `dial.rotation`: the dial has no mode field.
  "splits-delta-cycle": keyedWithModelessDial(SplitsDeltaCycleSettings, "splits-delta-cycle"),
  // No mode: a key holds one profile name, which is free text and never reported.
  "switch-profile": Object.freeze({ settings: SwitchProfileSettings }),
  "telemetry-control": keyed(TelemetryControlSettings, "telemetry-control"),
  // No mode: a key holds one template.
  "telemetry-display": Object.freeze({ settings: TelemetryDisplaySettings }),
  "tire-service": keyed(TireServiceSettings, "tire-service"),
  "toggle-ui-elements": keyed(ToggleUiElementsSettings, "toggle-ui-elements"),
  "view-adjustment": keyedWithDial(ViewAdjustmentSettings, "view-adjustment"),
} as const satisfies Record<string, UsageActionDescriptor>;

/** Every action key the catalog has a descriptor for: a literal union, so a misspelt key fails to compile. */
export type UsageCatalogKey = keyof typeof CATALOG;

/** The catalog, frozen, descriptors included. */
export const USAGE_CATALOG: Readonly<Record<UsageCatalogKey, UsageActionDescriptor>> = Object.freeze(CATALOG);

/** The descriptor of the action key `key`, for a registration: `usage: usageDescriptor("fuel-service")`. */
export function usageDescriptor(key: UsageCatalogKey): UsageActionDescriptor {
  return USAGE_CATALOG[key];
}

/** Whether `key` is an action key of the catalog: an own key, never an inherited name. */
export function isUsageCatalogKey(key: string): key is UsageCatalogKey {
  return Object.hasOwn(USAGE_CATALOG, key);
}

/** The descriptor of the action registered under `uuid`, or `undefined` for an unknown one. */
export function usageDescriptorFor(uuid: string): UsageActionDescriptor | undefined {
  const key = usageKeyOf(uuid);

  return isUsageCatalogKey(key) ? USAGE_CATALOG[key] : undefined;
}
