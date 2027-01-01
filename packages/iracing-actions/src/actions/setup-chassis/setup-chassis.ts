import { CommonSettings, isSimHubReachable, type SettingsMigration } from "@iracedeck/deck-core";
import differentialEntryDecreaseIconSvg from "@iracedeck/icons/setup-chassis/differential-entry-decrease.svg";
import differentialEntryIncreaseIconSvg from "@iracedeck/icons/setup-chassis/differential-entry-increase.svg";
import differentialExitDecreaseIconSvg from "@iracedeck/icons/setup-chassis/differential-exit-decrease.svg";
import differentialExitIncreaseIconSvg from "@iracedeck/icons/setup-chassis/differential-exit-increase.svg";
import differentialMiddleDecreaseIconSvg from "@iracedeck/icons/setup-chassis/differential-middle-decrease.svg";
import differentialMiddleIncreaseIconSvg from "@iracedeck/icons/setup-chassis/differential-middle-increase.svg";
import differentialPreloadDecreaseIconSvg from "@iracedeck/icons/setup-chassis/differential-preload-decrease.svg";
import differentialPreloadIncreaseIconSvg from "@iracedeck/icons/setup-chassis/differential-preload-increase.svg";
import frontArbDecreaseIconSvg from "@iracedeck/icons/setup-chassis/front-arb-decrease.svg";
import frontArbIncreaseIconSvg from "@iracedeck/icons/setup-chassis/front-arb-increase.svg";
import lfShockDecreaseIconSvg from "@iracedeck/icons/setup-chassis/lf-shock-decrease.svg";
import lfShockIncreaseIconSvg from "@iracedeck/icons/setup-chassis/lf-shock-increase.svg";
import lrShockDecreaseIconSvg from "@iracedeck/icons/setup-chassis/lr-shock-decrease.svg";
import lrShockIncreaseIconSvg from "@iracedeck/icons/setup-chassis/lr-shock-increase.svg";
import lrSpringDecreaseIconSvg from "@iracedeck/icons/setup-chassis/lr-spring-decrease.svg";
import lrSpringIncreaseIconSvg from "@iracedeck/icons/setup-chassis/lr-spring-increase.svg";
import powerSteeringDecreaseIconSvg from "@iracedeck/icons/setup-chassis/power-steering-decrease.svg";
import powerSteeringIncreaseIconSvg from "@iracedeck/icons/setup-chassis/power-steering-increase.svg";
import rearArbDecreaseIconSvg from "@iracedeck/icons/setup-chassis/rear-arb-decrease.svg";
import rearArbIncreaseIconSvg from "@iracedeck/icons/setup-chassis/rear-arb-increase.svg";
import rfShockDecreaseIconSvg from "@iracedeck/icons/setup-chassis/rf-shock-decrease.svg";
import rfShockIncreaseIconSvg from "@iracedeck/icons/setup-chassis/rf-shock-increase.svg";
import rrShockDecreaseIconSvg from "@iracedeck/icons/setup-chassis/rr-shock-decrease.svg";
import rrShockIncreaseIconSvg from "@iracedeck/icons/setup-chassis/rr-shock-increase.svg";
import rrSpringDecreaseIconSvg from "@iracedeck/icons/setup-chassis/rr-spring-decrease.svg";
import rrSpringIncreaseIconSvg from "@iracedeck/icons/setup-chassis/rr-spring-increase.svg";
import type { ILogger } from "@iracedeck/logger";
import z from "zod";

import { type BlackBoxId, showBlackBox } from "../../shared/black-box.js";
import { parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { SetupAction, type SetupActionDefinition } from "../../shared/setup-action.js";
import type { SetupDialDefinition, SetupDialHost } from "../../shared/setup-dial-surface.js";
import { setupKeySettingsFields } from "../../shared/setup-key-view.js";
import { DialSettings, SETUP_CHASSIS_DIAL, SetupChassisDialSurface } from "./setup-chassis-dial.js";
import { SETUP_CHASSIS_ADJUSTMENTS, SETUP_CHASSIS_COMMANDS, SETUP_CHASSIS_MODES } from "./setup-chassis-modes.js";

/**
 * Flat icon lookup record keyed by "{setting}-{direction}".
 */
const SETUP_CHASSIS_ICONS: Record<string, string> = {
  "differential-preload-increase": differentialPreloadIncreaseIconSvg,
  "differential-preload-decrease": differentialPreloadDecreaseIconSvg,
  "differential-entry-increase": differentialEntryIncreaseIconSvg,
  "differential-entry-decrease": differentialEntryDecreaseIconSvg,
  "differential-middle-increase": differentialMiddleIncreaseIconSvg,
  "differential-middle-decrease": differentialMiddleDecreaseIconSvg,
  "differential-exit-increase": differentialExitIncreaseIconSvg,
  "differential-exit-decrease": differentialExitDecreaseIconSvg,
  "front-arb-increase": frontArbIncreaseIconSvg,
  "front-arb-decrease": frontArbDecreaseIconSvg,
  "rear-arb-increase": rearArbIncreaseIconSvg,
  "rear-arb-decrease": rearArbDecreaseIconSvg,
  "lr-spring-increase": lrSpringIncreaseIconSvg,
  "lr-spring-decrease": lrSpringDecreaseIconSvg,
  "rr-spring-increase": rrSpringIncreaseIconSvg,
  "rr-spring-decrease": rrSpringDecreaseIconSvg,
  "lf-shock-increase": lfShockIncreaseIconSvg,
  "lf-shock-decrease": lfShockDecreaseIconSvg,
  "rf-shock-increase": rfShockIncreaseIconSvg,
  "rf-shock-decrease": rfShockDecreaseIconSvg,
  "lr-shock-increase": lrShockIncreaseIconSvg,
  "lr-shock-decrease": lrShockDecreaseIconSvg,
  "rr-shock-increase": rrShockIncreaseIconSvg,
  "rr-shock-decrease": rrShockDecreaseIconSvg,
  "power-steering-increase": powerSteeringIncreaseIconSvg,
  "power-steering-decrease": powerSteeringDecreaseIconSvg,
};

/**
 * Title text for each setting + direction combination (format: "subLabel\nmainLabel")
 */
const SETUP_CHASSIS_TITLES: Record<string, string> = {
  "differential-preload-increase": "DIFF PRELOAD",
  "differential-preload-decrease": "DIFF PRELOAD",
  "differential-entry-increase": "DIFF ENTRY",
  "differential-entry-decrease": "DIFF ENTRY",
  "differential-middle-increase": "DIFF MIDDLE",
  "differential-middle-decrease": "DIFF MIDDLE",
  "differential-exit-increase": "DIFF EXIT",
  "differential-exit-decrease": "DIFF EXIT",
  "front-arb-increase": "FRONT ARB",
  "front-arb-decrease": "FRONT ARB",
  "rear-arb-increase": "REAR ARB",
  "rear-arb-decrease": "REAR ARB",
  "lr-spring-increase": "LR SPRING",
  "lr-spring-decrease": "LR SPRING",
  "rr-spring-increase": "RR SPRING",
  "rr-spring-decrease": "RR SPRING",
  "lf-shock-increase": "LF SHOCK",
  "lf-shock-decrease": "LF SHOCK",
  "rf-shock-increase": "RF SHOCK",
  "rf-shock-decrease": "RF SHOCK",
  "lr-shock-increase": "LR SHOCK",
  "lr-shock-decrease": "LR SHOCK",
  "rr-shock-increase": "RR SHOCK",
  "rr-shock-decrease": "RR SHOCK",
  "power-steering-increase": "PWR STEER",
  "power-steering-decrease": "PWR STEER",
};

/**
 * Pre-#953 → current global binding key renames. Every plugin passes this to
 * `migrateGlobalSettingsKeys` at startup so existing users' spring bindings
 * survive the Left/Right → LR/RR rename without reconfiguration.
 */
export const SETUP_CHASSIS_BINDING_KEY_RENAMES: Record<string, string> = {
  setupChassisLeftSpringIncrease: "setupChassisLrSpringIncrease",
  setupChassisLeftSpringDecrease: "setupChassisLrSpringDecrease",
  setupChassisRightSpringIncrease: "setupChassisRrSpringIncrease",
  setupChassisRightSpringDecrease: "setupChassisRrSpringDecrease",
};

/**
 * @internal Exported for the usage catalog (#1814)
 *
 * The schema a context's stored settings parse through; `usage-catalog.ts`
 * hands it to usage data, which reports its leaves by the type rule.
 */
export const SetupChassisSettings = CommonSettings.extend({
  setting: z.enum(SETUP_CHASSIS_MODES).default("differential-preload"),
  ...setupKeySettingsFields,
  /**
   * Show the black box the adjusted value lives in when the key is pressed
   * (#953, the Fuel Service #818 pattern) — In-Car Adjustments for the `dc*`
   * modes, Pit Stop Adjustments for the springs and shocks. NOT
   * z.coerce.boolean(): it maps the string "false" to true. `.catch` keeps a
   * malformed persisted value from failing the whole parse.
   */
  showBlackBox: z
    .union([z.boolean(), z.string()])
    .transform((v) => v === true || v === "true")
    .default(false)
    .catch(false),
  /**
   * Units for the spring offset display (#953): `auto` follows the sim's
   * DisplayUnits; metric/imperial force it. Applies to the spring Views and
   * paired key styles; other modes have unitless values.
   */
  units: z.enum(["auto", "metric", "imperial"]).default("auto").catch("auto"),
  // Dial-surface settings (#800), under the `dial` root so keypad and dial keys
  // can't collide. catch: dial garbage degrades to dial defaults instead of
  // failing the whole parse (which would reset a keypad instance).
  dial: DialSettings.catch(() => DialSettings.parse({})),
});

export type SetupChassisSettings = z.infer<typeof SetupChassisSettings>;

/** Pre-#953 spring sub-mode ids, persisted by older builds. */
const LEGACY_SPRING_IDS: Record<string, string> = {
  "left-spring": "lr-spring",
  "right-spring": "rr-spring",
};

/**
 * @internal Exported for testing
 *
 * Maps pre-#953 spring ids (`left-spring`/`right-spring`) to their renamed
 * `lr-spring`/`rr-spring` values in both the keypad `setting` and the nested
 * `dial.setting`. Returns the migrated object (written back through
 * {@link migrateLegacySpringIdsUpdate}, so the PI selects show the stored
 * value) or `null` when nothing is legacy.
 * Must run before Zod parsing — an unknown enum value would otherwise fail the
 * whole parse and reset the key to defaults.
 */
export function migrateLegacySpringIds(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const obj = raw as Record<string, unknown>;
  const mappedSetting = typeof obj.setting === "string" ? LEGACY_SPRING_IDS[obj.setting] : undefined;

  const dial = obj.dial;
  let mappedDialSetting: string | undefined;

  if (dial && typeof dial === "object" && !Array.isArray(dial)) {
    const dialSetting = (dial as Record<string, unknown>).setting;
    mappedDialSetting = typeof dialSetting === "string" ? LEGACY_SPRING_IDS[dialSetting] : undefined;
  }

  if (mappedSetting === undefined && mappedDialSetting === undefined) return null;

  const migrated: Record<string, unknown> = { ...obj };

  if (mappedSetting !== undefined) migrated.setting = mappedSetting;

  if (mappedDialSetting !== undefined) {
    migrated.dial = { ...(dial as Record<string, unknown>), setting: mappedDialSetting };
  }

  return migrated;
}

/**
 * @internal Exported for testing
 *
 * {@link migrateLegacySpringIds} in the `{ migrated, changed }` shape
 * `migrationUpdate` gates and applies (#1794). It reads only `setting` and
 * `dial.setting`, so a plugin write (the stamp, `keyStyle`, a seeded
 * `dial.setting`, which is always a current id) never changes its answer, and
 * it rewrites those two values without deleting any key.
 */
export const migrateLegacySpringIdsUpdate: SettingsMigration = (raw) => {
  const migrated = migrateLegacySpringIds(raw);

  if (migrated) return { migrated, changed: true };

  return { migrated: raw && typeof raw === "object" && !Array.isArray(raw) ? { ...raw } : {}, changed: false };
};

/**
 * Modes whose value lives in iRacing's F7 Pit Stop Adjustments box — the
 * pending pit-stop family (springs and shocks). Everything else on this action
 * is an immediate in-car (`dc*`) adjustment shown in the F8 In-Car box.
 */
const PIT_STOP_BOX_SETTINGS: ReadonlySet<string> = new Set([
  "lr-spring",
  "rr-spring",
  "lf-shock",
  "rf-shock",
  "lr-shock",
  "rr-shock",
  "view-lr-spring-offset",
  "view-rr-spring-offset",
]);

/**
 * @internal Exported for testing
 *
 * The black box a mode's value is displayed in, for the Show Black Box option.
 */
export function blackBoxForSetting(setting: string): BlackBoxId {
  return PIT_STOP_BOX_SETTINGS.has(setting) ? "pit-stop" : "in-car";
}

/** @internal Exported for testing */
export const SETUP_CHASSIS: SetupActionDefinition<SetupChassisSettings> = {
  // Legacy spring ids are mapped first, so pre-#953 settings keep their mode.
  parse: (raw, onDropped) =>
    parseKeepingValidFields(SetupChassisSettings, migrateLegacySpringIds(raw) ?? raw, onDropped),
  key: {
    adjustments: SETUP_CHASSIS_ADJUSTMENTS,
    commands: SETUP_CHASSIS_COMMANDS,
    icons: SETUP_CHASSIS_ICONS,
    titles: SETUP_CHASSIS_TITLES,
    colorSource: differentialPreloadIncreaseIconSvg,
  },
  dial: SETUP_CHASSIS_DIAL,
  migrate: migrateLegacySpringIdsUpdate,
};

export const SETUP_CHASSIS_UUID = "com.iracedeck.sd.core.setup-chassis" as const;

/**
 * Setup Chassis Action
 * Provides chassis-related in-car adjustments (differentials, anti-roll bars,
 * springs, shocks, power steering), and can show the black box the adjusted
 * value lives in. The black boxes are iRacing's own, so they stay keybindings.
 */
export class SetupChassis extends SetupAction<SetupChassisSettings> {
  constructor(logger?: ILogger) {
    super(SETUP_CHASSIS, logger);
  }

  /** Shows the box the value lives in BEFORE it changes, so the driver watches it tick (#953). */
  protected override async beforePress({ setting, showBlackBox: shows }: SetupChassisSettings): Promise<void> {
    if (shows) await this.showBox(blackBoxForSetting(setting));
  }

  protected override createDialSurface(its: SetupDialDefinition, host: SetupDialHost): SetupChassisDialSurface {
    return new SetupChassisDialSurface(its, { ...host, showPitStopBox: () => this.showBox("pit-stop") });
  }

  private async showBox(box: BlackBoxId): Promise<void> {
    await showBlackBox(box, {
      isConfigured: (key) => !this.isBindingMissing(key),
      isKeyboardBound: (key) => this.isBindingKeyboardBound(key),
      tapSequence: (keys, holdMs) => this.tapBindingSequence(keys, holdMs),
      tap: (key) => this.tapBinding(key),
      isSimHubReachable,
      logger: this.logger,
    });
  }
}
