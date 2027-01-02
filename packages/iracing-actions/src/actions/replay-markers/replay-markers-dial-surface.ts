/**
 * The dial of Replay Markers (#1230): turning jumps from marker to marker, as
 * many on as it turned, and its gestures add and delete one. What its screen
 * shows is `replay-markers-dial-view.ts`'s.
 */
import type { SimState } from "@iracedeck/sim-contract";

import {
  type CommandDialContext,
  type CommandDialDefinition,
  type CommandDialHost,
  CommandDialSurface,
} from "../../shared/command-dial-surface.js";
import { REPLAY_MARKERS_DIAL_COMMANDS } from "./replay-markers-commands.js";
import { longPressOutcome } from "./replay-markers-dial-view.js";
import type { ReplayMarkersDialSettings } from "./replay-markers-settings.js";

/** What its screen can show of a hold: that there is one. */
export type MarkerDialHold = true;

export interface MarkersDialHost extends CommandDialHost<MarkerDialHold> {
  /** The sim now. */
  getState(): SimState | null;
  /** Adds or deletes a marker, and says so on the dial's screen. */
  change(contextId: string, what: "add" | "delete", dial: ReplayMarkersDialSettings): Promise<void>;
}

/** @internal Exported for testing */
export const MARKERS_DIAL: CommandDialDefinition<ReplayMarkersDialSettings> = {
  name: "Replay markers",
  nameCard: { line1: "REPLAY", line2: "MARKERS", backgroundColor: "#2a3a4a" },
  commands: REPLAY_MARKERS_DIAL_COMMANDS,
  turned: () => "step",
  // However fast it spins it is one jump, to the last marker it reached.
  maxStepsPerTurn: Number.POSITIVE_INFINITY,
  turnHint: () => "Next / previous marker",
  gestureLabels: { add: "Add marker", delete: "Delete marker" },
};

export class ReplayMarkersDialSurface extends CommandDialSurface<ReplayMarkersDialSettings, MarkerDialHold> {
  constructor(protected override readonly host: MarkersDialHost) {
    super(MARKERS_DIAL, host);
  }

  protected override async runGesture(
    ctx: CommandDialContext<ReplayMarkersDialSettings>,
    gesture: string,
  ): Promise<void> {
    if (gesture === "add" || gesture === "delete") await this.host.change(ctx.action.id, gesture, ctx.dial);
  }

  protected override previewOf({ dial }: CommandDialContext<ReplayMarkersDialSettings>): MarkerDialHold | null {
    const markers = this.host.getState()?.replay.markers;

    return markers && longPressOutcome(markers, dial) !== null ? true : null;
  }
}
