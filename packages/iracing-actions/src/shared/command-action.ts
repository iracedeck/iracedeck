/**
 * The base of an action whose keys look the same whatever the sim says and
 * send one thing, and whose dial steps something (#2146). What each mode sends
 * is read from its tables of commands, so a mode is declared once.
 */
import {
  getDualPressThresholdMs,
  type IDeckKeyDownEvent,
  type ModeNeeds,
  type PressShape,
  type SimDialView,
  type SimKeyView,
  svgToDataUri,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import type { SimState } from "@iracedeck/sim-contract";

import { type CommandDialDefinition, type CommandDialSettings, CommandDialSurface } from "./command-dial-surface.js";
import { renderDialBox, resolveDialBoxColors } from "./dial-box.js";
import { DualSurfaceAction, type DualSurfaceSettings, type StoredSettings } from "./dual-surface-action.js";
import { pressOf } from "./press.js";
import { type KeyFace, staticKeyView } from "./static-key.js";

/** The dash box on a dial's screen. */
export interface CommandDialBox<D extends CommandDialSettings> {
  readonly look: (dial: D) => {
    readonly abbr: string;
    /** The box's border, label and value, unless the user chose other colours (#811). */
    readonly color: string;
    /** The size of the name where there is no value, as a share of the box. */
    readonly identityLabelScale?: number;
  };
  /** The value turned. Left out or `""`, the box shows its name alone: no sim reports it. */
  readonly value?: (ird: SimState | null, dial: D) => string;
}

/** What sets one such action apart. */
export interface CommandActionDefinition<S extends DualSurfaceSettings> extends StoredSettings<S> {
  readonly key: {
    /** What the key's mode sends; `null` for one that sends the sim nothing. */
    readonly needs: (settings: S) => ModeNeeds | null;
    readonly face: (settings: S) => KeyFace;
    /** Whether what the key asks for lasts for as long as it is held; left out, no mode's does. */
    readonly isHeld?: (settings: S) => boolean;
  };
  readonly dial: CommandDialDefinition<S["dial"]>;
  readonly box: CommandDialBox<S["dial"]>;
}

/** The view of an action's dials, but for how it parses its settings. */
export function commandDialView<D extends CommandDialSettings>(
  its: CommandDialDefinition<D>,
  box: CommandDialBox<D>,
): Required<Pick<SimDialView<D, string, never>, "needs" | "view" | "draw">> {
  return {
    needs: (dial) => its.commands[its.turned(dial)],
    view: (ird, dial) => box.value?.(ird, dial) ?? "",
    draw: (value, dial, { canvas, bindingMissing }) => {
      const { color, ...look } = box.look(dial);

      return svgToDataUri(
        renderDialBox(canvas, { ...look, value, colors: resolveDialBoxColors(dial.colors, color), bindingMissing }),
      );
    },
  };
}

export abstract class CommandAction<S extends DualSurfaceSettings> extends DualSurfaceAction<S> {
  protected override readonly keyView: SimKeyView;
  protected override readonly dialView: SimDialView;
  protected override readonly dialSurface: CommandDialSurface<S["dial"]>;

  protected constructor(
    private readonly its: CommandActionDefinition<S>,
    logger?: ILogger,
  ) {
    super(its, logger);

    this.keyView = staticKeyView<S>({ readSettings: (stored) => this.parseSettings(stored), ...its.key });
    this.dialView = {
      readSettings: (stored: unknown) => this.parseSettings(stored).dial,
      ...commandDialView<S["dial"]>(its.dial, its.box),
    } satisfies SimDialView<S["dial"], string, never>;
    this.dialSurface = this.createDialSurface(its.dial);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<S>): Promise<void> {
    this.logger.info("Key down received");

    await this.pressKey(ev.action.id, this.parseSettings(ev.payload.settings));
  }

  /** The press shape of a key press (#269): a hold for a mode that lasts as long, and otherwise a tap. */
  keyPressShape(ev: IDeckKeyDownEvent<S>): PressShape {
    return this.isHeld(this.parseSettings(ev.payload.settings))
      ? { kind: "hold", thresholdMs: getDualPressThresholdMs() }
      : { kind: "tap" };
  }

  /** Sends what the key's mode asks for. A subclass does what a mode does that sends nothing. */
  protected async pressKey(contextId: string, settings: S): Promise<void> {
    const press = pressOf(this.its.key.needs(settings), settings);

    if (press) await this.sendPress(press, contextId, { isHeld: this.isHeld(settings) });
  }

  /** The action's own dial surface. Called while the action is being built, so it reads no field of a subclass. */
  protected createDialSurface(its: CommandDialDefinition<S["dial"]>): CommandDialSurface<S["dial"]> {
    return new CommandDialSurface<S["dial"]>(its, this.dialHost());
  }

  private isHeld(settings: S): boolean {
    return this.its.key.isHeld?.(settings) === true;
  }
}
