/**
 * The dial of an action whose turns and presses each ask for something (#2146):
 * turning takes steps, and the button and the touch strip run a gesture each.
 *
 * {@link CommandDialSurface} takes the turns, presses and touches; what the
 * dial's screen shows is the action's `dialView`. What sets one action's dial
 * apart is its {@link CommandDialDefinition}; a gesture that does more than ask
 * for one thing is a subclass's (`runGesture`).
 */
import {
  createHoldPreview,
  type DeckTriggerDescription,
  type HoldPreview,
  type IDeckActionContext,
  type ModeNeeds,
  NOOP_HOLD_PREVIEW,
  type SettingsWriter,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";

import type { DialBoxColorOverrides } from "./dial-box.js";
import { renderDialNameIcon } from "./dial-name-icon.js";
import type { ResolvedDialGesture } from "./dial-release.js";
import {
  type DialGestures,
  type DialPressState,
  gestureSlots,
  NO_DIAL_PRESS,
  ReleaseDialSurfaceBase,
} from "./dial-surface-base.js";
import { type Press, pressOf, turnOf } from "./press.js";

/** The gesture slot that does nothing. */
const NO_GESTURE = "none";

/** The settings under an action's `dial` key that every such dial has. */
export interface CommandDialSettings {
  /** Left out for a slot the user never set, where the action has a default of its own for it. */
  readonly pressAction?: string;
  readonly longPressAction?: string;
  readonly tapAction: string;
  readonly longTouchAction: string;
  /** Dash-box colours of the user's own (#811). */
  readonly colors?: DialBoxColorOverrides;
}

/** What sets one action's dial apart. */
export interface CommandDialDefinition<D extends CommandDialSettings> {
  /** The action's name, for the log. */
  readonly name: string;
  readonly nameCard: { readonly line1: string; readonly line2: string; readonly backgroundColor: string };
  /** What each turn and each gesture asks for; a turn's first is clockwise. */
  readonly commands: Readonly<Record<string, ModeNeeds>>;
  /** Which of the {@link commands} a turn is. */
  readonly turned: (dial: D) => string;
  /** The most steps one event takes: a fast spin reports several at once, and a flick must not fire a burst. */
  readonly maxStepsPerTurn: number;
  /** What a turn does, in the host's own hints. */
  readonly turnHint: (dial: D) => string;
  /** The name of each gesture in the host's own hints. */
  readonly gestureLabels: Readonly<Record<string, string>>;
}

/** The hints the host shows for the dial, from its current settings. */
export function buildTriggerDescription<D extends CommandDialSettings>(
  its: Pick<CommandDialDefinition<D>, "turnHint" | "gestureLabels">,
  dial: D,
  { press, longPress, tap, longTouch }: DialGestures = gestureSlots(dial),
): DeckTriggerDescription {
  const labelOf = (gesture: string | null): string | undefined => its.gestureLabels[gesture ?? NO_GESTURE];
  const push = labelOf(press);
  const hold = labelOf(longPress);
  const touch = labelOf(tap);
  const heldTouch = labelOf(longTouch);
  const description: DeckTriggerDescription = { rotate: its.turnHint(dial) };

  if (push) {
    description.push = hold ? `${push} (hold: ${hold})` : push;
  } else if (hold) {
    description.push = `Hold: ${hold}`;
  }

  if (touch) description.touch = touch;

  if (heldTouch) description.longTouch = heldTouch;

  return description;
}

/** One dial's press, and what it was last set to. */
export interface CommandDialContext<D extends CommandDialSettings> extends DialPressState {
  dial: D;
  action: IDeckActionContext;
  /** Arms the preview at the long-press threshold and reverts it on release. */
  holdPreview: HoldPreview;
  /** Whether the dial's screen shows what releasing now would lead to. */
  isPreviewing: boolean;
}

/** What the surface needs from its action. `Preview` is what a hold can put on the dial's screen. */
export interface CommandDialHost<Preview> {
  readonly logger: ILogger;
  setDialNameCard(action: IDeckActionContext, image: string): void;
  /** Sends something on the dial's behalf, `steps` times where it is a step. */
  send(press: Press, contextId: string, steps?: number): Promise<unknown>;
  /** Puts a long press's preview on the dial's screen, or takes it off. */
  setPreview(contextId: string, preview: Preview | null): void;
}

/**
 * Owns the state of each dial's press and carries out its turns and gestures.
 * The action routes every event of a dial here.
 */
export class CommandDialSurface<D extends CommandDialSettings, Preview = never> extends ReleaseDialSurfaceBase<
  CommandDialContext<D>,
  D
> {
  constructor(
    protected readonly its: CommandDialDefinition<D>,
    protected override readonly host: CommandDialHost<Preview>,
  ) {
    super();
  }

  async willAppear(action: IDeckActionContext, dial: D): Promise<void> {
    const ctx = this.ensureContext(action, dial);

    this.host.setDialNameCard(action, renderDialNameIcon(this.its.nameCard));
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

    ctx.dial = dial;
    this.renewPreview(ctx);
    await this.applyTriggerDescription(ctx);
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

    const press = ticks === 0 ? null : this.turnPress(ctx.dial, ticks > 0);

    if (!press) return;

    const steps = Math.min(Math.abs(ticks), this.maxStepsPerTurn(ctx.dial));

    this.host.logger.info(`${this.its.name} dial rotated`);
    this.host.logger.debug(`${this.its.turned(ctx.dial)} ${ticks > 0 ? "up" : "down"} x${steps}`);
    await this.host.send(press, ctx.action.id, steps);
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

    const kind = this.endPress(ctx);
    const { press, longPress } = this.dialGestures(ctx, ctx.dial);
    const gesture = kind === "long" ? longPress : kind === "short" ? press : null;

    // Before the early return of a release that runs no gesture: it must still
    // revert what the hold drew.
    this.endPreview(ctx, gesture);
    await this.startGesture(ctx, gesture, kind === "long" ? "long-pressed" : "pressed", write);
  }

  /** @param write - As for {@link up} */
  async touchTap(action: IDeckActionContext, dial: D, hold: boolean, write: SettingsWriter): Promise<void> {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__) return;

    const ctx = this.inputContext(action, dial, "touchTap");

    if (!ctx) return;

    const { tap, longTouch } = this.dialGestures(ctx, ctx.dial);

    if (hold) await this.startGesture(ctx, longTouch, "long touch", write);
    else await this.startGesture(ctx, tap, "tap", write);
  }

  /** The most steps one event takes; a subclass whose modes differ says so here. */
  protected maxStepsPerTurn(_dial: D): number {
    return this.its.maxStepsPerTurn;
  }

  /** What one step of a turn sends. */
  protected turnPress(dial: D, isClockwise: boolean): Press | null {
    return turnOf(this.its.commands[this.its.turned(dial)], isClockwise);
  }

  /** What a gesture sends. */
  protected gesturePress(dial: D, gesture: string): Press | null {
    return pressOf(this.its.commands[gesture], dial);
  }

  /** Runs a gesture that is not `none`; a subclass runs those of its own. */
  protected async runGesture(ctx: CommandDialContext<D>, gesture: string, _write: SettingsWriter): Promise<void> {
    const press = this.gesturePress(ctx.dial, gesture);

    if (press) await this.host.send(press, ctx.action.id);
  }

  /** Takes what a hold drew off the screen, at the release that runs `gesture`. */
  protected endPreview(ctx: CommandDialContext<D>, _gesture: ResolvedDialGesture): void {
    ctx.holdPreview.up();
  }

  /**
   * After new settings during a hold. The gesture may be the thing that just
   * changed, so a preview armed under the old one is void: its timer, and what
   * it drew if it fired while the new settings were being drawn.
   */
  protected renewPreview(ctx: CommandDialContext<D>): void {
    this.dropPreview(ctx);
    this.host.setPreview(ctx.action.id, null);
  }

  /** Ends the hold's preview and leaves the screen as it is: something else is about to draw it. */
  protected dropPreview(ctx: CommandDialContext<D>): void {
    ctx.holdPreview.dispose();
    ctx.isPreviewing = false;
  }

  /**
   * What releasing now would lead to, shown once a hold counts as a long press
   * (#1120), or `null` while there is nothing to show or it can't be known: a
   * guess drawn as a promise is worse than a screen that stays still.
   */
  protected previewOf(_ctx: CommandDialContext<D>): Preview | null {
    return null;
  }

  protected override createContext(action: IDeckActionContext, dial: D): CommandDialContext<D> {
    const ctx: CommandDialContext<D> = {
      dial,
      action,
      ...NO_DIAL_PRESS,
      // Replaced immediately below: the preview's callbacks close over the
      // very context being built. On a host with no long press the no-op is
      // what stays.
      holdPreview: NOOP_HOLD_PREVIEW,
      isPreviewing: false,
    };

    if (__FEATURE_DIAL_EXTENDED_GESTURES__) {
      ctx.holdPreview = createHoldPreview({
        // The press's own read (`beginPress`), which the release classifies by
        // too, so the screen changes at exactly the instant it counts as long.
        thresholdMs: () => ctx.pressThresholdMs,
        onThreshold: () => this.showPreview(ctx),
        onCancel: () => {
          ctx.isPreviewing = false;
          this.host.setPreview(ctx.action.id, null);
        },
      });
    }

    return ctx;
  }

  protected override refreshContext(ctx: CommandDialContext<D>, action: IDeckActionContext, dial: D): void {
    ctx.action = action;
    ctx.dial = dial;
  }

  protected override dialGestures(_ctx: CommandDialContext<D>, dial: D): DialGestures {
    return gestureSlots(dial);
  }

  protected async applyTriggerDescription(ctx: CommandDialContext<D>): Promise<void> {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__ || !ctx.action.isDial()) return;

    await ctx.action.setTriggerDescription(
      buildTriggerDescription(this.its, ctx.dial, this.dialGestures(ctx, ctx.dial)),
    );
  }

  /** What a lifecycle event delivers always counts, also where an input event's settings don't. */
  private async takeSettings(ctx: CommandDialContext<D>, dial: D): Promise<void> {
    ctx.dial = dial;
    await this.applyTriggerDescription(ctx);
  }

  private async startGesture(
    ctx: CommandDialContext<D>,
    gesture: ResolvedDialGesture,
    how: string,
    write: SettingsWriter,
  ): Promise<void> {
    if (gesture === null || gesture === NO_GESTURE) return;

    this.host.logger.info(`${this.its.name} dial ${how}`);
    this.host.logger.debug(`Gesture: ${gesture}`);
    await this.runGesture(ctx, gesture, write);
  }

  /** Draws the long-press outcome. Returns whether there was one, so that a release reverts only what was drawn. */
  private showPreview(ctx: CommandDialContext<D>): boolean {
    const preview = this.previewOf(ctx);

    if (preview === null) return false;

    ctx.isPreviewing = true;
    this.host.setPreview(ctx.action.id, preview);

    return true;
  }
}
