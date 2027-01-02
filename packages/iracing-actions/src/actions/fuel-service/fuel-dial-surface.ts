/**
 * Fuel Service — dial surface (issue #759).
 *
 * Turning sets either the amount to add (Add Amount) or the total after the
 * stop (Target Amount), or the lap margin while autofuel is on; pressing and
 * touching run a gesture each. Each dial's request is a
 * {@link FuelDialRequest}, and what its screen shows is `fuel-dial-view.ts`.
 *
 * The surface holds the state of every dial's press; the Fuel Service action
 * routes the events of its dials here.
 */
import {
  createHoldPreview,
  type DirectionalPair,
  type HoldPreview,
  type IDeckActionContext,
  isAnyBindingMissing,
  NOOP_HOLD_PREVIEW,
  resolvePairedAction,
  type SettingsWriter,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { PlainIntent, SimState } from "@iracedeck/sim-contract";

import { renderDialNameIcon } from "../../shared/dial-name-icon.js";
import { dialPatchUpdate } from "../../shared/dial-persist.js";
import type { DialPendingPreview } from "../../shared/dial-preview.js";
import {
  type DialGestures,
  type DialPressState,
  gestureSlots,
  NO_DIAL_PRESS,
  ReleaseDialSurfaceBase,
} from "../../shared/dial-surface-base.js";
import { FuelDialRequest, THROTTLE_WINDOW_MS } from "./fuel-dial-request.js";
import {
  buildTriggerDescription,
  type FuelDialLocal,
  type FuelReading,
  readFuel,
  resolveDialDisplayMode,
  resolveHoldPreview,
  seedDialValue,
} from "./fuel-dial-view.js";
import type { FuelPipeline } from "./fuel-pipeline.js";
import { FUEL_DIAL_GESTURE_COMMANDS } from "./fuel-service-commands.js";
import { type DialGestureSlot, DialSettings, type FuelServiceSettings } from "./fuel-service-settings.js";
import type { FuelStepper } from "./fuel-step.js";

/** The two ways of a pressed turn. They are no gestures of their own. */
type PushTurnMember = "fill-full" | "no-fuel";

/** Every manual dial mode the schema accepts, read from the schema itself. */
const DIAL_MODES: readonly string[] = DialSettings.unwrap().shape.mode.unwrap().options;

/** What a pressed turn does for each `dial.pushTurnAction`: clockwise fills the tank, the other way empties the request. */
const PUSH_TURN_PAIRS: Record<DialSettings["pushTurnAction"], DirectionalPair<PushTurnMember> | null> = {
  none: null,
  "full-empty": { cw: "fill-full", ccw: "no-fuel" },
};

/** One dial. */
interface FuelDialContext extends DialPressState {
  settings: FuelServiceSettings;
  action: IDeckActionContext;
  readonly request: FuelDialRequest;
  /**
   * Turns of the lap margin gathered into one request per window, so that a
   * fast spin doesn't flood the sim with key presses.
   */
  readonly margin: { window: ReturnType<typeof setTimeout> | null; ticks: number };
  /** What a hold past the threshold will do on release (#1120), or null. */
  preview: DialPendingPreview | null;
  /** Arms the preview at the long-press threshold and reverts it on release. */
  holdPreview: HoldPreview;
}

/** What the surface needs from its action. */
export interface FuelDialHost {
  readonly logger: ILogger;
  setDialNameCard(action: IDeckActionContext, image: string): void;
  /** The sim now: a turn's gathered request and a hold's preview come from timers. */
  getState(): SimState | null;
  /** Asks the sim for something on the dial's behalf. */
  send(intent: PlainIntent, contextId: string): Promise<unknown>;
  /** Hands what the dial's screen shows of the surface's own to its view. */
  setLocal(contextId: string, local: FuelDialLocal): void;
}

export class FuelDialSurface extends ReleaseDialSurfaceBase<FuelDialContext, FuelServiceSettings> {
  constructor(
    protected override readonly host: FuelDialHost,
    private readonly pipeline: FuelPipeline,
    private readonly stepper: FuelStepper,
  ) {
    super();
  }

  /**
   * What a dial's first image shows, before its appearance or new settings
   * have reached this surface: the value it has, or the one it is about to
   * start from.
   */
  startingLocal(contextId: string, { dial, unit }: FuelServiceSettings): FuelDialLocal {
    const request = this.contextsState.get(contextId)?.request;
    const dialValueLtr =
      request?.mode === dial.mode
        ? request.valueLtr
        : (seedDialValue(dial.mode, readFuel(this.host.getState(), unit)) ?? 0);

    return { dialValueLtr, preview: null };
  }

  /** Runs on every change of what {@link readFuel} read. */
  onState(contextId: string, ird: SimState | null, { unit }: FuelServiceSettings): void {
    // Read whole before anything is decided, so that a change during a fuel step check comes back here.
    const reading = readFuel(ird, unit);

    this.pipeline.observeFuelFill(reading.refuelRequested === true);

    const ctx = this.contextsState.get(contextId);

    if (!ctx) return;

    // New settings get here before didReceiveSettings, and what the review asks for is worked out from the context's.
    if (ctx.settings.unit !== unit) ctx.settings = { ...ctx.settings, unit };

    ctx.request.review(reading);
  }

  /** Weighs every dial's request anew: a fuel step check that held them off has ended. */
  reviewAll(): void {
    for (const ctx of this.contextsState.values()) this.review(ctx);
  }

  async willAppear(action: IDeckActionContext, settings: FuelServiceSettings): Promise<void> {
    const ctx = this.ensureContext(action, settings);

    this.host.setDialNameCard(
      action,
      renderDialNameIcon({ line1: "FUEL", line2: "SERVICE", backgroundColor: "#3a2a2a" }),
    );
    ctx.settings = settings;
    ctx.request.takeMode(settings.dial.mode);
    ctx.request.seed();
    this.show(ctx);
    this.review(ctx);
    await this.applyTriggerDescription(ctx);
  }

  willDisappear(actionId: string): void {
    const ctx = this.contextsState.get(actionId);

    if (ctx) {
      // The dial is gone, so a preview is torn down without an image that reverts it (#1120).
      ctx.holdPreview.dispose();
      ctx.request.dispose();

      if (ctx.margin.window !== null) clearTimeout(ctx.margin.window);
    }

    this.forgetContext(actionId);
  }

  async didReceiveSettings(action: IDeckActionContext, settings: FuelServiceSettings): Promise<void> {
    const ctx = this.ensureContext(action, settings);

    // The gesture may be the thing that just changed, so a preview armed under the old one is void (#1120).
    ctx.holdPreview.dispose();
    ctx.preview = null;
    ctx.settings = settings;
    ctx.request.takeMode(settings.dial.mode);
    this.show(ctx);
    this.review(ctx);
    await this.applyTriggerDescription(ctx);
  }

  rotate(action: IDeckActionContext, settings: FuelServiceSettings, ticks: number, pressed: boolean): void {
    const ctx = this.inputContext(action, settings, "rotate");

    if (!ctx) return;

    // The settings the surface holds, never the event's (see refreshContext).
    const { dial } = ctx.settings;

    if (pressed) {
      this.turnPressed(ctx, dial, ticks);

      return;
    }

    switch (resolveDialDisplayMode(this.read(ctx))) {
      case "autofuel":
        this.turnMargin(ctx, ticks);

        return;
      case "autofuel-off":
        // The dial has no amount to set and shows none, so a turn asks for nothing.
        return;
      case "manual":
        ctx.request.turn(ticks, dial.stepSize);
    }
  }

  down(action: IDeckActionContext, settings: FuelServiceSettings): void {
    const ctx = this.inputContext(action, settings, "down");

    if (!ctx) return;

    this.beginPress(ctx);
    // The only timer this arms DRAWS: press vs long press is decided once, at the release (#1120).
    ctx.holdPreview.down();
  }

  /** @param write - Changes the dial's stored settings, bound to the event that ended the press (#1929) */
  async up(actionId: string, write: SettingsWriter): Promise<void> {
    const ctx = this.contextsState.get(actionId);

    if (!ctx) return;

    // Before every early return below: a release that runs no gesture must still take the preview off (#1120).
    ctx.holdPreview.up();

    const kind = this.endPress(ctx);

    if (kind === null || kind === "push-turn") return;

    const { dial } = ctx.settings;
    const isLong = kind === "long";

    await this.runGesture(
      ctx,
      isLong ? dial.longPressAction : dial.pressAction,
      isLong ? "long-pressed" : "pressed",
      write,
    );
  }

  /** @param write - As for {@link up} */
  async touchTap(
    action: IDeckActionContext,
    settings: FuelServiceSettings,
    hold: boolean,
    write: SettingsWriter,
  ): Promise<void> {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__) return;

    const ctx = this.inputContext(action, settings, "touchTap");

    if (!ctx) return;

    const { dial } = ctx.settings;

    await this.runGesture(ctx, hold ? dial.longTouchAction : dial.tapAction, hold ? "long touch" : "tap", write);
  }

  /** Runs what a release or a touch is set to. */
  private async runGesture(
    ctx: FuelDialContext,
    gesture: DialGestureSlot,
    how: string,
    write: SettingsWriter,
  ): Promise<void> {
    if (gesture === "none") return;

    this.host.logger.info(`Fuel dial ${how}`);

    switch (gesture) {
      case "switch-mode":
        return this.switchMode(ctx, write);
      case "toggle-autofuel-mode":
        // Whether autofuel is on now comes from the sim, so nothing is remembered here.
        this.host.logger.info("Fuel dial toggled autofuel");
        await this.host.send("pit.toggleAutofuel", ctx.action.id);

        return;
      case "toggle-fueling":
        ctx.request.toggle();

        return;
      case "fill-to-max":
        ctx.request.toggleFull();
    }
  }

  /** A pressed turn runs its pair and leaves the amount alone; the release that follows then runs nothing. */
  private turnPressed(ctx: FuelDialContext, dial: DialSettings, ticks: number): void {
    ctx.rotatedWhilePressed = true;
    // Now rather than at the release, and for a turn of zero ticks too, which also makes the release run nothing (#1120).
    ctx.holdPreview.rotated();

    // Where the extended gestures are compiled out (Mirabox, Ulanzi) a pressed turn only holds the release off.
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__) return;

    switch (resolvePairedAction(PUSH_TURN_PAIRS[dial.pushTurnAction], ticks)) {
      case "fill-full":
        ctx.request.fill();

        return;
      case "no-fuel":
        ctx.request.empty();
    }
  }

  /** Switches between Add Amount and Target Amount, and stores it so that it stays and the settings page shows it. */
  private async switchMode(ctx: FuelDialContext, write: SettingsWriter): Promise<void> {
    const from = ctx.settings.dial.mode;
    const to = from === "fill-to" ? "add-amount" : "fill-to";

    this.host.logger.info(`Fuel dial switched mode to ${to}`);
    // The surface's settings are what the next gesture switches from, and they change BEFORE the write is
    // awaited, so a second press while it is under way switches back instead of repeating this one (#957).
    // Whether a host then delivers what was written differs between hosts, and nothing depends on it.
    ctx.settings = { ...ctx.settings, dial: { ...ctx.settings.dial, mode: to } };
    ctx.request.takeMode(to);
    await write(dialPatchUpdate({ mode: { from, to, accepts: DIAL_MODES } }));
    this.show(ctx);
    this.review(ctx);
    await this.applyTriggerDescription(ctx);
  }

  /**
   * Asks for the lap margin a turn's worth further, gathered so that a window
   * asks once, in the direction the turns come to. The amount autofuel asks for
   * follows a moment later; no sim tells the margin itself.
   *
   * "Turn fueling on when a value changes" (#759) is for keys only: turning
   * fueling off again after each window would flood the sim.
   */
  private turnMargin(ctx: FuelDialContext, ticks: number): void {
    ctx.margin.ticks += ticks;

    if (ctx.margin.window !== null) return;

    this.sendMargin(ctx);
    ctx.margin.window = setTimeout(() => {
      ctx.margin.window = null;
      this.sendMargin(ctx);
    }, THROTTLE_WINDOW_MS);
  }

  private sendMargin(ctx: FuelDialContext): void {
    const net = ctx.margin.ticks;

    ctx.margin.ticks = 0;

    if (net === 0) return;

    this.host.logger.info("Fuel dial autofuel margin adjusted");
    this.host.logger.debug(`Lap margin ${net > 0 ? "increase" : "decrease"} (net ${net})`);
    void this.host.send(net > 0 ? "pit.fuelMargin.increase" : "pit.fuelMargin.decrease", ctx.action.id);
  }

  /** A new dial, for a lifecycle event only (#1329). */
  protected override createContext(action: IDeckActionContext, settings: FuelServiceSettings): FuelDialContext {
    const ctx: FuelDialContext = {
      settings,
      action,
      ...NO_DIAL_PRESS,
      request: new FuelDialRequest(
        {
          logger: this.host.logger,
          contextId: action.id,
          pipeline: this.pipeline,
          stepper: this.stepper,
          read: () => this.read(ctx),
          onChange: () => this.show(ctx),
        },
        settings.dial.mode,
      ),
      margin: { window: null, ticks: 0 },
      preview: null,
      // Stays on a host with no long press.
      holdPreview: NOOP_HOLD_PREVIEW,
    };

    if (__FEATURE_DIAL_EXTENDED_GESTURES__) {
      ctx.holdPreview = createHoldPreview({
        // The press's own read (`beginPress`), which the release classifies by
        // too, so the screen changes at exactly the instant it counts as long.
        thresholdMs: () => ctx.pressThresholdMs,
        onThreshold: () => this.showHoldPreview(ctx),
        onCancel: () => this.setPreview(ctx, null),
      });
    }

    return ctx;
  }

  /**
   * An existing dial keeps its settings (rule 10): only `willAppear` and
   * `didReceiveSettings` change them. A host that caches settings can deliver
   * stale ones with an input event, which would undo what Switch Mode wrote
   * (#957).
   */
  protected override refreshContext(
    ctx: FuelDialContext,
    action: IDeckActionContext,
    _settings: FuelServiceSettings,
  ): void {
    ctx.action = action;
  }

  /** The gestures of the settings the surface holds, as the release and the touch read them. */
  protected override dialGestures(ctx: FuelDialContext, _settings: FuelServiceSettings): DialGestures {
    return gestureSlots(ctx.settings.dial);
  }

  private read({ settings }: FuelDialContext): FuelReading {
    return readFuel(this.host.getState(), settings.unit);
  }

  private review(ctx: FuelDialContext): void {
    ctx.request.review(this.read(ctx));
  }

  private show({ action, request, preview }: FuelDialContext): void {
    this.host.setLocal(action.id, { dialValueLtr: request.valueLtr, preview });
  }

  private setPreview(ctx: FuelDialContext, preview: DialPendingPreview | null): void {
    ctx.preview = preview;
    this.show(ctx);
  }

  /** Draws the long-press outcome. Returns whether there was one, so that a release reverts only what was drawn. */
  private showHoldPreview(ctx: FuelDialContext): boolean {
    const preview = resolveHoldPreview(ctx.settings.dial.longPressAction, {
      reading: this.read(ctx),
      dialMode: ctx.settings.dial.mode,
      dialValueLtr: ctx.request.freshValueLtr(),
      autofuelBindingMissing: isAnyBindingMissing(FUEL_DIAL_GESTURE_COMMANDS["toggle-autofuel-mode"], ctx.settings),
    });

    if (!preview) return false;

    this.host.logger.debug(`Fuel dial hold preview: ${preview.text}`);
    this.setPreview(ctx, preview);

    return true;
  }

  private async applyTriggerDescription({ action, settings }: FuelDialContext): Promise<void> {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__ || !action.isDial()) return;

    await action.setTriggerDescription(buildTriggerDescription(settings.dial));
  }
}
