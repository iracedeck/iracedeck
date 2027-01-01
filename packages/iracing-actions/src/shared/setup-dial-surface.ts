/**
 * The dial of a setup action, for all of them (#714): turning steps one value
 * of the car, the dial's own screen shows that value in a colour-coded "dash
 * box", and the button and the touch strip run a gesture each.
 *
 * What the screen shows and how it is drawn is {@link setupDialView}, which the
 * action hands to `BaseAction`; {@link SetupDialSurface} takes the turns,
 * presses and touches. What sets one action's dial apart is its
 * {@link SetupDialDefinition}; a gesture that does more than ask for one intent
 * is a subclass's (`runGesture`).
 */
import {
  createHoldPreview,
  type DeckTriggerDescription,
  type HoldPreview,
  type IDeckActionContext,
  NOOP_HOLD_PREVIEW,
  type SettingsWriter,
  type SimDialView,
  svgToDataUri,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { ModeCommands, PlainIntent, SimState } from "@iracedeck/sim-contract";

import type { ToggleState } from "../icons/status-bar.js";
import { type DialBoxColorOverrides, renderDialBox, resolveDialBoxColors } from "./dial-box.js";
import { renderDialNameIcon } from "./dial-name-icon.js";
import type { DialPendingPreview } from "./dial-preview.js";
import {
  type DialGestures,
  type DialPressState,
  gestureSlots,
  NO_DIAL_PRESS,
  ReleaseDialSurfaceBase,
} from "./dial-surface-base.js";
import { type AdjustDirection, readingOf, type SetupAdjustments, type UnitsPreference } from "./setup-modes.js";
import { formatViewValue } from "./setup-view.js";

/** The gesture slot that does nothing. */
const NO_GESTURE = "none";

/** The settings under an action's `dial` key that every setup action has. */
export interface SetupDialSettings {
  readonly setting: string;
  readonly pressAction: string;
  readonly longPressAction: string;
  readonly tapAction: string;
  readonly longTouchAction: string;
  /** Dash-box colours of the user's own (#811). */
  readonly colors?: DialBoxColorOverrides;
  /** The units of a value that has any; the sim's own where the action has no such setting. */
  readonly units?: UnitsPreference;
}

/** One value the dial can turn. */
export interface SetupDialMode {
  /** Drawn on the dash box. */
  readonly abbr: string;
  /** The box's border, label and value, unless the user chose other colours (#811). */
  readonly color: string;
  /** Its name in the host's own hints: "Adjust …". */
  readonly label: string;
  /** Which of the box's side arrows is lit, for a value that has a side (#953). */
  readonly side?: "left" | "right";
}

/** What a hold will do, without its colour. */
export interface SetupDialOutcome {
  readonly text: string;
  /** The value the dial turns afterwards, when the gesture changes that. */
  readonly setting?: string;
}

/** One gesture the button or the touch strip can run. */
export interface SetupDialGesture {
  /** Its name in the host's own hints. */
  readonly label: string;
  /** What it asks the sim for; none for a gesture of the action's own. */
  readonly intent?: PlainIntent;
  /**
   * What releasing now would lead to, shown once a hold counts as a long press
   * (#1120), or `null` while that can't be known: a guess drawn as a promise is
   * worse than a screen that stays still.
   */
  readonly outcome?: (ird: SimState | null, setting: string) => SetupDialOutcome | null;
}

/** What sets one setup action's dial apart. */
export interface SetupDialDefinition {
  /** The action's name, for the log. */
  readonly name: string;
  readonly nameCard: { readonly line2: string; readonly backgroundColor: string };
  readonly adjustments: SetupAdjustments;
  /** What a turn asks for, by the value turned. */
  readonly commands: Readonly<Record<string, ModeCommands>>;
  readonly modes: Readonly<Record<string, SetupDialMode>>;
  readonly gestures: Readonly<Record<string, SetupDialGesture>>;
  /** The size of the name of a value no sim reports, as a share of the box. */
  readonly identityLabelScale: number;
}

/** The state a toggle's press leads to, or `null` when it isn't known which way it goes. */
export function toggleOutcome(name: string, state: ToggleState): SetupDialOutcome | null {
  return state === "na" ? null : { text: `${name} ${state === "on" ? "OFF" : "ON"}` };
}

/** What a hold will do, on the dial's screen in the value's place. */
export interface SetupDialPreview extends DialPendingPreview {
  readonly setting?: string;
}

/** What the dial's screen shows. */
export interface SetupDialShown {
  /** `""` for a value no sim reports: the box then shows its name alone. */
  readonly value: string;
  readonly preview: SetupDialPreview | null;
}

export type SetupDialView<D extends SetupDialSettings> = Required<
  Pick<SimDialView<D, SetupDialShown, SetupDialPreview | null>, "needs" | "view" | "draw">
>;

const accentOf = (its: SetupDialDefinition, { colors, setting }: SetupDialSettings) =>
  resolveDialBoxColors(colors, its.modes[setting].color);

/** The view of an action's dials, but for how it parses its settings. */
export function setupDialView<D extends SetupDialSettings>(its: SetupDialDefinition): SetupDialView<D> {
  return {
    needs: ({ setting }) => its.commands[setting],

    view: (ird, { setting, units }, preview) => {
      const turned = its.adjustments[setting];
      // Unit-less, as the paired keys are; the box has no room for it.
      const value = turned.view ? formatViewValue(turned.view, readingOf(ird, turned, units)).replace(/%$/, "") : "";

      return { value, preview: preview ?? null };
    },

    draw: ({ value, preview }, dial, look) =>
      svgToDataUri(
        renderDialBox(look.canvas, {
          abbr: its.modes[dial.setting].abbr,
          value,
          colors: accentOf(its, dial),
          identityLabelScale: its.identityLabelScale,
          bindingMissing: look.bindingMissing,
          // The arrow and the previewed text never point at different sides.
          sideMarker: its.modes[preview?.setting ?? dial.setting].side,
          pending: preview,
        }),
      ),
  };
}

/** The hints the host shows for the dial, from its current settings. */
export function buildTriggerDescription(its: SetupDialDefinition, dial: SetupDialSettings): DeckTriggerDescription {
  const labelOf = (gesture: string): string | undefined => its.gestures[gesture]?.label;
  const push = labelOf(dial.pressAction);
  const hold = labelOf(dial.longPressAction);
  const touch = labelOf(dial.tapAction);
  const longTouch = labelOf(dial.longTouchAction);
  const description: DeckTriggerDescription = { rotate: `Adjust ${its.modes[dial.setting].label}` };

  if (push) {
    description.push = hold ? `${push} (hold: ${hold})` : push;
  } else if (hold) {
    description.push = `Hold: ${hold}`;
  }

  if (touch) description.touch = touch;

  if (longTouch) description.longTouch = longTouch;

  return description;
}

/**
 * The settings with the flat `setting` of a dial placed before dials had
 * settings of their own (#795 to #800) carried over to `dial.setting`, or
 * `null` when there is nothing to carry over.
 */
export function seedDialFromLegacySetting(raw: unknown, turned: readonly string[]): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;

  const { dial, setting } = raw as Record<string, unknown>;

  if (dial !== undefined || typeof setting !== "string" || !turned.includes(setting)) return null;

  return { ...raw, dial: { setting } };
}

/** One dial's press, and what it was last set to. */
export interface SetupDialContext<D extends SetupDialSettings> extends DialPressState {
  dial: D;
  action: IDeckActionContext;
  /** Arms the preview at the long-press threshold and reverts it on release. */
  holdPreview: HoldPreview;
}

/** What the surface needs from its action. */
export interface SetupDialHost {
  readonly logger: ILogger;
  setDialNameCard(action: IDeckActionContext, image: string): void;
  /** The sim now: a long press's preview comes from a timer. */
  getState(): SimState | null;
  /** Asks the sim for something on the dial's behalf. */
  send(intent: PlainIntent, contextId: string): Promise<unknown>;
  /** Puts a long press's preview on the dial's screen, or takes it off. */
  setPreview(contextId: string, preview: SetupDialPreview | null): void;
}

/**
 * Owns the state of each dial's press and carries out its turns and gestures.
 * The action routes every event of a dial here.
 */
export class SetupDialSurface<D extends SetupDialSettings = SetupDialSettings> extends ReleaseDialSurfaceBase<
  SetupDialContext<D>,
  D
> {
  constructor(
    protected readonly its: SetupDialDefinition,
    protected override readonly host: SetupDialHost,
  ) {
    super();
  }

  async willAppear(action: IDeckActionContext, dial: D): Promise<void> {
    const ctx = this.ensureContext(action, dial);

    this.host.setDialNameCard(action, renderDialNameIcon({ line1: "SETUP", ...this.its.nameCard }));
    await this.takeSettings(ctx, dial);
  }

  willDisappear(actionId: string): void {
    // The context is gone, so a frame pushed at it would be wasted: tear the
    // preview down without reverting.
    this.contextsState.get(actionId)?.holdPreview.dispose();
    this.forgetContext(actionId);
  }

  async didReceiveSettings(action: IDeckActionContext, dial: D): Promise<void> {
    const ctx = this.ensureContext(action, dial);

    // The gesture may be the thing that just changed, so a preview armed under
    // the old one is void: its timer, and what it drew if it fired while the
    // new settings were being drawn.
    ctx.holdPreview.dispose();
    this.host.setPreview(action.id, null);
    await this.takeSettings(ctx, dial);
  }

  async rotate(action: IDeckActionContext, dial: D, ticks: number, pressed: boolean): Promise<void> {
    const ctx = this.inputContext(action, dial, "rotate");

    if (!ctx) return;

    if (pressed) {
      ctx.rotatedWhilePressed = true;
      // Push+turn pre-empts the press, so the preview goes at once rather than
      // waiting for the release.
      ctx.holdPreview.rotated();
    }

    const direction: AdjustDirection = ticks > 0 ? "increase" : "decrease";

    this.host.logger.info(`${this.its.name} dial rotated`);
    this.host.logger.debug(`${ctx.dial.setting} ${direction}`);
    await this.host.send(this.its.adjustments[ctx.dial.setting].steps[direction], ctx.action.id);
  }

  down(action: IDeckActionContext, dial: D): void {
    const ctx = this.inputContext(action, dial, "down");

    if (!ctx) return;

    this.beginPress(ctx);
    // The only timer this arms DRAWS and never dispatches: press vs long press
    // is still classified once at dialUp (#1120).
    ctx.holdPreview.down();
  }

  /** @param write - Changes the dial's stored settings, bound to the event that ended the press (#1929) */
  async up(actionId: string, write: SettingsWriter): Promise<void> {
    const ctx = this.contextsState.get(actionId);

    if (!ctx) return;

    // Take the preview off the screen before any of the early returns below: a
    // release that runs no gesture must still revert what the hold drew.
    ctx.holdPreview.up();

    const kind = this.endPress(ctx);

    if (kind === null || kind === "push-turn") return;

    const isLong = kind === "long";

    await this.startGesture(
      ctx,
      isLong ? ctx.dial.longPressAction : ctx.dial.pressAction,
      isLong ? "long-pressed" : "pressed",
      write,
    );
  }

  /** @param write - As for {@link up} */
  async touchTap(action: IDeckActionContext, dial: D, hold: boolean, write: SettingsWriter): Promise<void> {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__) return;

    const ctx = this.inputContext(action, dial, "touchTap");

    if (!ctx) return;

    await this.startGesture(
      ctx,
      hold ? ctx.dial.longTouchAction : ctx.dial.tapAction,
      hold ? "long touch" : "tap",
      write,
    );
  }

  /** Runs a gesture that is not `none`; a subclass runs those of its own. */
  protected async runGesture(ctx: SetupDialContext<D>, gesture: string, _write: SettingsWriter): Promise<void> {
    const intent = this.its.gestures[gesture]?.intent;

    if (intent) await this.host.send(intent, ctx.action.id);
  }

  protected override createContext(action: IDeckActionContext, dial: D): SetupDialContext<D> {
    const ctx: SetupDialContext<D> = {
      dial,
      action,
      ...NO_DIAL_PRESS,
      // Replaced immediately below: the preview's callbacks close over the
      // very context being built. On a host with no long press the no-op is
      // what stays.
      holdPreview: NOOP_HOLD_PREVIEW,
    };

    if (__FEATURE_DIAL_EXTENDED_GESTURES__) {
      ctx.holdPreview = createHoldPreview({
        // The press's own read (`beginPress`), which the release classifies by
        // too, so the screen changes at exactly the instant it counts as long.
        thresholdMs: () => ctx.pressThresholdMs,
        onThreshold: () => this.showPreview(ctx),
        onCancel: () => this.host.setPreview(ctx.action.id, null),
      });
    }

    return ctx;
  }

  protected override refreshContext(ctx: SetupDialContext<D>, action: IDeckActionContext, dial: D): void {
    ctx.action = action;
    ctx.dial = dial;
  }

  protected override dialGestures(_ctx: SetupDialContext<D>, dial: D): DialGestures {
    return gestureSlots(dial);
  }

  protected async applyTriggerDescription(ctx: SetupDialContext<D>): Promise<void> {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__ || !ctx.action.isDial()) return;

    await ctx.action.setTriggerDescription(buildTriggerDescription(this.its, ctx.dial));
  }

  /** What a lifecycle event delivers always counts, also where an input event's settings don't. */
  private async takeSettings(ctx: SetupDialContext<D>, dial: D): Promise<void> {
    ctx.dial = dial;
    await this.applyTriggerDescription(ctx);
  }

  private async startGesture(
    ctx: SetupDialContext<D>,
    gesture: string,
    how: string,
    write: SettingsWriter,
  ): Promise<void> {
    if (gesture === NO_GESTURE) return;

    this.host.logger.info(`${this.its.name} dial ${how}`);
    this.host.logger.debug(`Gesture: ${gesture}`);
    await this.runGesture(ctx, gesture, write);
  }

  /** Draws the long-press outcome. Returns whether there was one, so that a release reverts only what was drawn. */
  private showPreview(ctx: SetupDialContext<D>): boolean {
    const { longPressAction, setting } = ctx.dial;
    const outcome = this.its.gestures[longPressAction]?.outcome?.(this.host.getState(), setting);

    if (!outcome) return false;

    this.host.setPreview(ctx.action.id, { ...outcome, color: accentOf(this.its, ctx.dial).value });

    return true;
  }
}
