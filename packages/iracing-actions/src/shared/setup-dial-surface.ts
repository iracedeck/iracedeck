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
import { type DeckTriggerDescription, type SimDialView, svgToDataUri } from "@iracedeck/deck-core";
import type { ModeCommands, PlainIntent, SimState } from "@iracedeck/sim-contract";

import type { ToggleState } from "../icons/status-bar.js";
import {
  type CommandDialContext,
  type CommandDialDefinition,
  type CommandDialHost,
  type CommandDialSettings,
  CommandDialSurface,
  buildTriggerDescription as describeDial,
} from "./command-dial-surface.js";
import { renderDialBox, resolveDialBoxColors } from "./dial-box.js";
import type { DialPendingPreview } from "./dial-preview.js";
import type { Press } from "./press.js";
import { readingOf, type SetupAdjustments, type UnitsPreference } from "./setup-modes.js";
import { formatViewValue } from "./setup-view.js";

/** The settings under an action's `dial` key that every setup action has. */
export interface SetupDialSettings extends CommandDialSettings {
  readonly setting: string;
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

/** The same dial in the terms every dial that sends something shares. */
function commandDialOf(its: SetupDialDefinition): CommandDialDefinition<SetupDialSettings> {
  return {
    name: its.name,
    nameCard: { line1: "SETUP", ...its.nameCard },
    commands: its.commands,
    turned: ({ setting }) => setting,
    maxStepsPerTurn: 1,
    turnHint: ({ setting }) => `Adjust ${its.modes[setting].label}`,
    gestureLabels: Object.fromEntries(Object.entries(its.gestures).map(([gesture, { label }]) => [gesture, label])),
  };
}

/** The hints the host shows for the dial, from its current settings. */
export function buildTriggerDescription(its: SetupDialDefinition, dial: SetupDialSettings): DeckTriggerDescription {
  return describeDial(commandDialOf(its), dial);
}

export type SetupDialContext<D extends SetupDialSettings> = CommandDialContext<D>;

/** What the surface needs from its action. */
export interface SetupDialHost extends CommandDialHost<SetupDialPreview> {
  /** The sim now: a long press's preview comes from a timer. */
  getState(): SimState | null;
}

/** The dial of one setup action, whose turns step its {@link SetupDialDefinition.adjustments}. */
export class SetupDialSurface<D extends SetupDialSettings = SetupDialSettings> extends CommandDialSurface<
  D,
  SetupDialPreview
> {
  constructor(
    private readonly setup: SetupDialDefinition,
    protected override readonly host: SetupDialHost,
  ) {
    super(commandDialOf(setup), host);
  }

  protected override turnPress({ setting }: D, isClockwise: boolean): Press {
    return { intent: this.setup.adjustments[setting].steps[isClockwise ? "increase" : "decrease"] };
  }

  protected override gesturePress(_dial: D, gesture: string): Press | null {
    const intent = this.setup.gestures[gesture]?.intent;

    return intent ? { intent } : null;
  }

  protected override previewOf(ctx: SetupDialContext<D>): SetupDialPreview | null {
    const { dial } = ctx;
    const { longPress } = this.dialGestures(ctx, dial);
    const outcome = this.setup.gestures[longPress ?? "none"]?.outcome?.(this.host.getState(), dial.setting);

    return outcome ? { ...outcome, color: accentOf(this.setup, dial).value } : null;
  }
}
