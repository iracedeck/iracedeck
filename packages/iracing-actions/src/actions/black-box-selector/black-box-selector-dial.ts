/**
 * What sets the dial of Black Box Selector apart (#808, #1585): a turn goes
 * through the boxes, through the open box's controls, or changes the selected
 * one, and a gesture can switch between the last two.
 *
 * iRacing tells neither the open box nor the selected control, so the dial's
 * screen shows what a turn does.
 */
import type { DeckTriggerDescription, IDeckActionContext, SettingsWriter, SimDialView } from "@iracedeck/deck-core";
import { svgToDataUri } from "@iracedeck/deck-core";
import z from "zod";

import { BLACK_BOX_GLOBAL_KEYS, type BlackBoxId } from "../../shared/black-box.js";
import {
  type CommandDialContext,
  type CommandDialDefinition,
  type CommandDialHost,
  CommandDialSurface,
  buildTriggerDescription as describeDial,
} from "../../shared/command-dial-surface.js";
import { dialAppearanceFields, resolveDialBoxColors } from "../../shared/dial-box.js";
import { dialPatchUpdate } from "../../shared/dial-persist.js";
import type { ResolvedDialGesture } from "../../shared/dial-release.js";
import type { Press } from "../../shared/press.js";
import { BLACK_BOX_DIAL_COMMANDS, BLACK_BOX_TURNS } from "./black-box-selector-commands.js";
import { renderBlackBoxFor } from "./black-box-selector-dial-render.js";
import {
  type DialRotation,
  ROTATIONS,
  type SwitchableRotation,
  SWITCHED_ROTATION,
} from "./black-box-selector-dial-settings.js";

/** Warm amber, as the action's keys are. */
const ACCENT = "#d4a017";

/** The boxes a gesture can open, as the key's Direct mode can. */
export const PRESS_BOXES = [
  "lap-timing",
  "standings",
  "relative",
  "fuel",
  "tires",
  "tire-info",
  "pit-stop",
  "in-car",
  "mirror",
  "radio",
  "weather",
] as const satisfies readonly BlackBoxId[];

export const GESTURE_ACTIONS = [
  "open-selected-box",
  "toggle-size",
  "toggle-control",
  "next-control",
  "previous-control",
  "switch-rotation",
  "none",
] as const;
export type GestureSlot = (typeof GESTURE_ACTIONS)[number];

/**
 * What a press and a long press do where the user never set them (#1585). A
 * dial that goes through the boxes, as every dial from before the choice does,
 * keeps doing nothing. The settings page repeats this table, and a test holds
 * the copy to it.
 */
export const ROTATION_GESTURE_DEFAULTS: Readonly<
  Record<DialRotation, { readonly pressAction: GestureSlot; readonly longPressAction: GestureSlot }>
> = {
  boxes: { pressAction: "none", longPressAction: "none" },
  "select-control": { pressAction: "toggle-control", longPressAction: "switch-rotation" },
  "adjust-control": { pressAction: "toggle-control", longPressAction: "switch-rotation" },
};

export const DialSettings = z
  .object({
    rotation: z.enum(ROTATIONS).default("boxes"),
    pressBox: z.enum(PRESS_BOXES).default("lap-timing"),
    // No default here, so that a stored `none`, the user's own choice, is told apart from a slot nobody set.
    // Read them through resolveGestures.
    pressAction: z.enum(GESTURE_ACTIONS).optional(),
    longPressAction: z.enum(GESTURE_ACTIONS).optional(),
    tapAction: z.enum(GESTURE_ACTIONS).default("none"),
    longTouchAction: z.enum(GESTURE_ACTIONS).default("none"),
    ...dialAppearanceFields,
  })
  .prefault({});

export type DialSettings = z.infer<typeof DialSettings>;

/** The gesture in each slot, or `none`. */
export interface ResolvedGestures {
  readonly press: GestureSlot;
  readonly longPress: GestureSlot;
  readonly tap: GestureSlot;
  readonly longTouch: GestureSlot;
}

/**
 * What each slot does on this dial, the one place a slot is read: an unset one
 * takes its rotation's default, and a switch on a dial with nothing to switch
 * is `none`, so that neither a sound nor a hint promises it.
 */
export function resolveGestures(dial: DialSettings): ResolvedGestures {
  const defaults = ROTATION_GESTURE_DEFAULTS[dial.rotation];
  const doing = (gesture: GestureSlot): GestureSlot =>
    gesture === "switch-rotation" && !SWITCHED_ROTATION[dial.rotation] ? "none" : gesture;

  return {
    press: doing(dial.pressAction ?? defaults.pressAction),
    longPress: doing(dial.longPressAction ?? defaults.longPressAction),
    tap: doing(dial.tapAction),
    longTouch: doing(dial.longTouchAction),
  };
}

const TURN_HINTS: Readonly<Record<DialRotation, string>> = {
  boxes: "Cycle black boxes",
  "select-control": "Select control",
  "adjust-control": "Adjust control",
};

export const BLACK_BOX_DIAL: CommandDialDefinition<DialSettings> = {
  name: "Black box",
  nameCard: { line1: "BLACK", line2: "BOX", backgroundColor: "#2a2a2a" },
  commands: BLACK_BOX_DIAL_COMMANDS,
  turned: ({ rotation }) => rotation,
  maxStepsPerTurn: 5,
  turnHint: ({ rotation }) => TURN_HINTS[rotation],
  gestureLabels: {
    "open-selected-box": "Open selected box",
    "toggle-size": "Toggle box size",
    "toggle-control": "Toggle selected control",
    "next-control": "Select next control",
    "previous-control": "Select previous control",
    "switch-rotation": "Switch Select / Adjust",
  } satisfies Record<Exclude<GestureSlot, "none">, string>,
};

/** The hints the host shows for the dial, from its current settings. */
export function buildTriggerDescription(dial: DialSettings): DeckTriggerDescription {
  return describeDial(BLACK_BOX_DIAL, dial, resolveGestures(dial));
}

/** What the dial's screen shows: during a hold, what the release would switch it to. */
export type BlackBoxDialView = SimDialView<DialSettings, SwitchableRotation | null, SwitchableRotation | null>;

/** The view of the action's dials, but for how it parses its settings. */
export const blackBoxDialView: Required<Pick<BlackBoxDialView, "needs" | "view" | "draw">> = {
  // During the hold it warns as it will once the release has switched.
  needs: ({ rotation }, pending) => BLACK_BOX_TURNS[pending ?? rotation],
  view: (_ird, _dial, pending) => pending ?? null,
  draw: (pending, { rotation, colors }, { canvas, bindingMissing }) =>
    svgToDataUri(
      renderBlackBoxFor(canvas, rotation, pending, { colors: resolveDialBoxColors(colors, ACCENT), bindingMissing }),
    ),
};

export class BlackBoxDial extends CommandDialSurface<DialSettings, SwitchableRotation> {
  constructor(host: CommandDialHost<SwitchableRotation>) {
    super(BLACK_BOX_DIAL, host);
  }

  /**
   * An input's own settings don't count: a host that hands back what it stored
   * before a switch would undo it.
   */
  protected override refreshContext(ctx: CommandDialContext<DialSettings>, action: IDeckActionContext): void {
    ctx.action = action;
  }

  protected override dialGestures({ dial }: CommandDialContext<DialSettings>): ResolvedGestures {
    return resolveGestures(dial);
  }

  protected override gesturePress(dial: DialSettings, gesture: string): Press | null {
    // As the key's Direct mode: one tap, which closes the box where it is open already.
    if (gesture === "open-selected-box") return { binding: BLACK_BOX_GLOBAL_KEYS[dial.pressBox] };

    return super.gesturePress(dial, gesture);
  }

  protected override async runGesture(
    ctx: CommandDialContext<DialSettings>,
    gesture: string,
    write: SettingsWriter,
  ): Promise<void> {
    if (gesture === "switch-rotation") await this.switchRotation(ctx, write);
    else await super.runGesture(ctx, gesture, write);
  }

  protected override previewOf({ dial }: CommandDialContext<DialSettings>): SwitchableRotation | null {
    if (resolveGestures(dial).longPress !== "switch-rotation") return null;

    return SWITCHED_ROTATION[dial.rotation] ?? null;
  }

  /** A release that switches draws the new look itself: the old one would flash between the preview and it. */
  protected override endPreview(ctx: CommandDialContext<DialSettings>, gesture: ResolvedDialGesture): void {
    if (gesture === "switch-rotation") this.dropPreview(ctx);
    else super.endPreview(ctx, gesture);
  }

  /** Switches between selecting and changing a control, and stores it, so that it survives a restart. */
  private async switchRotation(ctx: CommandDialContext<DialSettings>, write: SettingsWriter): Promise<void> {
    const previous = ctx.dial.rotation;
    const next = SWITCHED_ROTATION[previous];

    if (!next) return;

    // Before anything is awaited: a second press while the write is under way switches back.
    ctx.dial = { ...ctx.dial, rotation: next };

    const written = write(dialPatchUpdate({ rotation: { from: previous, to: next, accepts: ROTATIONS } }));

    await Promise.all([written, this.applyTriggerDescription(ctx)]);
    this.renewPreview(ctx);
  }

  /** A hold goes on through a change, and its release goes by the new settings: so does what it shows. */
  protected override renewPreview(ctx: CommandDialContext<DialSettings>): void {
    this.host.setPreview(ctx.action.id, ctx.isPreviewing ? this.previewOf(ctx) : null);
  }
}
