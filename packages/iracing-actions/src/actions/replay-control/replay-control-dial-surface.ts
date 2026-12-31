/**
 * The dial of Replay Control (#714, #1316): carries out its turns and presses,
 * times the long press whose outcome its screen shows, and follows how far its
 * own jump has come. What it turns and does is in the tables beside this file,
 * and what it draws in `replay-control-dial-view.ts`.
 */
import { createHoldPreview, type HoldPreview, type IDeckActionContext, NOOP_HOLD_PREVIEW } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { CommandOrigin, SimState } from "@iracedeck/sim-contract";

import { renderDialNameIcon } from "../../shared/dial-name-icon.js";
import {
  type DialGestures,
  type DialPressState,
  NO_DIAL_PRESS,
  ReleaseDialSurfaceBase,
} from "../../shared/dial-surface-base.js";
import {
  getReplayBusyLook,
  registerReplayBusySurface,
  type ReplayBusyLook,
} from "../../shared/replay-busy-indicator.js";
import { replayBusyDialMark } from "../../shared/replay-busy-mark.js";
import {
  type ActiveGesture,
  gestureIsJump,
  type GestureRequest,
  GESTURES,
  longPressOf,
  resolveDialGesture,
} from "./replay-control-dial-gestures.js";
import { DIAL_MODES, speedOf, type TurnRequest } from "./replay-control-dial-modes.js";
import type { ReplayControlDialSettings } from "./replay-control-dial-settings.js";
import { buildTriggerDescription, canAct, type ReplayDialLocal } from "./replay-control-dial-view.js";

/** Of the card the deck's own app shows for the dial: the panel of the action's keys. */
const NAME_CARD_BACKGROUND = "#2a3a4a";

/** What the dial can ask the sim for. */
export type ReplayDialRequest = TurnRequest | GestureRequest;

/** What the surface needs from its action. */
export interface ReplayControlDialHost {
  readonly logger: ILogger;
  setDialNameCard(action: IDeckActionContext, image: string): void;
  /** The sim now. */
  getState(): SimState | null;
  /** Asks the sim for something. `isStillWanted` is for a switch of the camera, which can have to wait. */
  send(request: ReplayDialRequest, origin: CommandOrigin, isStillWanted: () => boolean): Promise<unknown>;
  /** Changes what is remembered for the dial's screen. */
  setLocal(contextId: string, local: ReplayDialLocal): void;
}

interface ReplayDialContext extends DialPressState {
  action: IDeckActionContext;
  dial: ReplayControlDialSettings;
  isHeld: boolean;
  /** Arms the timer at the long-press threshold and takes its outcome off the screen on release. */
  holdPreview: HoldPreview;
  /** Ends the dial's registration with the busy indicator. */
  endBusy: () => void;
  /** Whether the last input that moved the replay was a jump, which its screen shows being worked on; `null` before one. */
  lastWasJump: boolean | null;
}

/** Whether the screen shows work going on for a dial that has not been touched. */
const startsAsJump = ({ mode, pressAction }: ReplayControlDialSettings): boolean =>
  DIAL_MODES[mode].turnIsJump || gestureIsJump(pressAction);

export class ReplayControlDialSurface extends ReleaseDialSurfaceBase<ReplayDialContext, ReplayControlDialSettings> {
  constructor(protected override readonly host: ReplayControlDialHost) {
    super();
  }

  /** What a dial that has just appeared or has new settings shows of a jump: one goes on without its dial. */
  startingLocal(contextId: string, dial: ReplayControlDialSettings): ReplayDialLocal {
    const isJump = this.contextsState.get(contextId)?.lastWasJump ?? startsAsJump(dial);

    return { isHeld: false, mark: replayBusyDialMark(getReplayBusyLook(contextId, isJump)) };
  }

  async willAppear(action: IDeckActionContext, dial: ReplayControlDialSettings): Promise<void> {
    const ctx = this.ensureContext(action, dial);

    this.host.setDialNameCard(
      action,
      renderDialNameIcon({ line1: "REPLAY", line2: "CONTROL", backgroundColor: NAME_CARD_BACKGROUND }),
    );
    await this.takeSettings(ctx);
  }

  willDisappear(actionId: string): void {
    const ctx = this.contextsState.get(actionId);

    if (!ctx) return;

    // The context is gone, so there is nothing to put back on its screen.
    ctx.holdPreview.dispose();
    ctx.endBusy();
    this.forgetContext(actionId);
  }

  async didReceiveSettings(action: IDeckActionContext, dial: ReplayControlDialSettings): Promise<void> {
    const ctx = this.ensureContext(action, dial);

    // The long press may be what has changed: one held under the old settings is void.
    ctx.holdPreview.dispose();
    ctx.isHeld = false;
    await this.takeSettings(ctx);
  }

  rotate(action: IDeckActionContext, dial: ReplayControlDialSettings, ticks: number, pressed: boolean): void {
    const ctx = this.inputContext(action, dial, "rotate");

    if (!ctx) return;

    if (pressed) {
      ctx.rotatedWhilePressed = true;
      // The release will do nothing, so its outcome goes at once.
      ctx.holdPreview.rotated();
      this.endHold(ctx);
    }

    if (ticks === 0) return;

    const mode = DIAL_MODES[ctx.dial.mode];
    const state = this.host.getState();

    if (!canAct(state, mode)) {
      this.host.logger.debug(`Dial ${ctx.dial.mode}: no replay to move and no sim to switch the camera of`);

      return;
    }

    const request = mode.turn(ticks, state, ctx.dial);

    if (request === null) {
      this.host.logger.debug(`Dial ${ctx.dial.mode}: nowhere to go that way (ticks=${ticks})`);

      return;
    }

    // One that only moves the camera leaves the work of the one before it on the screen.
    if (!mode.worksLive) this.noteInput(ctx, mode.turnIsJump);

    this.host.logger.info("Replay control dial rotated");
    this.host.logger.debug(`${ctx.dial.mode}, ticks=${ticks}`);
    this.send(ctx, request, true);
  }

  down(action: IDeckActionContext, dial: ReplayControlDialSettings): void {
    const ctx = this.inputContext(action, dial, "down");

    if (!ctx) return;

    // A press whose release never came can have left its hold behind.
    this.endHold(ctx);
    this.beginPress(ctx);
    // This timer only draws: what the press was is decided when it ends.
    ctx.holdPreview.down();
  }

  up(actionId: string): void {
    const ctx = this.contextsState.get(actionId);

    if (!ctx) return;

    // First, since a release that does nothing has to take the outcome off the screen too.
    ctx.holdPreview.up();
    this.endHold(ctx);

    const kind = this.endPress(ctx);

    if (kind === null || kind === "push-turn") return;

    const isLong = kind === "long";

    this.startGesture(ctx, isLong ? "longPress" : "press", isLong ? "long-pressed" : "pressed");
  }

  touchTap(action: IDeckActionContext, dial: ReplayControlDialSettings, hold: boolean): void {
    if (!__FEATURE_DIAL_EXTENDED_GESTURES__) return;

    const ctx = this.inputContext(action, dial, "touchTap");

    if (!ctx) return;

    this.startGesture(ctx, hold ? "longTouch" : "tap", hold ? "long touch" : "tap");
  }

  protected override createContext(action: IDeckActionContext, dial: ReplayControlDialSettings): ReplayDialContext {
    const ctx: ReplayDialContext = {
      action,
      dial,
      ...NO_DIAL_PRESS,
      isHeld: false,
      holdPreview: NOOP_HOLD_PREVIEW,
      endBusy: () => {},
      lastWasJump: null,
    };

    if (__FEATURE_DIAL_EXTENDED_GESTURES__) {
      ctx.holdPreview = createHoldPreview({
        // The threshold the release is judged by, so the screen changes at the very moment it counts as long.
        thresholdMs: () => ctx.pressThresholdMs,
        onThreshold: () => this.startHold(ctx),
        onCancel: () => this.endHold(ctx),
      });
    }

    return ctx;
  }

  protected override refreshContext(
    ctx: ReplayDialContext,
    action: IDeckActionContext,
    dial: ReplayControlDialSettings,
  ): void {
    ctx.action = action;
    ctx.dial = dial;
  }

  protected override dialGestures(_ctx: ReplayDialContext, dial: ReplayControlDialSettings): Slots {
    const inMode = (gesture: ReplayControlDialSettings["pressAction"]) => resolveDialGesture(gesture, dial.mode);

    return {
      press: inMode(dial.pressAction),
      longPress: longPressOf(dial),
      tap: inMode(dial.tapAction),
      longTouch: inMode(dial.longTouchAction),
    };
  }

  private async takeSettings(ctx: ReplayDialContext): Promise<void> {
    this.followProgress(ctx);

    if (!__FEATURE_DIAL_EXTENDED_GESTURES__ || !ctx.action.isDial()) return;

    await ctx.action.setTriggerDescription(buildTriggerDescription(ctx.dial));
  }

  private startGesture(ctx: ReplayDialContext, slot: keyof Slots, how: string): void {
    const gesture = this.dialGestures(ctx, ctx.dial)[slot];

    if (gesture === null) return;

    this.host.logger.info(`Replay control dial ${how}`);
    this.host.logger.debug(`Gesture: ${gesture}`);

    const state = this.host.getState();

    if (!canAct(state, GESTURES[gesture])) {
      this.host.logger.debug(`Dial ${gesture}: no replay to move and no sim to switch the camera of`);

      return;
    }

    // One that moves no replay leaves the work of the one before it on the screen: the camera's, and
    // turning a paused replay round.
    const movesReplay = !GESTURES[gesture].worksLive && !(gesture === "reverse" && speedOf(state) === 0);

    if (movesReplay) this.noteInput(ctx, gestureIsJump(gesture));

    this.send(ctx, GESTURES[gesture].request(state), false);
  }

  private send(ctx: ReplayDialContext, request: ReplayDialRequest, isRepeat: boolean): void {
    const contextId = ctx.action.id;

    void this.host.send(
      request,
      { contextId, isDial: true, isRepeat },
      // The very dial, not only its place: one that left and came back is another.
      () => this.contextsState.get(contextId) === ctx,
    );
  }

  /** @returns Whether the hold has anything to show, now or later while it lasts */
  private startHold(ctx: ReplayDialContext): boolean {
    const gesture = longPressOf(ctx.dial);

    if (gesture === null || !GESTURES[gesture].outcome) return false;

    ctx.isHeld = true;
    this.show(ctx);

    return true;
  }

  private endHold(ctx: ReplayDialContext): void {
    if (!ctx.isHeld) return;

    ctx.isHeld = false;
    this.show(ctx);
  }

  /** Before the input goes out, so that the first word of how it is getting on finds the dial ready for it. */
  private noteInput(ctx: ReplayDialContext, isJump: boolean): void {
    if (ctx.lastWasJump === isJump) return;

    ctx.lastWasJump = isJump;
    this.followProgress(ctx);
  }

  private followProgress(ctx: ReplayDialContext): void {
    const endPrevious = ctx.endBusy;

    ctx.endBusy = registerReplayBusySurface({
      token: ctx.action.id,
      drawsWorking: ctx.lastWasJump ?? startsAsJump(ctx.dial),
      redraw: (look) => this.show(ctx, look),
    });
    // The new registration first: ending the old one alone would forget a "not done" on the screen.
    endPrevious();
    this.show(ctx);
  }

  private show(ctx: ReplayDialContext, look: ReplayBusyLook = getReplayBusyLook(ctx.action.id)): void {
    this.host.setLocal(ctx.action.id, { isHeld: ctx.isHeld, mark: replayBusyDialMark(look) });
  }
}

/** The four slots, each with the gesture it makes in the dial's mode. */
type Slots = DialGestures & Readonly<Record<keyof DialGestures, ActiveGesture | null>>;
