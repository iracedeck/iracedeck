import type {
  IDeckDidReceiveSettingsEvent,
  IDeckKeyDownEvent,
  IDeckWillAppearEvent,
  IDeckWillDisappearEvent,
  SimDialView,
  SimKeyView,
} from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";

import type { CommandDialHost } from "../../shared/command-dial-surface.js";
import { DualSurfaceAction, type SettingsEvent } from "../../shared/dual-surface-action.js";
import type { Press } from "../../shared/press.js";
import {
  getReplayBusyLook,
  registerReplayBusySurface,
  type ReplayBusyLook,
} from "../../shared/replay-busy-indicator.js";
import { replayBusyDialMark, replayBusyKeyMark } from "../../shared/replay-busy-mark.js";
import { REPLAY_MARKERS_COMMANDS } from "./replay-markers-commands.js";
import { type MarkerDialHold, ReplayMarkersDialSurface } from "./replay-markers-dial-surface.js";
import { addedText, type MarkerDialLocal, type MarkerDialShown, markersDialView } from "./replay-markers-dial-view.js";
import {
  drawKey,
  keyNeeds,
  type MarkerKeyLocal,
  type MarkerKeyShown,
  showKey,
  sparesIncidents,
} from "./replay-markers-key-view.js";
import {
  parseReplayMarkersSettings,
  type ReplayMarkersDialSettings,
  type ReplayMarkersMode,
  type ReplayMarkersSettings,
} from "./replay-markers-settings.js";

/**
 * @internal Exported for testing
 *
 * How long a key or a dial says that a marker was added or deleted.
 */
export const CONFIRMATION_FLASH_MS = 1_000;

const isStep = (mode: ReplayMarkersMode): mode is "next" | "previous" => mode === "next" || mode === "previous";

export const REPLAY_MARKERS_UUID = "com.iracedeck.sd.core.replay-markers" as const;

/**
 * Replay Markers (#1162): marks a moment of the recording and jumps back to it,
 * with a key or a dial (#1230). It draws from the markers in the neutral state
 * and asks for the rest (#714).
 */
export class ReplayMarkers extends DualSurfaceAction<ReplayMarkersSettings, MarkerDialHold> {
  protected override readonly dialSurface = new ReplayMarkersDialSurface(this.dialHost());

  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    // A jump outlives the key it was pressed on, so a key coming back shows how far its own has come.
    startingLocal: (contextId, { mode }) =>
      isStep(mode) ? { busy: replayBusyKeyMark(getReplayBusyLook(contextId, true)) } : undefined,
    needs: keyNeeds,
    view: showKey,
    draw: drawKey,
  } satisfies SimKeyView<ReplayMarkersSettings, MarkerKeyShown, MarkerKeyLocal>;

  protected override readonly dialView: SimDialView = {
    readSettings: (stored) => this.parseSettings(stored).dial,
    startingLocal: (contextId) => ({ mark: replayBusyDialMark(getReplayBusyLook(contextId, true)) }),
    ...markersDialView,
  } satisfies SimDialView<ReplayMarkersDialSettings, MarkerDialShown, MarkerDialLocal>;

  /** What ends each registration with the replay busy indicator (#1437). */
  private readonly busyRegistrations = new Map<string, () => void>();
  /** What ends each flash. */
  private readonly flashes = new Map<string, NodeJS.Timeout>();

  constructor(logger?: ILogger) {
    super({ parse: parseReplayMarkersSettings }, logger);
  }

  override async onWillAppear(ev: IDeckWillAppearEvent<ReplayMarkersSettings>): Promise<void> {
    await super.onWillAppear(ev);
    this.followProgress(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<ReplayMarkersSettings>): Promise<void> {
    await super.onDidReceiveSettings(ev);
    this.endFlash(ev.action.id);
    this.followProgress(ev);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<ReplayMarkersSettings>): Promise<void> {
    const { id } = ev.action;

    this.endFlash(id);
    this.busyRegistrations.get(id)?.();
    this.busyRegistrations.delete(id);
    await super.onWillDisappear(ev);
  }

  override async onKeyDown(ev: IDeckKeyDownEvent<ReplayMarkersSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);
    const { id } = ev.action;
    const shown = this.getViewShown(id) as MarkerKeyShown | undefined;

    this.logger.info("Key down received");
    this.logger.debug(`mode=${settings.mode}, key shows ${shown?.look ?? "nothing"}`);

    if (!shown || shown.mode !== settings.mode) {
      this.logger.debug("The key doesn't show this mode yet; ignoring");

      return;
    }

    // What the key shows, never a fresh look (#1454): the key can lag the
    // replay a little, and one that said Add must not delete.
    if (shown.look === "add" || shown.look === "delete") await this.changeFromKey(id, shown.look, settings);
    // Not awaited: a step can wait for a search to land, and it never rejects.
    else void this.sendIntent(REPLAY_MARKERS_COMMANDS[shown.look].intent, { origin: { contextId: id } });
  }

  protected override dialHost(): ReplayMarkersDialSurface["host"] {
    const host: CommandDialHost<MarkerDialHold> = super.dialHost();

    return {
      ...host,
      getState: () => this.simState(),
      send: (press, contextId, steps) => this.turnDial(press, contextId, steps),
      setPreview: (contextId, hold) => this.updateLocal(contextId, { isHeld: hold !== null }),
      change: (contextId, what, dial) => this.changeFromDial(contextId, what, dial),
    };
  }

  /** Not awaited, as a key's step isn't: a further turn goes on from where this one leads. */
  private async turnDial(press: Press, contextId: string, steps?: number): Promise<void> {
    if (!("intent" in press)) return;

    const isNext = press.intent === "replay.nextMarker";

    void this.sendIntent(isNext ? "replay.nextMarker" : "replay.previousMarker", {
      origin: { contextId, isDial: true, isRepeat: true },
      steps,
    });
  }

  private async changeFromKey(
    contextId: string,
    look: "add" | "delete",
    { mode, secondsBack, deleteWindow }: ReplayMarkersSettings,
  ): Promise<void> {
    const isDone =
      look === "add"
        ? await this.add(contextId, secondsBack)
        : await this.delete(contextId, deleteWindow, sparesIncidents(this.simState(), mode));

    if (isDone) {
      this.flash(contextId, { flash: { confirmation: look === "add" ? "added" : "deleted", look } });
    }
  }

  private async changeFromDial(
    contextId: string,
    what: "add" | "delete",
    { secondsBack, deleteWindow }: ReplayMarkersDialSettings,
  ): Promise<void> {
    if (what === "delete") {
      if (await this.delete(contextId, deleteWindow, false)) this.flash(contextId, { flash: "DELETED" });

      return;
    }

    const at = this.simState()?.replay.markers?.at;

    if (!(await this.add(contextId, secondsBack))) return;

    const markers = this.simState()?.replay.markers;

    if (at !== undefined && markers) this.flash(contextId, { flash: addedText(markers, at, secondsBack) });
  }

  private async add(contextId: string, secondsBack: number): Promise<boolean> {
    return (await this.sendIntent("replay.addMarker", { origin: { contextId }, value: secondsBack })) === "sent";
  }

  private async delete(contextId: string, within: number, sparesIncidents: boolean): Promise<boolean> {
    const value = { within, sparesIncidents };

    return (await this.sendIntent("replay.deleteMarker", { origin: { contextId }, value })) === "sent";
  }

  private flash(contextId: string, change: MarkerKeyLocal | MarkerDialLocal): void {
    this.endFlash(contextId);
    this.updateLocal(contextId, change);
    this.flashes.set(
      contextId,
      setTimeout(() => {
        this.flashes.delete(contextId);
        this.updateLocal(contextId, { flash: undefined });
      }, CONFIRMATION_FLASH_MS),
    );
  }

  private endFlash(contextId: string): void {
    clearTimeout(this.flashes.get(contextId));
    this.flashes.delete(contextId);
  }

  /**
   * Shows how far the context's own jump has come, for what can jump: every dial
   * and a key that steps. The new registration goes in before the old one ends,
   * so what is on the screen carries over.
   */
  private followProgress({ action, payload }: SettingsEvent<ReplayMarkersSettings>): void {
    const { id } = action;
    const endPrevious = this.busyRegistrations.get(id);
    const isDial = action.isDial();
    const show = (look: ReplayBusyLook): void =>
      this.updateLocal(id, isDial ? { mark: replayBusyDialMark(look) } : { busy: replayBusyKeyMark(look) });

    if (isDial || isStep(this.parseSettings(payload.settings).mode)) {
      this.busyRegistrations.set(id, registerReplayBusySurface({ token: id, drawsWorking: true, redraw: show }));
      // The first image has the mark already (`startingLocal`): this is for a change since, which nobody told of.
      show(getReplayBusyLook(id));
    } else {
      this.busyRegistrations.delete(id);
    }

    endPrevious?.();
  }

  /** Changes some of what is remembered for a key's or a dial's screen, and leaves the rest. */
  private updateLocal(contextId: string, change: MarkerKeyLocal | MarkerDialLocal): void {
    this.setViewLocal(contextId, { ...(this.getViewLocal(contextId) as object | undefined), ...change });
  }
}
