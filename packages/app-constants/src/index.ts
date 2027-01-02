// Changelog notification policy (issues #742, #1061)
export {
  CHANGELOG_NOTIFICATION_POLICIES,
  type ChangelogNotificationPolicy,
  DEFAULT_CHANGELOG_NOTIFICATION_POLICY,
} from "./changelog-policy.js";

// CPU profile capture status key (issue #1338)
export { PROFILE_CAPTURE_STATUS_KEY } from "./cpu-profile-capture-constants.js";

// The deprecation registry and its matcher, read by the key/dial funnel and the PI banner (issue #1813)
export {
  type DeprecatedCondition,
  type DeprecatedSetting,
  type Deprecation,
  DEPRECATIONS,
  type DeprecationReplacement,
  matchDeprecations,
} from "./deprecations.js";

// Display units and the conversions between them and the internal metric units (issue #1662)
export {
  celsiusToFahrenheit,
  formatFuelIn,
  FUEL_UNIT_IMPERIAL,
  FUEL_UNIT_METRIC,
  fuelFromUnitSystem,
  fuelToUnitSystem,
  fuelUnitSuffixFor,
  GALLONS_TO_LITERS,
  gallonsToLiters,
  LITERS_TO_GALLONS,
  litersToGallons,
  type UnitSystem,
  smallLengthToUnitSystem,
} from "./display-units.js";

// The effective-settings messages between an action and its Property Inspector (issue #1864)
export {
  EFFECTIVE_SETTINGS_EVENT,
  EFFECTIVE_SETTINGS_REQUEST_EVENT,
  EFFECTIVE_SETTINGS_VERSION,
  type EffectiveSettingsMessage,
  type EffectiveSettingsRequest,
  isEffectiveSettingsRequest,
  isPlainJsonObject,
  parseEffectiveSettingsMessage,
} from "./effective-settings.js";

// Focus iRacing Window mode (issue #977)
export {
  DEFAULT_FOCUS_IRACING_MODE,
  FOCUS_IRACING_MODES,
  type FocusIRacingMode,
  parseFocusIRacingMode,
} from "./focus-iracing-mode.js";

// The key map and default-binding parser the PI and the plugin share (issue #1277)
export {
  type DefaultKeyBinding,
  defaultBindingStoredValue,
  isValidKey,
  KEY_CODE_MAP,
  keyForCode,
  keyToCode,
  type Modifier,
  MODIFIER_ALIASES,
  MODIFIERS,
  parseDefaultKeyBinding,
} from "./key-binding-defaults.js";

// The camera catalog's published view, the standard camera groups (issue #1653) and the rule for removing many names (issue #1987)
export {
  CAMERA_CATALOG_KEY,
  CAMERA_GROUP_UNSEEN_DAYS,
  type CameraCatalogView,
  type CameraCatalogViewCurrent,
  type CameraCatalogViewGroup,
  type CameraCatalogViewTrack,
  cameraGroupCutoff,
  type CameraGroupUnseenDays,
  DEFAULT_CAMERA_GROUP_UNSEEN_DAYS,
  isCameraGroupUnseenSince,
  STANDARD_CAMERA_GROUP_OPTIONS,
  type StandardCameraGroupOption,
  type StandardCameraGroupSection,
} from "./camera-catalog.js";
export { foldCameraGroupName, isNameWithLostLetters, normalizeCameraGroupName } from "./camera-group-name.js";

// Where a host's own plugin log lives, for the adapter contract and the watchdog (issues #1349, #1367)
export type { LogLocation } from "./log-location.js";

// Property Inspector warning banner key and record shape (issues #610, #1014, #1366)
export { PI_WARNING_LEVELS, PI_WARNINGS_KEY, type PiWarning, type PiWarningLevel } from "./pi-warnings-constants.js";

// Press sounds (issue #269)
export { DEFAULT_PRESS_SOUND_MODE, PRESS_SOUND_KEY, PRESS_SOUND_MODES, type PressSoundMode } from "./press-sound.js";

// Race Engineer test mode (issue #2200)
export { RACE_ENGINEER_CALLOUT_TEST_MODE_KEY } from "./callout-test-mode.js";

// Automatic profile switching by session kind (issue #1111)
export {
  PROFILE_AUTO_SWITCH_ENABLED_KEY,
  PROFILE_AUTO_SWITCH_EXCLUDED_DECKS_KEY,
  PROFILE_FOR_SESSION_KIND_KEYS,
  PROFILE_SWITCH_SESSION_KIND_LABELS,
  PROFILE_SWITCH_SESSION_KINDS,
  type ProfileAutoSwitchExcludedDeck,
  type ProfileSwitchSessionKind,
} from "./profile-auto-switch.js";

// Incident marker levels (issue #1854)
export {
  DEFAULT_REPLAY_INCIDENT_MARKER_LEVEL,
  REPLAY_INCIDENT_MARKER_LEVELS,
  type ReplayIncidentMarkerLevel,
} from "./replay-incident-markers.js";

// Replay jump playback modes (issue #1276)
export {
  DEFAULT_REPLAY_JUMP_PLAYBACK,
  parseReplayJumpPlayback,
  REPLAY_JUMP_PLAYBACK_MODES,
  type ReplayJumpPlayback,
} from "./replay-jump-playback.js";

// What a jump to a replay marker shows (issue #2023)
export {
  DEFAULT_REPLAY_MARKER_VIEW,
  parseReplayMarkerView,
  REPLAY_MARKER_VIEWS,
  type ReplayMarkerView,
} from "./replay-marker-view.js";

// Settings-window page name and warning ids (issues #992, #1005)
export {
  SETTINGS_WINDOW_HTML,
  SETTINGS_WINDOW_OPEN_WARNING_ID,
  SETTINGS_WINDOW_SERVER_WARNING_ID,
} from "./settings-window-ids.js";

// Mouse to Sim pointer target (issue #1029)
export {
  DEFAULT_POINTER_ANCHOR_X,
  DEFAULT_POINTER_ANCHOR_Y,
  DEFAULT_POINTER_OFFSET_X,
  DEFAULT_POINTER_OFFSET_Y,
  POINTER_ANCHOR_X_FRACTIONS,
  POINTER_ANCHOR_Y_FRACTIONS,
  POINTER_ANCHORS_X,
  POINTER_ANCHORS_Y,
  POINTER_OFFSET_LIMIT,
  type PointerAnchorX,
  type PointerAnchorY,
  resolveSimPointerTarget,
  type SimPointerTarget,
  type SimPointerTargetConfig,
} from "./sim-pointer-target.js";

// Opt-in usage data (#1814)
export {
  PRIVACY_PANE,
  USAGE_DATA_ASKED_VERSION_KEY,
  USAGE_DATA_COMMANDS,
  USAGE_DATA_CONSENT_SCOPE_KEY,
  USAGE_DATA_OPT_OUT_PENDING_KEY,
  USAGE_DATA_ENABLED_KEY,
  type UsageDataPreview,
  type UsageDataState,
  type UsageDataAdditionNotice,
  type UsageDataStatus,
  USAGE_PREVIEW_PATH,
} from "./usage-data.js";

// Voice-pack catalog location and its development override key (issue #1100)
export {
  RELEASE_DOWNLOAD_BASE,
  VOICE_PACK_CATALOG_DEFAULT_BASE,
  VOICE_PACK_CATALOG_FILENAME,
  VOICE_PACK_DEV_BASE_URL_KEY,
} from "./voice-pack-catalog-location.js";

// Voice-pack setting keys and the managed pack id (issue #1034)
export { ENSURED_VOICE_PACK_ID, VOICE_LABELS_KEY, VOICE_PACK_STATUS_KEY, VOICE_PACKS_KEY } from "./voice-pack-keys.js";

// Voice-pack status payload (issue #1034)
export {
  emptyVoicePackStatus,
  VOICE_PACK_INSTALL_PHASES,
  VOICE_PACK_OFFER_VERDICTS,
  type VoicePackCatalogState,
  type VoicePackInstallPhase,
  type VoicePackInstallState,
  type VoicePackOffer,
  type VoicePackOfferVerdict,
  type VoicePackStatus,
} from "./voice-pack-status.js";

// How fast a replay plays: its text and the stored setting (issue #714)
export { formatPlaybackSpeed, parsePlaybackSpeed } from "./playback-speed.js";

// The Your Name entries that are nobody's first name (issue #2181)
export { GENERIC_DRIVER_NAMES, isGenericDriverName } from "./generic-driver-names.js";

// Race flags, the wind and the session clock as a key shows them (issue #2142)
export { RACE_FLAG_LOOKS, type RaceFlag, type RaceFlagLook } from "./race-flags.js";
export { formatSessionClock } from "./session-clock.js";
export {
  compassPoint,
  convertWindSpeed,
  formatWindSpeed,
  isCalmWind,
  normalizeDegrees,
  relativeWindAngle,
  type WindSpeedUnit,
} from "./wind.js";

// What a template shows for a single value (issue #2147)
export {
  formatChangeText,
  formatChoiceText,
  formatFixedText,
  formatFlagText,
  formatGearText,
  formatLapTimeText,
  formatNumberText,
} from "./value-text.js";
