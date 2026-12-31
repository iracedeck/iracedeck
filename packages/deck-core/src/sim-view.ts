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
 * 3. Are the view and the look the same as last time? Then nothing is drawn,
 *    and an image that comes out the same is not sent.
 *
 * What the user's own text reads of the state, in its title or its `texts`, is
 * part of question 1 (decision 27). Text with an older template name is looked
 * at again at every template refresh, within the same limit.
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
import { subscribeTemplateRefresh, unsubscribeTemplateRefresh } from "./sim-connection.js";
import { getSimState, onSimStateChange } from "./sim-state.js";
import { type ResolvedText, resolveViewText } from "./template-context.js";
import type { DrawnTitleOverrides } from "./title-settings.js";
import { titleHasTemplate } from "./title-template.js";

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
  readSettings(stored: unknown, contextId: string): Settings;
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

/** A key's view. `Texts` names the texts of the user's own it shows, if any. */
export interface SimKeyView<
  Settings = unknown,
  Shown = unknown,
  Local = unknown,
  Texts extends string = string,
> extends Omit<SimView<Settings, Shown, Local, KeyLook>, "draw"> {
  /**
   * Text the user wrote for the key beside its title. Templates in it are
   * filled in as a title's are, and a value in one that changes draws the key
   * again.
   */
  texts?(settings: Settings): Readonly<Record<Texts, string>>;
  /** As every view's, and from the filled-in {@link SimKeyView.texts}. */
  draw(shown: Shown, settings: Settings, look: KeyLook, texts: Readonly<Record<Texts, ResolvedText>>): string;
}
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

type ResolvedTexts = Readonly<Record<string, ResolvedText>>;

/** What an image was made from, and the image. */
interface Drawn {
  readonly from: { readonly shown: unknown; readonly look: KeyLook | DialLook; readonly texts: ResolvedTexts };
  readonly image: string;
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
  /** What the title and the texts read of `ird` last; `null` for a dial. */
  resolved: NotedState<SimState> | null;
  /** What was drawn last; `null` until something was, and while whatever comes next has to be. */
  drawn: Drawn | null;
  /** What the newest image was drawn from, whatever comes next; `undefined` before the first. */
  shown: unknown;
  /** Whether the device refused the last image, so that the next change of the state sends one again. */
  isUnsent: boolean;
  /** While `true` a drawing is coming anyway, so a change in `local` asks for none of its own. */
  isSettling: boolean;
  /** The parts whose last run failed, so that one that keeps failing warns once. */
  readonly failed: Set<ViewPart>;
  /** Another object for every appearance and for new settings: what was handed out before then is void. */
  era: object;
}

/** How many {@link SimViews} there have been, for a refresh id of each one's own. */
let viewSets = 0;

export class SimViews {
  private readonly views = new Map<string, OpenView>();
  private readonly throttle = new IconUpdateThrottle();
  private endUpdates: (() => void) | null = null;
  /** The contexts whose title or texts can change with `ird` the same. */
  private readonly followers = new Set<string>();
  private readonly refreshId = `simViews:${++viewSets}`;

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
      resolved: null,
      drawn: null,
      shown: undefined,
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

    this.followTemplates(contextId, false);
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

  local(contextId: string): unknown {
    return this.views.get(contextId)?.local;
  }

  /** What the context's newest image was drawn from; `undefined` before the first. */
  shown(contextId: string): unknown {
    return this.views.get(contextId)?.shown;
  }

  /**
   * Changes what the action remembers for the context, and draws if that shows:
   * a key at once, a dial within the limit on drawing, since a fast spin
   * changes it more often than a dial's screen may be sent an image.
   */
  setLocal(contextId: string, next: unknown): void {
    const view = this.views.get(contextId);

    if (!view || Object.is(view.local, next)) return;

    view.local = next;

    if (view.isSettling) return;

    if (view.surface.kind === "dial") this.schedule(view);
    else this.showIfChanged(view);
  }

  private takeSettings(view: OpenView, stored: unknown): string | null {
    view.stored = stored;
    view.isSettling = true;

    try {
      const definition = view.surface.view;

      view.settings = definition.readSettings(stored, view.contextId);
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

      if (view.isUnsent || !view.viewed?.isSameIn(state) || !this.isTextSameIn(view, state)) this.schedule(view);
    }
  }

  /** One that follows the templates is asked at their refresh, which this update brings as well. */
  private isTextSameIn({ contextId, resolved }: OpenView, state: SimState | null): boolean {
    return this.followers.has(contextId) || resolved === null || resolved.isSameIn(state);
  }

  /** Has the context's text resolved again at every template refresh, or no longer. */
  private followTemplates(contextId: string, follows: boolean): void {
    if (this.followers.has(contextId) === follows) return;

    if (!follows) {
      this.followers.delete(contextId);

      if (this.followers.size === 0) unsubscribeTemplateRefresh(this.refreshId);

      return;
    }

    this.followers.add(contextId);

    if (this.followers.size === 1) {
      subscribeTemplateRefresh(this.refreshId, () => {
        for (const id of [...this.followers]) {
          const view = this.views.get(id);

          if (view) this.schedule(view);
        }
      });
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
    const state = getSimState();
    const noted = new NotedState(state);

    view.isUnsent = false;

    try {
      const { surface, settings } = view;
      const shown = this.runView(view, noted);
      const { title, texts } = this.resolveTexts(view, state);
      const look = this.lookOf(view, shown, title);

      if (look === null) return null;

      const from = { shown, look, texts };

      if (view.drawn && isDeepStrictEqual(view.drawn.from, from)) {
        view.failed.delete("drawing");

        return null;
      }

      const image =
        surface.kind === "key"
          ? surface.view.draw(shown, settings, look as KeyLook, texts)
          : surface.view.draw(shown, settings, look as DialLook);

      const isSame = view.drawn?.image === image;

      view.drawn = { from, image };
      view.shown = shown;
      view.failed.delete("drawing");

      return isSame ? null : image;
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

  /** `title` is the title's text with its templates filled in, `null` for one without any. */
  private lookOf({ surface, settings }: OpenView, shown: unknown, title: string | null): KeyLook | DialLook | null {
    const needs = surface.view.needs?.(settings, shown) ?? null;
    const bindingMissing = needs !== null && isAnyBindingMissing(needs, settings);

    if (surface.kind === "dial") {
      const canvas = surface.canvas();

      return canvas && { canvas, bindingMissing };
    }

    const { borderOverrides, colorOverrides, graphicOverrides, titleOverrides } = settings as LookSettings;

    return {
      borderOverrides,
      colorOverrides,
      graphicOverrides,
      titleOverrides: title === null ? titleOverrides : { ...titleOverrides, resolvedText: title },
      bindingMissing,
    };
  }

  /** Fills in the templates of a key's title and of its view's own texts, noting what they read. */
  private resolveTexts(view: OpenView, state: SimState | null): { title: string | null; texts: ResolvedTexts } {
    const { surface, settings } = view;

    if (surface.kind === "dial") return { title: null, texts: {} };

    const titleText = (settings as LookSettings).titleOverrides?.titleText;
    const ownTexts = surface.view.texts?.(settings) ?? {};
    const noted = new NotedState(state);
    let follows = false;

    const resolve = (typed: string): ResolvedText => {
      const { text, hasSource, followsTemplates } = resolveViewText(typed, noted.reading);

      follows ||= followsTemplates;

      return { text, hasSource };
    };

    const title = titleText && titleHasTemplate(titleText) ? resolve(titleText).text : null;
    const texts = Object.fromEntries(Object.entries(ownTexts).map(([name, typed]) => [name, resolve(typed)]));

    noted.close();
    view.resolved = noted;
    this.followTemplates(view.contextId, follows);

    return { title, texts };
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
