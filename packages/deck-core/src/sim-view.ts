/**
 * How an action says what its keys and dials show, and the one check that
 * decides for all of them whether to draw (#714, decisions 24 to 26).
 *
 * An action declares a {@link SimKeyView} and, for a dial, a
 * {@link SimDialView}. {@link SimViews} keeps one record per key or dial on a
 * device and, after every change of the sim's state, asks in this order:
 *
 * 1. Is every value the view read last time the same? Then nothing runs.
 * 2. If not, the view runs on the newest state, at most ten times a second for
 *    a key. The last change always gets its turn.
 * 3. Are the view and the look the same as last time? Then nothing is drawn.
 *
 * New settings, a global setting and a key that has just appeared always draw.
 */
import type { ILogger } from "@iracedeck/logger";
import type { SimState } from "@iracedeck/sim-contract";
import { isDeepStrictEqual } from "node:util";

import type { CommonSettings } from "./common-settings.js";
import type { DialCanvasProfile } from "./dial-canvas.js";
import { IconUpdateThrottle } from "./icon-update-throttle.js";
import { NotedState } from "./noted-state.js";
import { isAnyBindingMissing, type ModeNeeds } from "./sim-commander.js";
import { getSimState, onSimStateChange } from "./sim-state.js";
import type { DrawnTitleOverrides } from "./title-settings.js";
import { resolveTitleTemplate, titleHasTemplate } from "./title-template.js";

/** The settings every key has that say how it looks. */
type LookSettings = Partial<
  Pick<ReturnType<typeof CommonSettings.parse>, "borderOverrides" | "colorOverrides" | "graphicOverrides"> & {
    titleOverrides: DrawnTitleOverrides;
  }
>;

/** What `BaseAction` knows about every key: how the user wants it to look, the title's templates filled in, and the warning. */
export interface KeyLook extends LookSettings {
  /** Whether a binding the key's mode needs is not set. */
  readonly bindingMissing: boolean;
}

/** What `BaseAction` knows about every dial. */
export interface DialLook {
  /** The screen to draw for. */
  readonly canvas: DialCanvasProfile;
  /** Whether a binding the dial's mode needs is not set. */
  readonly bindingMissing: boolean;
}

/**
 * What {@link SimView.onState} may change: what the action itself remembers for
 * this key. It may be kept, for a timer that ends a flash: once the key has
 * gone or has new settings it does nothing.
 */
export interface LocalHandle<Local> {
  readonly contextId: string;
  /** What is remembered now; `undefined` until something is. */
  readonly local: Local | undefined;
  setLocal(next: Local): void;
}

/**
 * What a key or a dial shows and how it is drawn. `Shown` is the few plain
 * values the image depends on; `Local` is what the action itself remembers,
 * such as a flash that is on.
 */
export interface SimView<Settings, Shown, Local, Look> {
  /** The context's stored settings, parsed. Called again only when they change. */
  readSettings(stored: unknown): Settings;
  /**
   * What is remembered from the first image on, for a key that has just
   * appeared or has new settings: something that goes on without the key, such
   * as a press still being worked on. Left out, nothing is.
   */
  startingLocal?(contextId: string, settings: Settings): Local | undefined;
  /**
   * What the mode needs of the sim, for the missing-binding warning; `null` for
   * nothing. A mode whose need depends on the car puts what decides it in
   * `Shown` and reads it here.
   */
  needs?(settings: Settings, shown: Shown): ModeNeeds | null;
  /** Synchronous and pure: no clock, no other source. `ird` can't be kept. */
  view(ird: SimState | null, settings: Settings, local: Local | undefined): Shown;
  /** The image, from these three alone and the plugin-wide settings. */
  draw(shown: Shown, settings: Settings, look: Look): string;
  /**
   * Runs on every update in which a value it read has changed, without the
   * limit on drawing. `previous` is the state it ran on last. For a key that
   * has just appeared or has new settings the two are the same.
   */
  onState?(ird: SimState | null, previous: SimState | null, settings: Settings, key: LocalHandle<Local>): void;
}

export type SimKeyView<Settings = unknown, Shown = unknown, Local = unknown> = SimView<Settings, Shown, Local, KeyLook>;
export type SimDialView<Settings = unknown, Shown = unknown, Local = unknown> = SimView<
  Settings,
  Shown,
  Local,
  DialLook
>;

/** The view of one key or dial, and which of the two it is. */
export type Surface =
  | { readonly kind: "key"; readonly view: SimKeyView }
  | {
      readonly kind: "dial";
      readonly view: SimDialView;
      /** The dial's own screen, or `null` for one without. Asked at every drawing. */
      readonly canvas: () => DialCanvasProfile | null;
    };

export interface SimViewsOptions {
  /** Read at each use: an action may set its logger after construction. */
  readonly logger: () => ILogger;
  /** Sends a changed image on its way. Must not throw. */
  readonly show: (contextId: string, image: string) => void;
}

/** What can fail apart from the rest of a view. */
type ViewPart = "settings" | "onState" | "drawing";

/** One key or dial on a device. */
interface OpenView {
  readonly contextId: string;
  readonly surface: Surface;
  stored: unknown;
  settings: unknown;
  local: unknown;
  /** What `view` read last. */
  viewed: NotedState<SimState> | null;
  /** What `onState` read last, and the state it ran on. */
  watched: NotedState<SimState> | null;
  watchedState: SimState | null;
  /** What was drawn last; `null` until something was, and while whatever comes next has to be. */
  drawn: { readonly shown: unknown; readonly look: KeyLook | DialLook } | null;
  /** Whether the device refused the last image, so that the next change of the state sends one again. */
  isUnsent: boolean;
  /** While `true` a drawing is coming anyway, so a change in `local` asks for none of its own. */
  isSettling: boolean;
  /** The parts whose last run failed, so that one that keeps failing warns once. */
  readonly failed: Set<ViewPart>;
  /** Another object for every appearance and for new settings: what was handed out before then is void. */
  era: object;
}

export class SimViews {
  private readonly views = new Map<string, OpenView>();
  private readonly throttle = new IconUpdateThrottle();
  private endUpdates: (() => void) | null = null;

  constructor(private readonly options: SimViewsOptions) {}

  has(contextId: string): boolean {
    return this.views.has(contextId);
  }

  /** The contexts of every dial. */
  dials(): string[] {
    return [...this.views.values()].filter(({ surface }) => surface.kind === "dial").map(({ contextId }) => contextId);
  }

  /** Starts a key or dial that has appeared, afresh, and draws it. `null` when it can't be drawn. */
  open(contextId: string, surface: Surface, stored: unknown): string | null {
    this.close(contextId);

    const view: OpenView = {
      contextId,
      surface,
      stored: undefined,
      settings: undefined,
      local: undefined,
      viewed: null,
      watched: null,
      watchedState: null,
      drawn: null,
      isUnsent: false,
      isSettling: false,
      failed: new Set(),
      era: {},
    };

    this.views.set(contextId, view);
    this.endUpdates ??= onSimStateChange(() => this.update());

    return this.takeSettings(view, stored);
  }

  close(contextId: string): void {
    if (!this.views.delete(contextId)) return;

    this.throttle.clear(contextId);

    if (this.views.size === 0) {
      this.endUpdates?.();
      this.endUpdates = null;
    }
  }

  /**
   * Draws the context with new settings, and forgets what the action remembered
   * under the old ones, so that a preview or a flash they started isn't drawn
   * once more; the view may say what it starts with instead. `null` when the
   * context is not open or can't be drawn.
   */
  receiveSettings(contextId: string, stored: unknown): string | null {
    const view = this.views.get(contextId);

    if (!view) return null;

    view.local = undefined;
    view.era = {};

    return this.takeSettings(view, stored);
  }

  /** Whether `stored` is not the object the context was drawn with. */
  hasNewSettings(contextId: string, stored: unknown): boolean {
    const view = this.views.get(contextId);

    return view !== undefined && view.stored !== stored;
  }

  /** Draws the context whatever has changed: a plugin-wide setting may have. `null` as for {@link receiveSettings}. */
  redraw(contextId: string): string | null {
    const view = this.views.get(contextId);

    return view ? this.drawAfresh(view) : null;
  }

  /** The same within the limit on drawing, sent as a change of the state's is. */
  redrawSoon(contextId: string): void {
    const view = this.views.get(contextId);

    if (!view) return;

    view.drawn = null;
    this.schedule(view);
  }

  /** The image last drawn never reached the device. */
  noteUnsent(contextId: string): void {
    const view = this.views.get(contextId);

    if (!view) return;

    view.drawn = null;
    view.isUnsent = true;
  }

  /** Something the look depends on may have changed outside the state: checks it within the limit on drawing. */
  checkLook(contextId: string): void {
    const view = this.views.get(contextId);

    if (view) this.schedule(view);
  }

  local(contextId: string): unknown {
    return this.views.get(contextId)?.local;
  }

  /** Changes what the action remembers for the context, and draws at once if that shows. */
  setLocal(contextId: string, next: unknown): void {
    const view = this.views.get(contextId);

    if (!view || Object.is(view.local, next)) return;

    view.local = next;

    if (!view.isSettling) this.showIfChanged(view);
  }

  private takeSettings(view: OpenView, stored: unknown): string | null {
    view.stored = stored;
    view.isSettling = true;

    try {
      const definition = view.surface.view;

      view.settings = definition.readSettings(stored);
      view.local = definition.startingLocal?.(view.contextId, view.settings);
      view.failed.delete("settings");

      const state = getSimState();

      this.runOnState(view, state, state);
    } catch (error) {
      this.reportFailure(view, "settings", error);
    } finally {
      view.isSettling = false;
    }

    return this.drawAfresh(view);
  }

  /** After a change of the state. */
  private update(): void {
    const state = getSimState();

    for (const view of [...this.views.values()]) {
      if (view.watched && !view.watched.isSameIn(state)) this.runOnState(view, state, view.watchedState);

      if (view.isUnsent || !view.viewed?.isSameIn(state)) this.schedule(view);
    }
  }

  private schedule(view: OpenView): void {
    this.throttle.schedule(view.contextId, () => this.showIfChanged(view));
  }

  private showIfChanged(view: OpenView): void {
    const image = this.draw(view);

    if (image !== null) this.options.show(view.contextId, image);
  }

  private runOnState(view: OpenView, state: SimState | null, previousState: SimState | null): void {
    const definition = view.surface.view;

    if (!definition.onState) return;

    const { era } = view;
    const isCurrent = (): boolean => this.views.get(view.contextId) === view && view.era === era;
    const now = new NotedState(state);
    const previous = previousState === state ? now : new NotedState(previousState);

    try {
      definition.onState(now.reading, previous.reading, view.settings, {
        contextId: view.contextId,
        get local() {
          return isCurrent() ? view.local : undefined;
        },
        setLocal: (next) => {
          if (isCurrent()) this.setLocal(view.contextId, next);
        },
      });
      view.failed.delete("onState");
    } catch (error) {
      this.reportFailure(view, "onState", error);
    } finally {
      now.close();
      previous.close();

      // A value read only from the previous state is one it waits for as well.
      if (previous !== now) now.adopt(previous);

      view.watched = now;
      view.watchedState = state;
    }
  }

  /** The image whatever has changed, now or, if it can't be drawn now, the next time it can. */
  private drawAfresh(view: OpenView): string | null {
    view.drawn = null;

    return this.draw(view);
  }

  /** The image, or `null` when nothing it shows has changed or it can't be drawn. */
  private draw(view: OpenView): string | null {
    const noted = new NotedState(getSimState());

    view.isUnsent = false;

    try {
      const { surface, settings } = view;
      const shown = this.runView(view, noted);
      const look = this.lookOf(view, shown);

      if (look === null) return null;

      if (view.drawn && isDeepStrictEqual(view.drawn, { shown, look })) {
        view.failed.delete("drawing");

        return null;
      }

      const image =
        surface.kind === "key"
          ? surface.view.draw(shown, settings, look as KeyLook)
          : surface.view.draw(shown, settings, look as DialLook);

      view.drawn = { shown, look };
      view.failed.delete("drawing");

      return image;
    } catch (error) {
      this.reportFailure(view, "drawing", error);

      return null;
    }
  }

  private runView(view: OpenView, noted: NotedState<SimState>): unknown {
    // Set before it runs: one that throws runs again once a value it got to has changed.
    view.viewed = noted;

    try {
      return view.surface.view.view(noted.reading, view.settings, view.local);
    } finally {
      noted.close();
    }
  }

  private lookOf({ surface, settings }: OpenView, shown: unknown): KeyLook | DialLook | null {
    const needs = surface.view.needs?.(settings, shown) ?? null;
    const bindingMissing = needs !== null && isAnyBindingMissing(needs, settings);

    if (surface.kind === "dial") {
      const canvas = surface.canvas();

      return canvas && { canvas, bindingMissing };
    }

    const { borderOverrides, colorOverrides, graphicOverrides, titleOverrides } = settings as LookSettings;
    const text = titleOverrides?.titleText;

    return {
      borderOverrides,
      colorOverrides,
      graphicOverrides,
      titleOverrides:
        text && titleHasTemplate(text)
          ? { ...titleOverrides, resolvedText: resolveTitleTemplate(text) }
          : titleOverrides,
      bindingMissing,
    };
  }

  private reportFailure(view: OpenView, part: ViewPart, error: unknown): void {
    const line = `Drawing context ${view.contextId} failed: ${String(error)}`;

    if (view.failed.has(part)) {
      this.options.logger().debug(line);
    } else {
      this.options.logger().warn(line);
    }

    view.failed.add(part);
  }
}
