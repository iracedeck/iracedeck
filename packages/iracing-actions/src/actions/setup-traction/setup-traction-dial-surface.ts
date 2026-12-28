/**
 * The dial surface of the Setup Traction action (issue #795) — the dual-surface
 * pattern established by Fuel Service (#759) and Setup Brakes (#775), ported
 * behind a host interface. Coexists with the keypad "paired adjust key styles"
 * feature (#810): key styles govern the keypad key rendering, this governs the
 * encoder surface — the two are orthogonal.
 *
 * This module is a self-contained leaf: it owns the `dial` settings schema, and
 * the owning action imports the schema + surface from here (so there is no
 * import cycle with the action's inline keypad settings). Its methods operate on
 * the `dial` sub-object (a {@link DialSettings}).
 *
 * Rotating adjusts one TC slot (TC1–TC4), as the keypad surface does; the dial's
 * own screen — the Stream Deck+ strip or the Stream Dock knob segment — shows the
 * slot's level in a color-coded "dash box". Pressing runs a configurable gesture
 * (default: toggle TC).
 *
 * The surface class takes the turns, presses and touches. What the screen shows
 * is {@link showDial} and how it is drawn {@link drawDial}: the action hands both
 * to `BaseAction`, which decides when (#714).
 */
import {
  createHoldPreview,
  type DeckTriggerDescription,
  type DialLook,
  getDualPressThresholdMs,
  type HoldPreview,
  type IDeckActionContext,
  NOOP_HOLD_PREVIEW,
  svgToDataUri,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { ModeCommands, SimIntent, SimState } from "@iracedeck/sim-contract";
import z from "zod";

import { type ToggleState, toggleStateFromLevel } from "../../icons/status-bar.js";
import { dialAppearanceFields, renderDialBox, resolveDialBoxColors } from "../../shared/dial-box.js";
import { renderDialNameIcon } from "../../shared/dial-name-icon.js";
import type { DialPendingPreview } from "../../shared/dial-preview.js";
import { classifyDialReleaseForHost } from "../../shared/dial-release.js";
import { type DialGestures, gestureSlots, ReleaseDialSurfaceBase } from "../../shared/dial-surface-base.js";
import { formatViewValue } from "../../shared/setup-view.js";
import {
  type AdjustDirection,
  SETUP_TRACTION_DIAL_COMMANDS,
  SLOT_STEPS,
  slotReading,
  TC_SLOTS,
  TC_TOGGLE,
  type TcSlot,
} from "./setup-traction-slots.js";

/**
 * The directional TC-slot adjustments the dial can drive. Mirrors the directional
 * subset of the keypad surface (View sub-modes and TC Toggle are omitted — the
 * dial display shows the live value; on/off doesn't map to a rotary).
 */
export const ROTATION_SETTINGS = TC_SLOTS;

/** Gesture slots. `toggle-tc` asks for what the keypad's TC Toggle asks for. */
export const GESTURE_ACTIONS = ["toggle-tc", "none"] as const;
export type GestureSlot = (typeof GESTURE_ACTIONS)[number];

/**
 * Dial-surface settings, stored under the `dial` root key of the action settings.
 * All fields default, so a keypad-only instance (or a fresh dial) parses `{}` to a
 * full object.
 */
export const DialSettings = z
  .object({
    setting: z.enum(ROTATION_SETTINGS).default("tc-slot-1"),
    pressAction: z.enum(GESTURE_ACTIONS).default("toggle-tc"),
    longPressAction: z.enum(GESTURE_ACTIONS).default("none"),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    // Dash-box appearance overrides (colors, issue #811).
    ...dialAppearanceFields,
  })
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

/**
 * Seeds the dial config from a pre-dial-surface encoder placement (Ulanzi 2.0
 * alphas drove the flat keypad `setting`). Returns seeded raw settings to persist,
 * or null when no migration applies.
 */
export function seedDialFromLegacySetting(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const obj = raw as Record<string, unknown>;

  if (obj.dial !== undefined) return null;

  const legacy = obj.setting;

  if (typeof legacy !== "string" || !(ROTATION_SETTINGS as readonly string[]).includes(legacy)) return null;

  return { ...obj, dial: { setting: legacy } };
}

/**
 * @internal Exported for testing
 *
 * Short label drawn on the dash box.
 */
export const MODE_ABBR: Record<TcSlot, string> = {
  "tc-slot-1": "TC1",
  "tc-slot-2": "TC2",
  "tc-slot-3": "TC3",
  "tc-slot-4": "TC4",
};

/** Per-setting accent — the DEFAULT dash-box border/label/value color, overridable per dial (#811). */
const MODE_COLOR: Record<TcSlot, string> = {
  "tc-slot-1": "#3498db",
  "tc-slot-2": "#2ecc71",
  "tc-slot-3": "#f39c12",
  "tc-slot-4": "#9b59b6",
};

/** Friendly mode name for the encoder trigger description ("Adjust …"). */
const MODE_LABEL: Record<TcSlot, string> = {
  "tc-slot-1": "TC 1",
  "tc-slot-2": "TC 2",
  "tc-slot-3": "TC 3",
  "tc-slot-4": "TC 4",
};

/**
 * @internal Exported for testing
 *
 * Computes the encoder trigger descriptions from the current dial settings.
 */
export function buildTriggerDescription(dial: DialSettings): DeckTriggerDescription {
  const description: DeckTriggerDescription = {
    rotate: `Adjust ${MODE_LABEL[dial.setting]}`,
  };

  const pushLabel = gestureLabel(dial.pressAction);
  const holdLabel = gestureLabel(dial.longPressAction);

  if (pushLabel && holdLabel) {
    description.push = `${pushLabel} (hold: ${holdLabel})`;
  } else if (pushLabel) {
    description.push = pushLabel;
  } else if (holdLabel) {
    description.push = `Hold: ${holdLabel}`;
  }

  const tapLabel = gestureLabel(dial.tapAction);

  if (tapLabel) {
    description.touch = tapLabel;
  }

  const longTouchLabel = gestureLabel(dial.longTouchAction);

  if (longTouchLabel) {
    description.longTouch = longTouchLabel;
  }

  return description;
}

/** Whether traction control is on, from slot 1; `na` when the car reports none. */
export function tcToggleState(ird: SimState | null): ToggleState {
  return toggleStateFromLevel(ird?.car.tractionControl1);
}

/** Human-readable label for a gesture slot (for the trigger description). */
function gestureLabel(action: GestureSlot): string | undefined {
  switch (action) {
    case "toggle-tc":
      return "Toggle TC";
    case "none":
      return undefined;
  }
}

/**
 * @internal Exported for testing
 *
 * What the strip shows once the hold passes the long-press threshold (#1120):
 * the state releasing now would leave the car in. `toggle-tc` flips the live TC
 * state, so the outcome is knowable — but only while telemetry reports one. A
 * `na` reading means the plugin does not know which way the toggle will go, and
 * a guess drawn as a promise is worse than a strip that stays still, so it
 * previews nothing and the helper arms no revert.
 *
 * The state is {@link tcToggleState}, the keypad's TC Toggle key's own, which
 * reads slot 1 whichever slot the dial happens to rotate: that is the one the
 * toggle acts on.
 */
export function pendingGesturePreview(
  gesture: GestureSlot,
  ird: SimState | null,
  color: string,
): DialPendingPreview | null {
  if (gesture !== "toggle-tc") return null;

  const state = tcToggleState(ird);

  if (state === "na") return null;

  return { text: state === "on" ? "TC OFF" : "TC ON", color };
}

/** What the dial's screen shows. */
export interface DialShown {
  readonly value: string;
  /** What a long press would do, while one is held; it takes the value's place. */
  readonly preview: DialPendingPreview | null;
}

/** What a turn of the dial needs, for the missing-binding warning. */
export function dialCommands(dial: DialSettings): ModeCommands {
  return SETUP_TRACTION_DIAL_COMMANDS[dial.setting];
}

export function showDial(ird: SimState | null, dial: DialSettings, preview: DialPendingPreview | null): DialShown {
  return { value: formatViewValue(`view-${dial.setting}`, slotReading(ird, dial.setting)), preview };
}

export function drawDial({ value, preview }: DialShown, dial: DialSettings, look: DialLook): string {
  return svgToDataUri(
    renderDialBox(look.canvas, {
      abbr: MODE_ABBR[dial.setting],
      value,
      colors: resolveDialBoxColors(dial.colors, MODE_COLOR[dial.setting]),
      identityLabelScale: 0.24,
      bindingMissing: look.bindingMissing,
      pending: preview,
    }),
  );
}

/** Per-context runtime state. */
interface SetupTractionDialContext {
  dial: DialSettings;
  action: IDeckActionContext;
  pressStart: number;
  rotatedWhilePressed: boolean;
  /** Arms the preview at the long-press threshold and reverts it on release. */
  holdPreview: HoldPreview;
}

/**
 * The delegates the surface needs from its owning action.
 */
export interface SetupTractionDialHost {
  readonly logger: ILogger;
  setDialNameCard(action: IDeckActionContext, image: string): void;
  /** The sim now: a long press's preview comes from a timer. */
  getState(): SimState | null;
  /** Asks the sim for something on the dial's behalf. */
  send(intent: SimIntent, contextId: string): Promise<unknown>;
  /** Puts a long press's preview on the dial's screen, or takes it off. */
  setPreview(contextId: string, preview: DialPendingPreview | null): void;
}

/**
 * Owns the state of each dial's press and carries out its rotations and
 * gestures. The owning action routes every dial lifecycle/input event here.
 */
export class SetupTractionDialSurface extends ReleaseDialSurfaceBase<SetupTractionDialContext, DialSettings> {
  constructor(protected override readonly host: SetupTractionDialHost) {
    super();
  }

  async willAppear(action: IDeckActionContext, dial: DialSettings): Promise<void> {
    const ctx = this.ensureContext(action, dial);

    this.host.setDialNameCard(
      action,
      renderDialNameIcon({ line1: "SETUP", line2: "TRACTION", backgroundColor: "#1a3a2a" }),
    );

    await this.applyTriggerDescription(ctx);
  }

  willDisappear(actionId: string): void {
    // The context is gone, so a frame pushed at it would be wasted: tear the
    // preview down without reverting.
    this.contextsState.get(actionId)?.holdPreview.dispose();
    this.forgetContext(actionId);
  }

  async didReceiveSettings(action: IDeckActionContext, dial: DialSettings): Promise<void> {
    const ctx = this.ensureContext(action, dial);
    // The gesture may be the thing that just changed, so a preview armed under
    // the old one is void: its timer, and what it drew if it fired while the
    // new settings were being drawn.
    ctx.holdPreview.dispose();
    this.host.setPreview(action.id, null);

    await this.applyTriggerDescription(ctx);
  }

  async rotate(action: IDeckActionContext, dial: DialSettings, ticks: number, pressed: boolean): Promise<void> {
    const ctx = this.inputContext(action, dial, "rotate");

    if (!ctx) return;

    if (pressed) {
      ctx.rotatedWhilePressed = true;
      // Push+turn pre-empts the press, so the preview goes at once rather than
      // waiting for the release. Placed beside the guard it mirrors: this
      // surface has no zero-tick early return, so the two always agree.
      ctx.holdPreview.rotated();
    }

    const direction: AdjustDirection = ticks > 0 ? "increase" : "decrease";
    await this.dispatchRotation(ctx, direction);
  }

  down(action: IDeckActionContext, dial: DialSettings): void {
    const ctx = this.inputContext(action, dial, "down");

    if (!ctx) return;

    ctx.pressStart = Date.now();
    ctx.rotatedWhilePressed = false;
    // The only timer this arms DRAWS and never dispatches — press vs long-press
    // is still classified once at dialUp (#1120).
    ctx.holdPreview.down();
  }

  async up(actionId: string): Promise<void> {
    const ctx = this.contextsState.get(actionId);

    if (!ctx) return;

    // Take the preview off the strip before ANY of the early returns below: a
    // release that fires no gesture (a stray dialUp, a push+turn, a `none`
    // slot) must still revert what the hold drew.
    ctx.holdPreview.up();

    const pressStartMs = ctx.pressStart;
    ctx.pressStart = 0;

    if (pressStartMs === 0) return;

    // Where the extended gestures are compiled out a release is never long: a
    // knob press never reports its release (`classifyDialReleaseForHost`).
    const kind = classifyDialReleaseForHost({
      pressStartMs,
      nowMs: Date.now(),
      rotatedWhilePressed: ctx.rotatedWhilePressed,
      thresholdMs: getDualPressThresholdMs(),
    });

    if (kind === "push-turn") return;

    const action = kind === "long" ? ctx.dial.longPressAction : ctx.dial.pressAction;

    if (action === "none") return;

    this.host.logger.info(kind === "long" ? "Setup traction dial long-pressed" : "Setup traction dial pressed");
    await this.doGesture(ctx, action);
  }

  async touchTap(action: IDeckActionContext, dial: DialSettings, hold: boolean): Promise<void> {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__) return;

    const gesture = hold ? dial.longTouchAction : dial.tapAction;

    if (gesture === "none") return;

    const ctx = this.inputContext(action, dial, "touchTap");

    if (!ctx) return;

    this.host.logger.info(hold ? "Setup traction dial long touch" : "Setup traction dial tap");
    await this.doGesture(ctx, gesture);
  }

  protected override createContext(action: IDeckActionContext, dial: DialSettings): SetupTractionDialContext {
    const ctx: SetupTractionDialContext = {
      dial,
      action,
      pressStart: 0,
      rotatedWhilePressed: false,
      // Replaced immediately below — the preview's callbacks close over the
      // very context being built. On a host with no long press the
      // no-op is what stays.
      holdPreview: NOOP_HOLD_PREVIEW,
    };
    ctx.holdPreview = this.createPreview(ctx);

    return ctx;
  }

  protected override refreshContext(
    ctx: SetupTractionDialContext,
    action: IDeckActionContext,
    dial: DialSettings,
  ): void {
    ctx.action = action;
    ctx.dial = dial;
  }

  protected override dialGestures(_ctx: SetupTractionDialContext, dial: DialSettings): DialGestures {
    return gestureSlots(dial);
  }

  /** The per-context hold preview, or the no-op where there is no long press. */
  private createPreview(ctx: SetupTractionDialContext): HoldPreview {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__) return NOOP_HOLD_PREVIEW;

    return createHoldPreview({
      // The same value the release classifier reads, so the strip changes at
      // exactly the instant a release starts counting as a long press.
      thresholdMs: () => getDualPressThresholdMs(),
      onThreshold: () => this.showPreview(ctx),
      onCancel: () => this.hidePreview(ctx),
    });
  }

  /**
   * Draws the long-press outcome. Returns whether anything was drawn — a
   * gesture with no knowable outcome leaves the strip alone, which is what
   * stops the release pushing a pointless revert frame.
   */
  private showPreview(ctx: SetupTractionDialContext): boolean {
    const pending = pendingGesturePreview(
      ctx.dial.longPressAction,
      this.host.getState(),
      resolveDialBoxColors(ctx.dial.colors, MODE_COLOR[ctx.dial.setting]).value,
    );

    if (!pending) return false;

    this.host.setPreview(ctx.action.id, pending);

    return true;
  }

  /** Reverts to the normal strip after a preview that was showing. */
  private hidePreview(ctx: SetupTractionDialContext): void {
    this.host.setPreview(ctx.action.id, null);
  }

  private async dispatchRotation(ctx: SetupTractionDialContext, direction: AdjustDirection): Promise<void> {
    this.host.logger.info("Setup traction dial rotated");
    this.host.logger.debug(`${ctx.dial.setting} ${direction}`);
    await this.host.send(SLOT_STEPS[ctx.dial.setting][direction], ctx.action.id);
  }

  private async doGesture(ctx: SetupTractionDialContext, action: GestureSlot): Promise<void> {
    if (action === "none") return;

    if (action === "toggle-tc") {
      this.host.logger.info("Setup traction dial toggled TC");
      await this.host.send(TC_TOGGLE, ctx.action.id);
    }
  }

  private async applyTriggerDescription(ctx: SetupTractionDialContext): Promise<void> {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__ || !ctx.action.isDial()) return;

    await ctx.action.setTriggerDescription(buildTriggerDescription(ctx.dial));
  }
}
