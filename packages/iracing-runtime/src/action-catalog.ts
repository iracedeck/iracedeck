import type { ActionCatalog } from "@iracedeck/plugin-runtime";

import {
  BINDING_SETTING_KEYS,
  CAMERA_EDITOR_SWAPPED_BINDING_DEFAULTS,
  CAR_CYCLE_BINDING_DEFAULTS,
  MEDIA_CAPTURE_UNREADABLE_BINDING_DEFAULTS,
  migrateLfeIntensityBindingKeys,
  setReplayBusyIndicatorLogger,
  SETUP_CHASSIS_BINDING_KEY_RENAMES,
  SHARED_ACTIONS,
} from "./actions.js";

export const iracingActions: ActionCatalog = {
  registrations: SHARED_ACTIONS,
  bindingSettingKeys: BINDING_SETTING_KEYS,
  bindingMigrations: {
    // The pre-#953 spring keys: Left/Right became LR/RR.
    renames: SETUP_CHASSIS_BINDING_KEY_RENAMES,
    // The camera editor's increase and decrease (#2192); a pair the user changed is left alone.
    swappedDefaults: CAMERA_EDITOR_SWAPPED_BINDING_DEFAULTS,
    unreadableDefaults: MEDIA_CAPTURE_UNREADABLE_BINDING_DEFAULTS,
    // iRacing's Next / Previous Car (#1277): Cycle by Track Order taps them, and
    // before that nothing but a Replay Control panel ever wrote them.
    seeds: CAR_CYCLE_BINDING_DEFAULTS,
  },
  // The Force Feedback LFE "intensity" modes were retired as duplicates of
  // Wheel/BassShaker LFE (#848): iRacing has one control pair per LFE device,
  // labeled differently across its settings pages. A configured key is never
  // overwritten.
  migrateRetiredBindings: migrateLfeIntensityBindingKeys,
  // The replay busy indicator (#1437) has no registration entry point of its
  // own; its lines (a look started or ended, a spinner stopped at its ceiling)
  // go to a scope set here, once, before the replay actions are constructed (#1467).
  beforeRegister: (createLogger) => setReplayBusyIndicatorLogger(createLogger("ReplayBusy")),
};
