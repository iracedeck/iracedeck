/**
 * The dial of Camera Controls (#803, #714): what a turn and each gesture asks
 * for, which hold its screen previews, and Auto Group on a gesture. What the
 * screen shows is `camera-dial-view.ts`'s.
 */
import type { SettingsWriter } from "@iracedeck/deck-core";

import {
  type CommandDialContext,
  type CommandDialDefinition,
  type CommandDialHost,
  CommandDialSurface,
} from "../../shared/command-dial-surface.js";
import { gestureSlots } from "../../shared/dial-surface-base.js";
import type { Press } from "../../shared/press.js";
import { CAMERA_DIAL_GESTURE_COMMANDS, CAMERA_DIAL_TURN_COMMANDS } from "./camera-controls-commands.js";
import type { DialMode, DialSettings } from "./camera-dial-settings.js";
import { PREVIEWED_LONG_PRESS } from "./camera-dial-view.js";

const TURN_HINT: Record<DialMode, string> = {
  camera: "Cameras",
  "sub-camera": "Sub-Cameras",
  "car-number": "Cars by Number",
  "race-position": "Cars by Position",
  "track-order": "Cars by Track Order",
  driving: "Driving Cameras",
};

export const CAMERA_DIAL: CommandDialDefinition<DialSettings> = {
  name: "Camera",
  nameCard: { line1: "CAMERA", line2: "CONTROLS", backgroundColor: "#2a3a4a" },
  commands: { ...CAMERA_DIAL_TURN_COMMANDS, ...CAMERA_DIAL_GESTURE_COMMANDS },
  turned: ({ mode }) => mode,
  // A camera has to come up before the next one can be told, and a fast spin sends more events anyway.
  maxStepsPerTurn: 1,
  turnHint: ({ mode }) => `Cycle ${TURN_HINT[mode]}`,
  gestureLabels: {
    "focus-my-car": "Focus My Car",
    "change-camera": "Change Camera",
    "focus-on-leader": "Focus on Leader",
    "focus-on-incident": "Focus on Incident",
    "focus-on-most-exciting": "Focus on Most Exciting",
    "auto-group": "Auto Group on/off",
  },
};

/** The modes that walk a list of cars, as many as the dial was turned, with one switch (#1840). */
const WALKS_CARS: ReadonlySet<DialMode> = new Set<DialMode>(["car-number", "race-position"]);

/**
 * Whether a dial offers Auto Group on/off on a slot this host can fire (#1656):
 * a knob has its press alone. A dial that runs the automation and no longer
 * offers it has no way left to stop it.
 */
export function dialOffersAutoGroup(dial: DialSettings): boolean {
  if (!__FEATURE_DIAL_EXTENDED_GESTURES__) return dial.pressAction === "auto-group";

  return Object.values(gestureSlots(dial)).includes("auto-group");
}

/** A hold past its threshold; what it leads to is read when the screen is drawn. */
export type CameraDialHold = "held";

export interface CameraDialHost extends CommandDialHost<CameraDialHold> {
  /** Auto Group on or off for this dial, with the dial's own list. */
  toggleAutoGroup(contextId: string, dial: DialSettings): void;
}

export class CameraDialSurface extends CommandDialSurface<DialSettings, CameraDialHold> {
  constructor(protected override readonly host: CameraDialHost) {
    super(CAMERA_DIAL, host);
  }

  /** Whether the dial is held past its threshold with a long press its screen can preview. */
  isPreviewing(contextId: string): boolean {
    return this.contextsState.get(contextId)?.isPreviewing ?? false;
  }

  protected override maxStepsPerTurn(dial: DialSettings): number {
    return WALKS_CARS.has(dial.mode) ? Number.POSITIVE_INFINITY : super.maxStepsPerTurn(dial);
  }

  protected override turnPress(dial: DialSettings, isClockwise: boolean): Press | null {
    return super.turnPress(dial, isClockwise !== dial.reverseRotation);
  }

  protected override async runGesture(
    ctx: CommandDialContext<DialSettings>,
    gesture: string,
    write: SettingsWriter,
  ): Promise<void> {
    if (gesture === "auto-group") this.host.toggleAutoGroup(ctx.action.id, ctx.dial);
    else await super.runGesture(ctx, gesture, write);
  }

  protected override previewOf({ dial }: CommandDialContext<DialSettings>): CameraDialHold | null {
    return PREVIEWED_LONG_PRESS.has(dial.longPressAction) ? "held" : null;
  }
}
