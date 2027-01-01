// Camera group helpers - window.irdCameraGroups for the Cycle Camera grids (issue #1653)
import { installCameraGroupHelpers } from "./camera-groups-install.js";
// Digits-only text field - the filter behind window.irdDigitsOnly (issue #1353)
import { installDigitsOnlyField } from "./digits-only-field.js";
// Effective settings - the listener behind window.irdEffectiveSettings (issue #1864)
import { installEffectiveSettings } from "./effective-settings.js";
// External links - reroute external http(s) PI link clicks to the OS default browser
import { installExternalLinkHandler } from "./external-links.js";
// Hide moved options - the helper behind window.irdHideMovedOptions (issue #1806)
import { installHideMovedOptions } from "./hide-moved-options.js";
// Keep one checked - the guard behind window.irdKeepOneChecked (issue #1316)
import { installKeepOneChecked } from "./keep-one-checked.js";
// Shared page poller - single per-page interval behind window.irdPoll (issue #903)
import { installSharedPoller } from "./poller.js";
// Controller resolution - window.irdResolveController for the dial PIs (#1329, from the bundle since #1813)
import { installResolveController } from "./sdpi-client.js";

/**
 * Property Inspector Components for iRaceDeck Stream Deck plugins
 *
 * This module provides custom UI components for use in Property Inspector HTML files.
 * Include the built pi-components.js in your PI HTML:
 *
 * ```html
 * <script src="sdpi-components.js"></script>
 * <script src="pi-components.js"></script>
 * ```
 */

// Autocomplete Input - text input with dropdown suggestions
export { AutocompleteInput } from "./autocomplete-input.js";

// Audio Device Select - global audio output device dropdown populated from a device-list global
export { AudioDeviceSelect } from "./audio-device-select.js";

// Audio Test - button that bumps a hidden per-action timestamp to trigger preview playback
export { AudioTest } from "./audio-test.js";

// Enable Feature - one-press, state-driven opt-in on the Getting Started page (#1061)
export { EnableFeature } from "./enable-feature.js";

// Voice Select - global Race Engineer voice dropdown populated from a voices-list global
export { VoiceSelect } from "./voice-select.js";

// Name Select - global Race Engineer driver-name dropdown populated from a names-list global
export { NameSelect } from "./name-select.js";

// Camera Group Select - Camera Controls' Change Camera picker over the camera catalog (#1653)
export { CameraGroupSelect } from "./camera-group-select.js";

// Camera Catalog List - the settings window's Camera Groups card with a Remove per name (#1653)
export { CameraCatalogList } from "./camera-catalog-list.js";

// Color Picker - custom color picker with "not set" state and inline hex display
export { ColorPicker } from "./color-picker.js";

// Range Input - slider with synced number input for numeric settings
export { RangeInput } from "./range-input.js";

// Key Binding Input - click-to-record keyboard shortcut input
export {
  KeyBindingInput,
  formatKeyBinding,
  parseKeyBinding,
  parseSimpleDefault,
  type KeyBindingValue,
} from "./key-binding-input.js";

// Warnings Banner - global PI warning banner driven by the _warnings global setting
export { WarningsBanner } from "./warnings.js";

// Deprecation Notice - names what replaces a deprecated action or Mode, injected after the warnings strip (#1813)
export { DeprecationNotice } from "./deprecation-notice.js";

// Binding Status - per-mode communication / binding status line under the Mode selector
export { BindingStatus } from "./binding-status.js";

// Black Box Caveat - explains when "Show black box" can't work with the current bindings
export { BlackBoxCaveat } from "./black-box-caveat.js";

// Profile Switch - button that asks the plugin to switch to a bundled Stream Deck profile
export { ProfileSwitch } from "./profile-switch.js";

// Profile Select - dropdown of bundled profiles available for the action's device
export { ProfileSelect } from "./profile-select.js";

// Open Settings - button that asks the plugin to open the dedicated settings window (#992)
export { OpenSettings } from "./open-settings.js";

// Open Folder - button that asks the plugin to reveal the settings file in Explorer (#993)
export { OpenFolder } from "./open-folder.js";

// Race Engineer voice packs (issue #1034)
export { VoicePackList } from "./voice-pack-list.js";
export { VoicePackRefresh } from "./voice-pack-refresh.js";

// Downloadable Race Engineer voice packs — catalog, install progress, and the
// packs-folder shortcut (issue #1100)
export { VoicePackCatalog } from "./voice-pack-catalog.js";
export { OpenVoicePacksFolder } from "./open-voice-packs-folder.js";

// Capture CPU profile - the Diagnostics tab's capture button, its status line and the profiles folder (#1338)
export { CaptureCpuProfile, CpuProfileStatus, OpenProfilesFolder } from "./cpu-profile-capture.js";

// Open Track Data Folder - the Diagnostics tab's shortcut to the learned per-track data folder (#1112)
export { OpenTrackDataFolder } from "./open-track-data-folder.js";

// Update Notice - upstream "a newer version exists" banner for the settings window (#1016)
export { UPDATE_AVAILABLE_EVENT, UpdateNotice } from "./update-notice.js";

// Deck Device Select - settings-window picker for which Stream Deck a profile switch targets (#992)
export { DeckDeviceSelect } from "./deck-device-select.js";
export { DevBaseUrl } from "./dev-base-url.js";

// Profile Variants - hides the profile rows the chosen deck has no variant of (#1457)
export { ProfileVariants } from "./profile-variants.js";

// Label Width - widens the sdpi-item label column inside it (settings window Profiles pane)
export { LabelWidth } from "./label-width.js";

// Auto Switch Note - orange note while automatic profile switching is off but a row names a profile (#1111)
export { AutoSwitchNote } from "./auto-switch-note.js";

// Auto Switch Decks - which decks the automatic profile switch may switch (#1969)
export { AutoSwitchDecks } from "./auto-switch-decks.js";

// Callout Count - the "N of M on" count in each Race Engineer Callouts section summary (#1700)
export { CalloutCount } from "./callout-count.js";

// Callout Test Mode Note - orange note while the Race Engineer's test mode plays every call (#2200)
export { CalloutTestModeNote } from "./callout-test-mode-note.js";

// Usage data - the General tab's Usage data card body and the one-time ask above the panes (#1814)
export { UsageData } from "./usage-data.js";
export { UsageAsk } from "./usage-ask.js";

// Shared Poller - one per-page polling interval with page-lifecycle cleanup
export { createSharedPoller, installSharedPoller, POLL_INTERVAL_MS } from "./poller.js";

// Side effect on bundle load: reroute external PI links to the default browser (issue #243).
installExternalLinkHandler();

// Digits-only text field - keeps an sdpi-textfield's shown and stored value to digits (issue #1353)
export { installDigitsOnlyField, restrictToDigits } from "./digits-only-field.js";

// Side effect on bundle load: expose window.irdPoll — the shared per-page poller
// that inline PI scripts register their sdpi polling fallbacks on (issue #903).
installSharedPoller();

// Controller resolution - getConnectionInfo and the Encoder/Knob/Keypad rule (#1329, #1813)
export { classifyController, getConnectionInfo, installResolveController, resolveController } from "./sdpi-client.js";

// Side effect on bundle load: expose window.irdResolveController — the surface
// lookup every dial PI's inline script calls before switching views. It lived
// in dial-controller.ejs until #1813, which moved it here so the deprecation
// banner on every PI shares the one rule (#1329).
installResolveController();

// Side effect on bundle load: expose window.irdDigitsOnly — the digits-only
// filter inline PI scripts put on a car-number text field (issue #1353).
installDigitsOnlyField();

// Keep one checked - a group of sdpi-checkboxes that never loses its last tick (issue #1316)
export { installKeepOneChecked, isTicked, keepOneChecked } from "./keep-one-checked.js";

// Side effect on bundle load: expose window.irdKeepOneChecked — the guard
// inline PI scripts put on a checkbox grid that must keep one box ticked
// (Replay Control's dial Speeds, issue #1316).
installKeepOneChecked();

// Hide moved options - a select's options marked data-moved-to stay only for the key that stores one (issue #1806)
export { effectiveValue, hideMovedOptions, installHideMovedOptions, MOVED_ATTRIBUTE } from "./hide-moved-options.js";

// Side effect on bundle load: expose window.irdHideMovedOptions — the helper
// inline PI scripts put on a select whose modes moved to another action
// (Camera Controls' car picks, moved to Replay Control, issue #1806).
installHideMovedOptions();

// Effective settings - the values an action actually uses, as its plugin answers and pushes them (issue #1864)
export { installEffectiveSettings, listenForEffectiveSettings } from "./effective-settings.js";

// Side effect on bundle load: expose window.irdEffectiveSettings — the listener
// a PI's inline script asks the plugin through for the values its action uses
// where they can differ from the stored settings (a dial's remembered Mode).
installEffectiveSettings();

// Camera group helpers - the view rules behind camera-focus.ejs' Cycle Camera grids (issue #1653)
export { installCameraGroupHelpers } from "./camera-groups-install.js";

// Side effect on bundle load: expose window.irdCameraGroups — the catalog view
// helpers the Camera Controls PI's inline script builds its Remembered groups
// section from (issue #1653).
installCameraGroupHelpers();
