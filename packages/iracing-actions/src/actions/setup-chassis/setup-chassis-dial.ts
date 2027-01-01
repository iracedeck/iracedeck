/**
 * Setup Chassis's dial (#800): turning adjusts one chassis value, and a gesture
 * can open the Pit Stop black box or switch between the two rear springs (#953),
 * which it carries out itself. The rest is every setup action's
 * (`setup-dial-surface.ts`).
 */
import type { IDeckActionContext, SettingsWriter } from "@iracedeck/deck-core";
import z from "zod";

import { dialAppearanceFields } from "../../shared/dial-box.js";
import { dialPatchUpdate } from "../../shared/dial-persist.js";
import { type DialGestures, gestureSlots } from "../../shared/dial-surface-base.js";
import {
  type SetupDialContext,
  type SetupDialDefinition,
  type SetupDialHost,
  type SetupDialMode,
  SetupDialSurface,
} from "../../shared/setup-dial-surface.js";
import {
  SETUP_CHASSIS_ADJUSTMENTS,
  SETUP_CHASSIS_DIAL_COMMANDS,
  SETUP_CHASSIS_DIAL_MODES,
} from "./setup-chassis-modes.js";

export type SetupChassisDialSetting = (typeof SETUP_CHASSIS_DIAL_MODES)[number];

/**
 * Gesture slots (#953), all `none` by default:
 * - `show-pit-stop-black-box` opens the Pit Stop black box, the screen the
 *   pending spring and shock values are on (the #818 sequence).
 * - `toggle-spring-side` turns the other rear spring from now on (LR from any
 *   other value) and stores that, so one dial covers both; the lit side arrow
 *   shows which one is active.
 */
const GESTURE_ACTIONS = ["show-pit-stop-black-box", "toggle-spring-side", "none"] as const;

/**
 * Dial-surface settings, stored under the `dial` root key of the action settings.
 * All fields default, so a keypad-only instance (or a fresh dial) parses `{}` to a
 * full object.
 */
export const DialSettings = z
  .object({
    setting: z.enum(SETUP_CHASSIS_DIAL_MODES).default("differential-preload"),
    // `.catch("none")` on every gesture slot: a value from a newer version
    // must degrade to none instead of resetting the whole dial.
    pressAction: z.enum(GESTURE_ACTIONS).default("none").catch("none"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none").catch("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none").catch("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none").catch("none"),
    /**
     * Units for the spring offset readout: `auto` follows the sim's
     * DisplayUnits; metric/imperial force it (#953). `.catch` so a value from
     * a newer version degrades to auto instead of resetting the whole dial.
     */
    units: z.enum(["auto", "metric", "imperial"]).default("auto").catch("auto"),
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

const DIAL_MODES: Readonly<Record<SetupChassisDialSetting, SetupDialMode>> = {
  "differential-preload": { abbr: "PRELD", color: "#3498db", label: "Diff Preload" },
  "differential-entry": { abbr: "D-IN", color: "#3498db", label: "Diff Entry" },
  "differential-middle": { abbr: "D-MID", color: "#3498db", label: "Diff Middle" },
  "differential-exit": { abbr: "D-OUT", color: "#3498db", label: "Diff Exit" },
  "front-arb": { abbr: "FARB", color: "#e67e22", label: "Front ARB" },
  "rear-arb": { abbr: "RARB", color: "#e67e22", label: "Rear ARB" },
  "lr-spring": { abbr: "LR SPR", color: "#2ecc71", label: "LR Spring", side: "left" },
  "rr-spring": { abbr: "RR SPR", color: "#2ecc71", label: "RR Spring", side: "right" },
  "lf-shock": { abbr: "LF", color: "#9b59b6", label: "LF Shock" },
  "rf-shock": { abbr: "RF", color: "#9b59b6", label: "RF Shock" },
  "lr-shock": { abbr: "LR", color: "#9b59b6", label: "LR Shock" },
  "rr-shock": { abbr: "RR", color: "#9b59b6", label: "RR Shock" },
  "power-steering": { abbr: "PWR", color: "#f39c12", label: "Power Steering" },
};

/**
 * @internal Exported for testing
 *
 * The spring `toggle-spring-side` switches to. The one definition, read by the
 * gesture and by its hold preview (#1120), so the screen can never promise a side
 * the release does not select.
 */
export function nextSpringSide(setting: string): SetupChassisDialSetting {
  return setting === "lr-spring" ? "rr-spring" : "lr-spring";
}

export const SETUP_CHASSIS_DIAL: SetupDialDefinition = {
  name: "Setup chassis",
  nameCard: { line2: "CHASSIS", backgroundColor: "#3a1a2a" },
  adjustments: SETUP_CHASSIS_ADJUSTMENTS,
  commands: SETUP_CHASSIS_DIAL_COMMANDS,
  modes: DIAL_MODES,
  gestures: {
    // No preview: which black box is open is never reported (`black-box.ts`).
    "show-pit-stop-black-box": { label: "Show Pit Stop Box" },
    "toggle-spring-side": {
      label: "Switch LR/RR",
      outcome: (_ird, setting) => {
        const next = nextSpringSide(setting);

        return { text: DIAL_MODES[next].abbr, setting: next };
      },
    },
  },
  identityLabelScale: 0.22,
};

export interface SetupChassisDialHost extends SetupDialHost {
  showPitStopBox(): Promise<void>;
}

export class SetupChassisDialSurface extends SetupDialSurface<DialSettings> {
  constructor(
    its: SetupDialDefinition,
    protected override readonly host: SetupChassisDialHost,
  ) {
    super(its, host);
  }

  /**
   * An EXISTING context keeps its `dial` (rule 10): settings changes only flow in
   * through `willAppear` / `didReceiveSettings`. An input event must not refresh
   * it: hosts with per-context settings caches can deliver stale settings there,
   * which would silently undo the `toggle-spring-side` gesture's write (#953).
   */
  protected override refreshContext(ctx: SetupDialContext<DialSettings>, action: IDeckActionContext): void {
    ctx.action = action;
  }

  /** From the context for the same reason, so a release and a touch read the stored gestures. */
  protected override dialGestures({ dial }: SetupDialContext<DialSettings>): DialGestures {
    return gestureSlots(dial);
  }

  protected override async runGesture(
    ctx: SetupDialContext<DialSettings>,
    gesture: string,
    write: SettingsWriter,
  ): Promise<void> {
    if (gesture === "show-pit-stop-black-box") await this.host.showPitStopBox();
    else if (gesture === "toggle-spring-side") await this.switchSpring(ctx, write);
  }

  private async switchSpring(ctx: SetupDialContext<DialSettings>, write: SettingsWriter): Promise<void> {
    const from = ctx.dial.setting;
    const to = nextSpringSide(from);

    this.host.logger.debug(`${from} -> ${to}`);
    // Flipped before the write is awaited, so that a second press while it is in
    // flight flips back rather than repeating this one (#957). The write goes
    // onto the newest settings (#1929), and the dial is drawn from those.
    ctx.dial = { ...ctx.dial, setting: to };
    await write(dialPatchUpdate({ setting: { from, to, accepts: SETUP_CHASSIS_DIAL_MODES } }));
    await this.applyTriggerDescription(ctx);
  }
}
