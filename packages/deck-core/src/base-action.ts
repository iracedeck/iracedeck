/**
 * Base Action for Deck Devices
 *
 * Platform-agnostic abstract base class for deck device actions with:
 * - SVG image management, through one funnel every key image passes
 * - The dial-screen funnel every dial frame and name card passes (#1670)
 * - The two looks the key funnel draws, each decided per key: the disconnected
 *   look by {@link BaseAction.showsDisconnected} (#1599), then the deprecation
 *   badge by {@link BaseAction.showsDeprecation} (#1813)
 * - Flag overlay support (flashes flag colors when race flags are active)
 */
import { type Deprecation, matchDeprecations } from "@iracedeck/app-constants";
import {
  applyOverlays,
  deprecationOverlay,
  disconnectedOverlay,
  type OverlayBuilder,
  svgToDataUri,
} from "@iracedeck/icon-composer";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { getGlobalSettings, onGlobalSettingsChange } from "@iracedeck/settings";
import type { SimState } from "@iracedeck/sim-contract";

import {
  ContextSettings,
  type ContextSettingsUpdater,
  type FirstAppearanceFields,
  type SeedOptions,
} from "./context-settings.js";
import { CORNER_BADGE_SCALE, DIAL_NAME_CARD, type DialCanvasProfile } from "./dial-canvas.js";
import {
  EffectiveSettingsChannel,
  type EffectiveSettingsPublishEvent,
  type EffectiveSettingsValues,
} from "./effective-settings-channel.js";
import { IconUpdateThrottle } from "./icon-update-throttle.js";
import { getPluginVersion, isPluginConfigInitialized } from "./plugin-config.js";
import {
  getSimConnection,
  type OverlayFlag,
  type SimConnection,
  subscribeTemplateRefresh,
  unsubscribeTemplateRefresh,
} from "./sim-connection.js";
import { getSimState } from "./sim-state.js";
import { type SimDialView, type SimKeyView, SimViews, type Surface } from "./sim-view.js";
import { stampSeed } from "./stamp-seed.js";
import { resolveTitleTemplate, titleHasTemplate } from "./title-template.js";
import type {
  IDeckActionContext,
  IDeckActionHandler,
  IDeckDialDownEvent,
  IDeckDialRotateEvent,
  IDeckDialUpEvent,
  IDeckDidReceiveSettingsEvent,
  IDeckEvent,
  IDeckKeyDownEvent,
  IDeckKeyUpEvent,
  IDeckSendToPluginEvent,
  IDeckTouchTapEvent,
  IDeckWillAppearEvent,
  IDeckWillDisappearEvent,
} from "./types.js";

/**
 * Union of event types that have an action property supporting isKey()
 * Note: WillDisappearEvent is excluded as its action may not support isKey()
 */
type KeyCompatibleEvent<T> = IDeckWillAppearEvent<T> | IDeckDidReceiveSettingsEvent<T> | IDeckEvent<T>;

/**
 * The decorations a dial frame was sent with (#1813), one flag per look the
 * dial funnel draws. A record rather than a boolean so #1671 adds
 * `disconnected` beside `deprecated`; the comparison reads every key.
 */
interface DialDecorations {
  /** The deprecation badge, top-right (#1813). */
  readonly deprecated: boolean;
}

/**
 * A live dial context's newest frame, as its surface asked for it (#1813): the
 * context, the UNDECORATED image and the decorations it was sent with, so a
 * change of look can re-send the frame on screen decorated afresh.
 * `decorations` is `null` when the newest send of this frame failed, so what
 * is on screen is not known; the next refresh then re-sends it whatever it
 * decides. `attempt` names that newest send, so the failure of an older one
 * (of this frame or another) leaves the record alone.
 */
interface DialFrameRecord {
  readonly action: IDeckActionContext;
  readonly image: string;
  readonly decorations: DialDecorations | null;
  /** The token of the newest send of this record, from {@link BaseAction}'s per-instance counter. */
  readonly attempt: number;
}

/**
 * Whether two decoration records draw the same looks, over every key either
 * holds. An unknown look (`null`) is the same as nothing, so it is always
 * re-sent.
 */
function sameDecorations(a: DialDecorations | null, b: DialDecorations | null): boolean {
  if (a === null || b === null) return false;

  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof DialDecorations>;

  return [...keys].every((key) => a[key] === b[key]);
}

/**
 * Stored context info for refreshing images
 */
interface ContextEntry {
  action: IDeckActionContext;
  svg: string;
  /** Optional callback to regenerate the SVG (for global color updates) */
  regenerate?: () => string;
}

/**
 * Abstract base class for deck device actions.
 *
 * Features:
 * - Provides `setKeyImage(ev, svg)` / `updateKeyImage(contextId, svg)` for
 *   setting images. Every key image this class sends — those two, the
 *   regenerate reconcile, the global-settings refresh, the flag-overlay restore
 *   and the title-template watcher — goes through `decorateKeyImage`, which
 *   draws over the image, in this order and in one pass, the disconnected look
 *   when {@link BaseAction.showsDisconnected} is true for that context (#1599)
 *   and the deprecation badge when {@link BaseAction.showsDeprecation} is
 *   (#1813). Each decision is asked on its own, so one that throws costs only
 *   its own look. The stored original is always the undecorated image.
 * - Provides the dial-screen funnel, `setDialImage(action, image)` for every
 *   frame of a dial's own screen and `setDialNameCard(action, image)` for its
 *   static name card. Every dial-screen draw goes through one of the two
 *   (#1670), so a decision about dial screens — #1671's disconnected look,
 *   #1813's badge — is made once, in `setDialImage`. It draws the deprecation
 *   badge top-right at the canvas's {@link CORNER_BADGE_SCALE}, and records
 *   each live dial's newest undecorated frame with the decorations it was sent
 *   with, so {@link BaseAction.refreshDialDecorations} can re-send it when the
 *   look changes (a global or per-dial settings change), and only then.
 * - Holds the deprecation rules of the action UUID it was registered under,
 *   handed to it once by {@link BaseAction.setDeprecations} before the adapter
 *   registers it, so deck-core knows the mechanism and not the registry.
 * - Keeps each live context's newest raw settings
 *   ({@link BaseAction.getContextSettings}): what the host last delivered or
 *   what the plugin last wrote. A per-key decision such as "does this key's
 *   mode need the sim" reads that key's own settings rather than one value
 *   shared by every key of the action, and every write goes through
 *   {@link BaseAction.updateSettings}, which merges onto them and never
 *   writes over a newer change (#1761), or, for a key it only adds, through
 *   {@link BaseAction.seedSettings}, which also holds it for the rest of the
 *   appearance and refuses a result that is not add-only (#1794). The
 *   `addedWithVersion` stamp is such a seed.
 * - Draws the keys and dials of an action that declares a
 *   {@link BaseAction.keyView} or {@link BaseAction.dialView} (#714): on
 *   appearing, on new settings, on a plugin-wide setting, and after a change
 *   of the sim's state only when what the key shows has changed
 *   (`sim-view.ts`). An action without one draws for itself.
 *
 * @template T - The settings type for this action
 */
export abstract class BaseAction<T = Record<string, unknown>> implements IDeckActionHandler<T> {
  /**
   * Logger instance - subclasses can override with a scoped logger
   */
  protected logger: ILogger;

  /**
   * Per-instance storage: contextId -> { action, svg }
   * Used to refresh images when the global settings or the sim's presence change
   */
  private contexts = new Map<string, ContextEntry>();

  /**
   * Each live context's newest raw settings, write-through (#1599, #1761):
   * set by `onWillAppear` and `onDidReceiveSettings` and by every
   * {@link updateSettings} or {@link seedSettings} write, dropped on
   * `onWillDisappear`, with the writes parked behind a newer settings event
   * and the seeds held for the appearance (#1824, #1794): a subclass may await
   * before calling `super`, so an appear or settings change whose appearance
   * has already ended is ignored, and a disappear is ignored only when the
   * record belongs to a later appearance that is still current; a record an
   * ended appearance left behind takes no write until the current
   * appearance's appear or settings change replaces it.
   */
  private readonly contextSettings = new ContextSettings(() => this.logger);

  /**
   * The effective-settings exchange with each context's Property Inspector
   * (#1864): it answers a PI's request from {@link effectiveSettings} and
   * pushes a change through {@link publishEffectiveSettings}; reset on
   * `onWillAppear`, dropped on `onWillDisappear`.
   */
  private readonly effectiveSettingsChannel = new EffectiveSettingsChannel(
    () => this.logger,
    (contextId) => this.effectiveSettings(contextId),
  );

  /** The deprecation rules of this instance's action UUID (#1813); empty until {@link setDeprecations}. */
  private deprecations: readonly Deprecation[] = [];

  /**
   * Each live dial context's newest frame (#1813): set by {@link setDialImage}
   * for a context {@link contextSettings} holds, dropped on `onWillDisappear`.
   */
  private readonly dialFrames = new Map<string, DialFrameRecord>();

  /**
   * The newest dial send's token (#1813): every send of {@link setDialImage}
   * and {@link refreshDialDecorations} takes the next one, so a send is told
   * apart from another of the same frame and look.
   */
  private dialSendAttempt = 0;

  /**
   * What this action's keys show, taken from the sim's state (#714). With it
   * the base class does all their drawing, and the action never sets a key
   * image itself.
   */
  protected readonly keyView?: SimKeyView;

  /** {@link keyView} for this action's dials. */
  protected readonly dialView?: SimDialView;

  /** The keys and dials drawn from {@link keyView} and {@link dialView}. */
  private readonly simViews = new SimViews({
    logger: () => this.logger,
    show: (contextId, image) => this.showViewImage(contextId, image),
  });

  /** The device side of each context in {@link simViews}. */
  private readonly viewContexts = new Map<string, IDeckActionContext>();

  /** Contexts with flag overlay enabled (settings.flagsOverlay === true) */
  protected flagOverlayContexts = new Set<string>();

  /** Contexts currently displaying a flag color (image output gated) */
  protected flagOverlayActive = new Set<string>();

  /** Shared flash timer for all overlay contexts */
  private flagFlashTimer: ReturnType<typeof setInterval> | null = null;

  /** Auto-stop timer that ends the flash visual after the configured duration */
  private flagFlashAutoStopTimer: ReturnType<typeof setTimeout> | null = null;

  /** Current active flags from the sim connection */
  private currentFlags: readonly OverlayFlag[] = [];

  /** Flash tick counter — even ticks show flag, odd ticks show original */
  private flagFlashTick = 0;

  /** Shared sim-connection subscription ID */
  private flagTelemetrySubId: string | null = null;

  /** Last flag state key for change detection */
  private lastFlagStateKey = "";

  /** Contexts whose user-entered title contains a template: contextId -> raw template text (issue #899) */
  private titleTemplateContexts = new Map<string, string>();

  /** Last resolved title per templated context, for change detection */
  private lastResolvedTitles = new Map<string, string>();

  /** Shared template-refresh subscription ID for title templates */
  private titleTemplateSubId: string | null = null;

  /**
   * Caps each templated title's refresh at 10 Hz per context (issue #493
   * pattern). Since #1339 it gates template resolution as well as the
   * re-render, so a title asks for a template context at most on the leading
   * and trailing edge of each window rather than on every tick.
   */
  private readonly titleTemplateThrottle = new IconUpdateThrottle();

  private static readonly FLAG_FLASH_INTERVAL_MS = 500;
  private static readonly FLAG_SUBSCRIPTION_PREFIX = "__flag_overlay__";
  private static flagSubscriptionCounter = 0;
  private static readonly TITLE_TEMPLATE_SUBSCRIPTION_PREFIX = "__title_template__";
  private static titleTemplateSubscriptionCounter = 0;

  constructor(logger: ILogger = silentLogger) {
    this.logger = logger;

    // Subscribe to global settings changes to refresh overlays and re-render colors.
    // Constructor side-effect: needed because action instances are created once
    // at plugin startup and must react to settings changes throughout their lifetime.
    // Order matters: regenerate SVGs first, then push updated images to device.
    // Dials last: one with a view is drawn again, and then each is re-sent only
    // where its decorations changed (#1813).
    onGlobalSettingsChange(() => {
      this.onGlobalSettingsUpdated();
      this.refreshAllImages();

      for (const contextId of this.simViews.dials()) this.simViews.redrawSoon(contextId);

      this.refreshDialDecorations();
    });
  }

  /**
   * Called when global settings change. Re-generates icons for contexts
   * that have a regenerate callback registered.
   */
  protected onGlobalSettingsUpdated(): void {
    for (const [_contextId, entry] of this.contexts) {
      if (!entry.regenerate) continue;

      try {
        const newSvg = entry.regenerate();
        entry.svg = newSvg;
      } catch {
        // regenerate failed, keep existing svg
      }
    }
  }

  /**
   * Register a callback to regenerate the SVG for a context when global colors change.
   * Call this after setKeyImage() in your updateDisplay method.
   *
   * Registration also reconciles immediately (issue #642): `setKeyImage()` computes its
   * SVG, awaits the (potentially slow, e.g. rasterization) `setImage()` call, and only
   * *then* does the caller register this callback — so a global-settings arrival that
   * lands during that await is invisible to `onGlobalSettingsUpdated`, which skips
   * contexts with no `regenerate` yet, and the stale (e.g. binding-missing-warning) icon
   * ships until the next `willAppear`. Re-running `regenerate()` right here, synchronously
   * with registration, closes that window by picking up whatever state won the race.
   *
   * @param contextId - The action context ID
   * @param regenerate - Function that returns the new SVG data URI
   */
  protected setRegenerateCallback(contextId: string, regenerate: () => string): void {
    const entry = this.contexts.get(contextId);

    if (!entry) return;

    entry.regenerate = regenerate;

    try {
      const newSvg = regenerate();

      if (newSvg === entry.svg) return;

      entry.svg = newSvg;

      // Skip contexts with active flag overlay, same gate as updateKeyImage/refreshAllImages.
      if (this.flagOverlayActive.has(contextId)) return;

      this.resendKeyImage(contextId, entry.action, newSvg, "reconcile image");
    } catch {
      // regenerate failed, keep existing svg
    }
  }

  /**
   * Push every stored key image again, decorated for its context's current
   * state — after the global settings change, and when a subclass's state
   * behind {@link showsDisconnected} changes (the sim's presence). Contexts
   * showing a flag-overlay frame are skipped; the flash's restore decorates
   * them when it ends.
   *
   * @param only - When given, only the contexts it returns `true` for are
   *   pushed, so a change that cannot alter some keys' images skips them. A
   *   throw from it pushes that context anyway, as an unfiltered refresh would.
   */
  protected refreshAllImages(only?: (contextId: string) => boolean): void {
    for (const [contextId, { action, svg }] of this.contexts) {
      // Skip contexts with active flag overlay
      if (this.flagOverlayActive.has(contextId)) continue;

      if (only && !this.isIncluded(only, contextId)) continue;

      this.resendKeyImage(contextId, action, svg, "refresh image");
    }
  }

  /**
   * Sends a stored key image, decorated for its context's current state, with
   * no caller to hear of a failure: it is logged, and a view's image is noted
   * as unsent, so the next update sends it again.
   */
  private resendKeyImage(contextId: string, action: IDeckActionContext, svg: string, purpose: string): void {
    action.setImage(this.decorateKeyImage(contextId, svg)).catch((err: unknown) => {
      this.simViews.noteUnsent(contextId);
      this.logger.warn(`Failed to ${purpose} for context ${contextId}: ${err}`);
    });
  }

  /** A {@link refreshAllImages} filter's answer for one context; `true` when the filter throws. */
  private isIncluded(only: (contextId: string) => boolean, contextId: string): boolean {
    try {
      return only(contextId);
    } catch (err) {
      this.logger.debug(`refreshAllImages: filter failed for context ${contextId}, pushing it anyway: ${err}`);

      return true;
    }
  }

  /**
   * Whether this context's key shows the disconnected look (#1599). `false`
   * here; `ConnectionStateAwareAction` answers from the setting, the sim's
   * presence and the context's mode. Asked on every image this class sends,
   * so it must be cheap and must not send images itself.
   *
   * @param contextId - The context whose image is being sent
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected showsDisconnected(contextId: string): boolean {
    return false;
  }

  /**
   * Registration-time: hand this instance the deprecation rules of the action
   * UUID it is registered under (#1813). Called once by the plugin's
   * registration, before the adapter registers the instance, so the first
   * image is already decided against them; a frozen copy is kept. deck-core
   * holds only the mechanism: the registry lives in `@iracedeck/app-constants`
   * and the caller filters it by UUID.
   *
   * @param rules - The rules whose `actionUuids` name this instance's UUID
   */
  setDeprecations(rules: readonly Deprecation[]): void {
    this.deprecations = Object.freeze([...rules]);
  }

  /**
   * Whether this context shows the deprecation badge on a surface (#1813):
   * the "Show deprecation badges" setting is on and a rule matches the
   * context's OWN raw settings, so two keys of one action on different modes
   * decide independently. With no rules it answers `false` before reading
   * any setting. Asked on every image the funnel sends, so it stays cheap and
   * sends nothing itself.
   *
   * @param contextId - The context whose image is being sent
   * @param surface - The surface the image is for
   */
  protected showsDeprecation(contextId: string, surface: "key" | "dial"): boolean {
    if (this.deprecations.length === 0) return false;

    if (!getGlobalSettings().showDeprecationBadges) return false;

    return matchDeprecations(this.deprecations, surface, this.getContextSettings(contextId)).length > 0;
  }

  /**
   * The settings this action actually uses for `contextId`, for the paths
   * where they can differ from what the host stores (#1864): setting path, as
   * an sdpi `setting` attribute spells it, to the value used. Its Property
   * Inspector asks for them once it is listening, and
   * {@link publishEffectiveSettings} pushes them when they change. `{}` here,
   * for every action that reads only its stored settings; an action that
   * remembers or resolves a value per context overrides it, reading its own
   * per-context state and {@link getContextSettings}. It must be pure, like an
   * {@link updateSettings} updater. Design:
   * docs/superpowers/specs/2026-11-30-issue-1864-plugin-to-pi-channel.md.
   *
   * @param contextId - The context whose values are read
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected effectiveSettings(contextId: string): EffectiveSettingsValues {
    return {};
  }

  /**
   * Push the context's {@link effectiveSettings} to its Property Inspector when
   * they differ from what it was last sent (#1864), on behalf of `ev`, the
   * event of the handler that may have changed them; nothing when `ev`'s
   * appearance has ended. Called at the end of the handlers where the values
   * can change. Never rejects: a failed send is logged at debug.
   *
   * @param ev - The event of the handler that may have changed the values
   */
  protected publishEffectiveSettings(ev: EffectiveSettingsPublishEvent): Promise<void> {
    return this.effectiveSettingsChannel.publish(ev);
  }

  /**
   * The newest settings the plugin holds for the context: what the host last
   * delivered in `onWillAppear` or `onDidReceiveSettings`, or what the plugin
   * last wrote through {@link updateSettings}, whichever came last;
   * `undefined` for a context that has not appeared or has disappeared.
   * Unparsed: a reader parses them with its own schema.
   */
  protected getContextSettings(contextId: string): Readonly<Record<string, unknown>> | undefined {
    return this.contextSettings.get(contextId);
  }

  /**
   * Write this context's settings as `update` computes them from the newest
   * settings the plugin holds ({@link getContextSettings}), never from the
   * event's own snapshot, and never over a newer change (#1761). Resolves to
   * `true` only when it wrote now; it never rejects for the write.
   *
   * - A context with no record (never appeared, or disappeared), or whose
   *   record an ended appearance left behind (#1824), gets no write.
   * - `update` returns the whole new object, or `undefined` when the settings
   *   already hold the change, which writes nothing. It must be pure: it may
   *   run again later, on newer settings.
   * - When the appearance `ev` belongs to has ended (`ev.hasAppearanceEnded`:
   *   a `willDisappear` or `willAppear` of the context has arrived since), the
   *   write is dropped, never parked (#1824): it was computed for an
   *   appearance that is gone, and must not land on the next one.
   * - When a newer `willAppear`, `willDisappear` or `didReceiveSettings` of the
   *   context has arrived (`ev.isSuperseded`) that the record has not yet
   *   taken, nothing is written now: `update` is parked and re-run on the
   *   newer settings when their `onDidReceiveSettings` runs, right after this
   *   class records them, so a subclass that calls
   *   `super.onDidReceiveSettings(ev)` first sees the re-run done; a disappear
   *   or a re-appear drops it. A late write — from a handler the event order
   *   abandoned (still running 10 s after it started), or a timer — whose
   *   overtaking settings event has already run applies onto the newest
   *   record at once instead (#1824).
   * - Otherwise the record becomes the new object at once, before the write
   *   is awaited, so a second write in the same handler merges onto the
   *   first; a failed write is logged at warn and the record kept.
   *
   * Whether the host echoes this write back as a `didReceiveSettings` differs
   * between hosts, and nothing here depends on it: an echo re-runs any write
   * it superseded, whose `update` then finds its change present and returns
   * `undefined`.
   *
   * @param ev - The event being handled: its context, its action to write
   *   through, and its arrival's `isSuperseded` and `hasAppearanceEnded`
   * @param update - Computes the new settings from the newest ones
   */
  protected updateSettings(ev: IDeckEvent<T>, update: ContextSettingsUpdater): Promise<boolean> {
    const written = this.contextSettings.update(ev, update);

    // The record took the new object synchronously, or nothing changed. A
    // write through here can change what the dial on screen should show
    // (#1813); it is re-sent only if it does. The dial gestures that persist
    // settings write through here too (Fuel Service `dial.mode`, Setup
    // Chassis `dial.setting`, Black Box Selector `dial.rotation`, each through
    // the `SettingsWriter` its action binds to the input event, #1929), so
    // their dial is re-decided at once.
    this.showWrittenSettings(ev.action.id);
    this.refreshDialDecorations(ev.action.id);

    return written;
  }

  /**
   * Write a **seed** for this context (#1794): `seed` adds keys the settings
   * lack and returns `undefined` once they are present. Whether a seed applies
   * is decided by the caller on the delivered payload (`ev.payload.settings`);
   * the seed itself runs on the newest settings.
   *
   * - It is written as {@link updateSettings} writes, parking included.
   * - Then it is **held** for the rest of the appearance: offered again after
   *   every settings change whose event is not superseded, after the parked
   *   re-runs, so a Property Inspector that writes its whole form from a view
   *   older than the seed has it re-added. A superseded seed is parked and
   *   held. Nothing is held from an appearance that has ended, a hold is
   *   dropped once its appearance ends, and a disappear or re-appear drops it.
   * - **Every result is checked add-only**: one that is not a deep superset of
   *   the current settings with every existing value unchanged (objects
   *   compared key by key, so a `dial.setting` seed onto a stored `dial`
   *   passes) is refused, not written, and warned.
   * - **Declared fills** (`options.fills`) are the one exemption: at a dotted
   *   key path listed there (`addedWithVersion`, `dial.mode`), a current
   *   `null` or `""` may be replaced. Every other path, and a listed one
   *   holding any other value, stays strictly add-only. Declare a path only
   *   where every reader of that key already treats `null` and `""` as
   *   unset, as the stamp's own test does for `addedWithVersion` and
   *   Camera Controls' `isDialModeUnset` for `dial.mode`; never for a key a
   *   user may clear on purpose.
   *
   * Call it once per appearance, from `onWillAppear` after `super`: a seed's
   * eligibility is the delivered `willAppear` payload, and each call adds a
   * hold of its own. The seed must be pure. Resolves to `true` only when it
   * wrote now; it never rejects for the write.
   *
   * @param ev - The event being handled, as for {@link updateSettings}
   * @param seed - Adds the missing keys to the newest settings, or `undefined`
   * @param options - `fills`: the key paths where a stored `null` or `""` may be replaced
   */
  protected seedSettings(ev: IDeckEvent<T>, seed: ContextSettingsUpdater, options?: SeedOptions): Promise<boolean> {
    const written = this.contextSettings.seed(ev, seed, options);

    // As in updateSettings: the record took the seed synchronously, which can
    // change what the dial on screen should show (#1813).
    this.showWrittenSettings(ev.action.id);
    this.refreshDialDecorations(ev.action.id);

    return written;
  }

  /**
   * The one decoration every key image passes on its way to the device. It
   * collects the looks that apply to the context, in drawing order: the
   * disconnected look when {@link showsDisconnected} is true (#1599), then
   * the deprecation badge when {@link showsDeprecation} is true for the key
   * surface (#1813), drawn last so it sits over the disconnected dim at full
   * strength, in the opposite corner. They are drawn in one pass
   * (`applyOverlays`); with none, the image is returned as it came, never
   * re-encoded. Never stored: callers keep the original. Each decision is
   * asked on its own, and one that throws counts as `false` for its own look
   * only, so neither can strip the other or cost the key its image.
   */
  private decorateKeyImage(contextId: string, svg: string): string {
    const overlays: OverlayBuilder[] = [];

    if (this.decideLook("Disconnected look", contextId, () => this.showsDisconnected(contextId))) {
      overlays.push(disconnectedOverlay());
    }

    if (this.decideLook("Deprecation badge", contextId, () => this.showsDeprecation(contextId, "key"))) {
      overlays.push(deprecationOverlay());
    }

    return overlays.length === 0 ? svg : applyOverlays(svg, overlays);
  }

  /** One of {@link decorateKeyImage}'s decisions; `false`, logged at debug, when it throws. */
  private decideLook(look: string, contextId: string, decide: () => boolean): boolean {
    try {
      return decide();
    } catch (err) {
      this.logger.debug(`${look}: deciding for context ${contextId} failed: ${err}`);

      return false;
    }
  }

  /**
   * Debug-log the deprecation rules a context's settings match as it appears
   * (#1813), so a log says which keys and dials are on a deprecated action or
   * Mode: a key against the key surface's rules, a dial against the dial
   * surface's. Whether the badge is drawn also depends on the setting (and,
   * on a dial, on the host drawing a dial screen at all); this names the
   * matches only. A Ulanzi dial, known as one only from its first dial input,
   * logs nothing here.
   */
  private logDeprecationMatches(action: IDeckActionContext, settings: unknown): void {
    if (this.deprecations.length === 0) return;

    const surface = action.isKey() ? "key" : action.isDial() ? "dial" : undefined;

    if (surface === undefined) return;

    const matched = matchDeprecations(this.deprecations, surface, settings);

    if (matched.length === 0) return;

    this.logger.debug(`Deprecated ${surface} ${action.id}: ${matched.map((rule) => rule.id).join(", ")}`);
  }

  /**
   * Set the key image for an action. The image is stored for later reference,
   * and sent decorated with the looks the context shows (the disconnected
   * look, the deprecation badge).
   *
   * @param ev - The event containing the action reference
   * @param svg - Raw SVG string or base64 data URI
   */
  protected async setKeyImage(ev: KeyCompatibleEvent<T>, svg: string): Promise<void> {
    if (!ev.action.isKey()) {
      this.logger.debug(`setKeyImage: skipping non-key action ${ev.action.id}`);

      return;
    }

    // Store original SVG for later refresh (always, even during flag overlay)
    this.contexts.set(ev.action.id, { action: ev.action, svg });
    this.logger.debug(`setKeyImage: stored context ${ev.action.id}`);

    // Skip visual update if flag overlay is active for this context
    if (this.flagOverlayActive.has(ev.action.id)) {
      this.logger.trace(`setKeyImage: skipped visual update (flag overlay active) for ${ev.action.id}`);

      return;
    }

    const finalImage = this.decorateKeyImage(ev.action.id, svg);
    await ev.action.setImage(finalImage);
    this.logger.trace(`setKeyImage: image set for ${ev.action.id}`);
  }

  /**
   * Get the stored original SVG for a context
   */
  protected getKeyImage(contextId: string): string | undefined {
    return this.contexts.get(contextId)?.svg;
  }

  /**
   * Update the key image for a context using a new SVG.
   * Uses the stored action reference from a previous setKeyImage call, and
   * sends the image decorated with the looks the context shows.
   *
   * @param contextId - The context ID to update
   * @param svg - Raw SVG string or base64 data URI
   * @returns true if the context was found and updated, false otherwise
   */
  protected async updateKeyImage(contextId: string, svg: string): Promise<boolean> {
    const entry = this.contexts.get(contextId);

    if (!entry) {
      this.logger.debug(`updateKeyImage: context ${contextId} not found`);

      return false;
    }

    // Store original SVG for later refresh (always, even during flag overlay)
    entry.svg = svg;

    // Skip visual update if flag overlay is active for this context
    if (this.flagOverlayActive.has(contextId)) {
      this.logger.trace(`updateKeyImage: skipped visual update (flag overlay active) for ${contextId}`);

      return true;
    }

    const finalImage = this.decorateKeyImage(contextId, svg);
    await entry.action.setImage(finalImage);
    this.logger.trace(`updateKeyImage: updated ${contextId}`);

    return true;
  }

  /**
   * Every frame of a dial's own screen: the Stream Deck+ strip slot or the
   * Stream Dock knob's LCD (#1670). Every dial-screen draw on every host goes
   * through here (a guard test refuses `setDialCanvas` anywhere else), so a
   * decision about what a dial screen shows is made once: #1671 draws the
   * disconnected look and #1813 its badge in this method.
   *
   * Sends nothing where the context has no dial canvas — a key, an Information
   * area, a dial on Ulanzi. Otherwise it decides each dial decoration on its
   * own, against the dial's own settings (one that throws counts as `false`
   * for itself alone), and sends the image with the looks that apply drawn
   * over it in one pass — today the deprecation badge, top-right, at the
   * canvas's {@link CORNER_BADGE_SCALE} — or unchanged when none does.
   *
   * For a LIVE context (one that has appeared and not disappeared, whose
   * settings this class holds) the undecorated image and its decorations are
   * recorded before the send is awaited, so the record always holds the
   * newest frame the surface asked for, which {@link refreshDialDecorations}
   * re-sends when the look changes. A frame for a context that is not live is
   * still sent but not recorded, so a late frame cannot leave a record behind.
   *
   * Nothing is throttled here; the caller throttles. A rejection from the host
   * reaches the caller; before it does, the record's decorations become
   * unknown (`null`) if this send is still the record's newest attempt, so
   * the next refresh re-sends it rather than trusting a look that never
   * arrived. Each send takes its own attempt token, so a send of the same
   * frame that started later and succeeded is not undone by this one failing.
   *
   * @param action - The dial context whose screen to draw
   * @param image - Raw SVG string or data URI, drawn at `action.dialCanvas()`'s size
   */
  protected async setDialImage(action: IDeckActionContext, image: string): Promise<void> {
    const canvas = action.dialCanvas();

    if (!canvas) return;

    const decorations = this.decideDialDecorations(action.id);
    const attempt = ++this.dialSendAttempt;

    if (this.contextSettings.get(action.id) !== undefined) {
      this.dialFrames.set(action.id, { action, image, decorations, attempt });
    }

    try {
      await action.setDialCanvas(this.decorateDialImage(canvas, image, decorations));
    } catch (err) {
      this.forgetDialLook(action.id, attempt);

      throw err;
    }
  }

  /**
   * Re-send a recorded dial frame, decorated afresh, where its decorations
   * changed (#1813): for every recorded dial, or only `only`. Each dial is
   * re-decided against its own settings; one whose decorations are unchanged
   * is NOT re-sent, so a settings change costs a dial nothing it did not cost
   * before (no extra Elgato feedback, no extra knob rasterisation). Called
   * after {@link refreshAllImages} on every global-settings change, for the
   * one context from `onDidReceiveSettings` once its new settings are
   * recorded, and after an {@link updateSettings} write. Never throws: a
   * failed re-send (the host rejects it, or drawing the decorations throws)
   * is logged at debug and marks the record's decorations unknown (`null`)
   * while that re-send is still its newest attempt, so the next refresh sends
   * it again.
   *
   * The surfaces dedupe their own frames on render signatures that do not
   * hold the look, so the funnel re-sends the recorded frame rather than
   * asking a surface to redraw; the recorded frame is the one on screen.
   *
   * @param only - The one context to re-check; every recorded dial when absent
   */
  protected refreshDialDecorations(only?: string): void {
    const contextIds = only === undefined ? [...this.dialFrames.keys()] : [only];

    for (const contextId of contextIds) {
      try {
        this.refreshDialFrame(contextId);
      } catch (err) {
        this.logger.debug(`Dial redraw for context ${contextId} failed: ${err}`);
      }
    }
  }

  /** {@link refreshDialDecorations} for one context. */
  private refreshDialFrame(contextId: string): void {
    const frame = this.dialFrames.get(contextId);

    if (!frame) return;

    const decorations = this.decideDialDecorations(contextId);

    if (sameDecorations(frame.decorations, decorations)) return;

    const canvas = frame.action.dialCanvas();

    if (!canvas) {
      this.dialFrames.delete(contextId);

      return;
    }

    // The record takes the new decorations and this send's attempt token before
    // the send, so a refresh during the send does not re-send the same look. A
    // send that fails while it is still the newest attempt cannot say what is on
    // screen — an older send may be out, and either may land — so it marks the
    // look unknown rather than guessing an older one back; the next refresh then
    // re-sends whatever it decides. Once a newer attempt exists, that one's
    // outcome decides, and this failure changes nothing.
    const attempt = ++this.dialSendAttempt;
    const failed = (err: unknown): void => {
      this.forgetDialLook(contextId, attempt);
      this.logger.debug(`Dial redraw for context ${contextId} failed: ${String(err)}`);
    };

    this.dialFrames.set(contextId, { ...frame, decorations, attempt });
    this.logger.debug(`Dial ${contextId}: its decorations changed, re-sending its frame`);

    let sent: Promise<void>;

    try {
      sent = frame.action.setDialCanvas(this.decorateDialImage(canvas, frame.image, decorations));
    } catch (err) {
      failed(err);

      return;
    }

    sent.catch(failed);
  }

  /**
   * After a failed dial send, mark the context's record decorations unknown
   * (`null`) — but only while that send is still the record's newest attempt.
   * The attempt token is compared, not the frame or the record object: every
   * send takes a fresh token, so a newer send recorded meanwhile — a new frame,
   * or the same frame sent again and perhaps already landed — decides the look
   * and keeps its decorations. A newest attempt that fails leaves the record
   * unknown, so the next refresh retries it.
   */
  private forgetDialLook(contextId: string, attempt: number): void {
    const current = this.dialFrames.get(contextId);

    if (current?.attempt === attempt) {
      this.dialFrames.set(contextId, { ...current, decorations: null });
    }
  }

  /**
   * The decorations a dial frame takes now, each decided on its own: one that
   * throws counts as `false` for itself alone, logged at debug, so it can
   * never strip another look or cost the dial its frame.
   */
  private decideDialDecorations(contextId: string): DialDecorations {
    return {
      deprecated: this.decideLook("Dial deprecation badge", contextId, () => this.showsDeprecation(contextId, "dial")),
    };
  }

  /** A dial frame with its decorations drawn over it in one pass; the image as it came when none applies. */
  private decorateDialImage(canvas: DialCanvasProfile, image: string, decorations: DialDecorations): string {
    const overlays: OverlayBuilder[] = [];

    if (decorations.deprecated) {
      overlays.push(deprecationOverlay({ scale: CORNER_BADGE_SCALE[canvas.id] }));
    }

    return overlays.length === 0 ? image : applyOverlays(image, overlays);
  }

  /**
   * The dial's name card: a static tile, not a frame, sent only where it is
   * not the live screen — today the Stream Deck+ strip, whose `setImage` is the
   * Stream Deck app's dial tile ({@link DIAL_NAME_CARD}). Nothing is sent on a
   * Stream Dock knob, where `setImage` is the live screen, or on a context with
   * no dial canvas (#1670). Every dial name card goes through here.
   *
   * Never decorated: the card names the action, not the dial's state.
   *
   * Fire-and-forget: a rejection is logged at debug and never thrown.
   *
   * @param action - The dial context whose name card to send
   * @param image - Raw SVG string or data URI of the card
   */
  protected setDialNameCard(action: IDeckActionContext, image: string): void {
    const canvas = action.dialCanvas();

    if (!canvas || !DIAL_NAME_CARD[canvas.id]) return;

    action.setImage(image).catch((err: unknown) => {
      this.logger.debug(`Dial name card push failed: ${String(err)}`);
    });
  }

  // -------------------------------------------------------------------------
  // Keys and dials drawn from the sim's state (#714)
  // -------------------------------------------------------------------------

  /**
   * The sim's state now, or `null` with no sim: for code that runs later than
   * the event it belongs to, in a timer or after an `await`. An event's own is
   * its `ird`.
   */
  protected simState(): SimState | null {
    return getSimState();
  }

  /**
   * What the context's view showed when it was last drawn, for a press that does
   * what the key says: the state can have moved on since. `undefined` for a
   * context without a drawn view.
   */
  protected getViewShown(contextId: string): unknown {
    return this.simViews.shown(contextId);
  }

  /** What this action remembers for the context, as its view gets it; `undefined` until something is, and again after new settings, unless the view has a `startingLocal`. */
  protected getViewLocal(contextId: string): unknown {
    return this.simViews.local(contextId);
  }

  /** Changes what the action remembers for the context, and draws it if that shows: a key at once, a dial at most ten times a second. */
  protected setViewLocal(contextId: string, local: unknown): void {
    this.simViews.setLocal(contextId, local);
  }

  /** The view this action has for the context, or `null` when the action draws it itself. */
  private surfaceOf(action: IDeckActionContext): Surface | null {
    if (action.isDial()) {
      return this.dialView ? { kind: "dial", view: this.dialView, canvas: () => action.dialCanvas() } : null;
    }

    return this.keyView && action.isKey() ? { kind: "key", view: this.keyView } : null;
  }

  /** Draws a context that has appeared from its view, if it has one. */
  private openView(ev: IDeckWillAppearEvent<T>): void {
    const { action } = ev;
    const surface = this.surfaceOf(action);

    if (!surface) return;

    this.viewContexts.set(action.id, action);
    this.sendFirstImage(
      action,
      this.simViews.open(action.id, surface, this.getContextSettings(action.id) ?? ev.payload.settings),
    );
  }

  /**
   * Draws a context with a view for the settings that have just arrived, even
   * ones equal to the last. Ones that reach here after their appearance ended
   * (#1824) are not for the view on screen.
   */
  private showReceivedSettings(ev: IDeckDidReceiveSettingsEvent<T>): void {
    if (ev.hasAppearanceEnded?.() === true || !this.simViews.has(ev.action.id)) return;

    this.viewContexts.set(ev.action.id, ev.action);
    this.sendFirstImage(
      ev.action,
      this.simViews.receiveSettings(ev.action.id, this.getContextSettings(ev.action.id) ?? ev.payload.settings),
    );
  }

  /** Draws a context with a view again if the plugin has written its settings since it was drawn. */
  private showWrittenSettings(contextId: string): void {
    const stored = this.getContextSettings(contextId);

    if (stored === undefined || !this.simViews.hasNewSettings(contextId, stored)) return;

    this.showViewImage(contextId, this.simViews.receiveSettings(contextId, stored));
  }

  private closeView(contextId: string): void {
    this.simViews.close(contextId);
    this.viewContexts.delete(contextId);
  }

  /**
   * Sends the image of a context that has appeared or has new settings. Nobody
   * waits for it: a send that is slow or fails must not keep the action from
   * its own work for the event, such as ending a repeat or making the dial's
   * context.
   */
  private sendFirstImage(action: IDeckActionContext, image: string | null): void {
    if (action.isDial()) {
      this.showViewImage(action.id, image);
    } else {
      this.logFailedSend(action.id, this.sendFirstKeyImage(action, image));
    }
  }

  private async sendFirstKeyImage(action: IDeckActionContext, image: string | null): Promise<void> {
    if (image !== null) this.keepViewImage(action, image);

    await action.setTitle("");

    // The newest: one drawn while the title was sent has replaced it.
    const newest = this.getKeyImage(action.id);

    if (newest !== undefined) await this.updateKeyImage(action.id, newest);
  }

  /** Sends an image a view drew; nothing for `null`. */
  private showViewImage(contextId: string, image: string | null): void {
    const action = this.viewContexts.get(contextId);

    if (!action || image === null) return;

    const isDial = action.isDial();

    if (!isDial) this.keepViewImage(action, image);

    const sent = isDial ? this.setDialImage(action, image) : this.updateKeyImage(contextId, image);

    this.logFailedSend(contextId, sent);
  }

  private logFailedSend(contextId: string, sent: Promise<unknown>): void {
    sent.catch((err: unknown) => {
      this.simViews.noteUnsent(contextId);
      this.logger.debug(`Sending the image of context ${contextId} failed: ${String(err)}`);
    });
  }

  /** Stores a view's key image where the overlays and the plugin-wide redraw find it. */
  private keepViewImage(action: IDeckActionContext, svg: string): void {
    this.contexts.set(action.id, {
      action,
      svg,
      regenerate: () => this.simViews.redraw(action.id) ?? this.getKeyImage(action.id) ?? svg,
    });
  }

  /**
   * Called when the action appears on the device.
   * Records the context's settings, persists addedWithVersion on first
   * appearance and tracks flag overlay opt-in.
   *
   * Subclasses should call `super.onWillAppear(ev)` if they override this.
   */
  async onWillAppear(ev: IDeckWillAppearEvent<T>): Promise<void> {
    const settings = ev.payload.settings as Record<string, unknown>;

    // One that reaches here after its appearance ended (#1824) has no view to draw.
    const isCurrent = this.contextSettings.appear(ev);

    if (isCurrent) this.closeView(ev.action.id);

    this.effectiveSettingsChannel.appear(ev.action.id);
    this.logDeprecationMatches(ev.action, settings);

    // Persist addedWithVersion on first appearance (missing = pre-existing
    // instance), as a seed through the record (#1761, #1794): a later write in
    // a subclass's appear merges onto the stamp rather than dropping it, a
    // stamp whose settings a newer PI change has already superseded is
    // re-applied onto that change instead of reverting it, and the held stamp
    // is re-added after a PI whole-form write that lacks it. Whether the host
    // echoes the write differs between hosts; an echo finds the stamp present
    // and writes nothing. The record takes the stamp and the hold is
    // registered synchronously here; the write is awaited last.
    const stamp = isPluginConfigInitialized() ? this.stampAddedWithVersion(ev) : undefined;

    if (settings.flagsOverlay === true || settings.flagsOverlay === "true") {
      this.flagOverlayContexts.add(ev.action.id);
      this.ensureFlagTelemetrySubscription();
      this.logger.debug(`Flag overlay enabled for context ${ev.action.id}`);
    }

    this.syncTitleTemplateTracking(ev.action, settings);

    // After the stamp, whose write can add settings the key is drawn with.
    if (isCurrent) this.openView(ev);

    await stamp;
  }

  /**
   * The `addedWithVersion` stamp, held for every appearance (#1794): a seed
   * built by {@link stampSeed} from the delivered settings and written
   * through {@link seedSettings} with the stamp's fill paths declared. A
   * context delivered without a stamp (unset, `null` or `""`) is stamped
   * with the plugin version, with whatever {@link firstAppearanceUpdate} adds
   * in the same write (#1840); one delivered with a stamp keeps it, the seed
   * restoring that delivered value whenever a Property Inspector whole-form
   * write drops it, so the key never reads as new at a later appearance. Runs
   * synchronously up to the write, so the hold is registered inside
   * `onWillAppear`'s own step.
   */
  private async stampAddedWithVersion(ev: IDeckWillAppearEvent<T>): Promise<void> {
    const version = getPluginVersion();
    const extra = this.firstAppearanceExtra(ev);
    const seed = stampSeed(ev.payload.settings, version, extra, (fault) => {
      this.logger.warn(
        fault.kind === "threw"
          ? `First-appearance fields for context ${ev.action.id} failed; stamping alone: ${fault.error}`
          : `First-appearance fields for context ${ev.action.id} would change or drop "${fault.path}"; stamping alone`,
      );
    });

    const written = await this.seedSettings(ev, seed.update, { fills: seed.fills });

    if (written) {
      const stamp = this.contextSettings.get(ev.action.id)?.addedWithVersion;
      this.logger.debug(`Persisted addedWithVersion=${String(stamp)} for context ${ev.action.id}`);
    }
  }

  /**
   * Fields a subclass persists in the first-appearance stamp's own write
   * (#1840): `update`, run onto the stamped settings, returns them with its
   * fields added, or `undefined` to add nothing; `fills` lists the dotted
   * key paths among them where a stored `null` or `""` may be replaced
   * (the rule for declaring one is {@link seedSettings}'). `undefined` here
   * (the default) adds nothing for every action.
   *
   * For a field that must never be stored without the stamp, or the stamp
   * without it: a subclass that judges a context new or old by its stamp and
   * writes its answer separately loses the answer when a host accepts the
   * stamp's write and refuses the next, and then reads the context as stamped
   * — so not new — on its next appearance. Camera Controls' dial Mode default
   * is the case (#1806, spec decision 5).
   *
   * Asked once per appearance, synchronously inside `super.onWillAppear` and
   * only while the plugin config is initialised (as the stamp is), so a
   * subclass judges what it adds from `ev.payload.settings`, the settings the
   * host delivered before the stamp. The updater it returns is applied only
   * when the stamp is written: never to a context already stamped, whose
   * subclass writes on its own. The stamp is a held seed (#1794), so the
   * updater is re-run whenever a re-offered stamp is written (a parked stamp,
   * or one re-added after a Property Inspector whole-form write that lacked
   * it); it must therefore be pure and add-only like any seed. A throw from
   * this hook or from its updater, or an updater result that changes or drops
   * a stored value (other than a `null` or `""` at a path it declares in
   * `fills`), costs only its fields: it is warned and the stamp is written
   * alone.
   *
   * @param ev - The appearance being stamped
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected firstAppearanceUpdate(ev: IDeckWillAppearEvent<T>): FirstAppearanceFields | undefined {
    return undefined;
  }

  /** {@link firstAppearanceUpdate}'s fields; `undefined`, warned, when the hook throws. */
  private firstAppearanceExtra(ev: IDeckWillAppearEvent<T>): FirstAppearanceFields | undefined {
    try {
      return this.firstAppearanceUpdate(ev);
    } catch (err) {
      this.logger.warn(`First-appearance fields for context ${ev.action.id} failed; stamping alone: ${err}`);

      return undefined;
    }
  }

  /**
   * Called when action settings change from the Property Inspector.
   * Records the context's new settings and updates flag overlay opt-in.
   *
   * Subclasses should call `super.onDidReceiveSettings(ev)` first if they
   * override this, so an image they draw afterwards is decorated for the
   * context's new settings.
   */
  async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<T>): Promise<void> {
    const settings = ev.payload.settings as Record<string, unknown>;

    // Records the new settings, then re-runs any write parked behind them
    // (#1761). Both start synchronously here: each re-run sets the record
    // before its write is awaited, and the writes are awaited last.
    const parkedWrites = this.contextSettings.receive(ev);

    // The dial on screen may have moved on or off a deprecated Mode: re-send
    // its frame if its look changed, before a subclass redraws (#1813).
    this.refreshDialDecorations(ev.action.id);

    if (settings.flagsOverlay === true || settings.flagsOverlay === "true") {
      this.flagOverlayContexts.add(ev.action.id);
      this.ensureFlagTelemetrySubscription();
    } else {
      this.flagOverlayContexts.delete(ev.action.id);

      // Restore original image if flag overlay was active
      if (this.flagOverlayActive.delete(ev.action.id)) {
        this.restoreFlagOverlayImage(ev.action.id);
      }

      this.cleanupFlagSubscriptionIfUnneeded();
    }

    this.syncTitleTemplateTracking(ev.action, settings);
    this.showReceivedSettings(ev);
    await parkedWrites;

    // A second parked write re-runs only once the first one's write settles,
    // so its change to the record is seen here, not above.
    this.showWrittenSettings(ev.action.id);
    this.refreshDialDecorations(ev.action.id);
  }

  /**
   * Called when the action disappears from the device.
   * Cleans up stored context. The context's settings record is dropped unless
   * it already belongs to a later appearance that is still current (#1824): a
   * disappear whose re-appear is only queued behind it still clears, while one
   * reaching here after the next appearance's appear or settings change ran
   * (its handler awaited before calling `super` and was abandoned) leaves that
   * appearance's record alone.
   *
   * Subclasses should call `super.onWillDisappear(ev)` if they override this.
   */
  async onWillDisappear(ev: IDeckWillDisappearEvent<T>): Promise<void> {
    // One that reaches here after the next appearance began (#1824): what is
    // kept for the context is that appearance's.
    if (!this.contextSettings.disappear(ev)) return;

    this.flagOverlayContexts.delete(ev.action.id);
    this.flagOverlayActive.delete(ev.action.id);
    this.cleanupFlagSubscriptionIfUnneeded();
    this.untrackTitleTemplateContext(ev.action.id);
    this.closeView(ev.action.id);
    this.contexts.delete(ev.action.id);
    this.dialFrames.delete(ev.action.id);
    this.effectiveSettingsChannel.disappear(ev.action.id);
    this.logger.debug(`onWillDisappear: removed context ${ev.action.id}, remaining=${this.contexts.size}`);
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async onKeyDown(ev: IDeckKeyDownEvent<T>): Promise<void> {}

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async onKeyUp(ev: IDeckKeyUpEvent<T>): Promise<void> {}

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async onDialRotate(ev: IDeckDialRotateEvent<T>): Promise<void> {}

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async onDialDown(ev: IDeckDialDownEvent<T>): Promise<void> {}

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async onDialUp(ev: IDeckDialUpEvent<T>): Promise<void> {}

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async onTouchTap(ev: IDeckTouchTapEvent<T>): Promise<void> {}

  /**
   * A message from the context's Property Inspector (#1864): an
   * effective-settings request is answered from {@link effectiveSettings};
   * every other message, an adapter's own commands included, is ignored. A
   * subclass that ever needs a PI message of its own overrides it, calling
   * `super` first.
   */
  onSendToPlugin(ev: IDeckSendToPluginEvent): Promise<void> {
    return this.effectiveSettingsChannel.handle(ev);
  }

  /**
   * Generate an SVG for a flag overlay. Most flags use a solid color;
   * the checkered flag uses a 2x2 checker pattern.
   */
  protected generateFlagOverlaySvg(flagInfo: OverlayFlag): string {
    if (flagInfo.label === "FINISH") {
      return svgToDataUri(
        `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72">` +
          `<rect width="72" height="72" rx="8" fill="#ffffff"/>` +
          `<rect width="36" height="36" fill="#1a1a1a"/>` +
          `<rect x="36" y="36" width="36" height="36" fill="#1a1a1a"/>` +
          `</svg>`,
      );
    }

    return svgToDataUri(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72"><rect width="72" height="72" rx="8" fill="${flagInfo.color}"/></svg>`,
    );
  }

  /**
   * Ensure a single sim-connection subscription exists for the flag overlay.
   * Made before the sim connection exists, it is queued and replayed onto the
   * connection when it is initialised.
   */
  private ensureFlagTelemetrySubscription(): void {
    if (this.flagTelemetrySubId) return;

    try {
      const subId = `${BaseAction.FLAG_SUBSCRIPTION_PREFIX}${++BaseAction.flagSubscriptionCounter}`;

      getSimConnection().subscribe(subId, (isConnected) => {
        const flags = isConnected ? this.readActiveFlags(getSimConnection()) : [];

        if (flags !== null) this.onFlagUpdate(flags);
      });

      this.flagTelemetrySubId = subId;
      this.logger.debug("Flag overlay subscription started");
    } catch (err) {
      this.logger.debug(`Flag overlay: skipping subscription: ${err}`);
    }
  }

  /**
   * The connection's active flags, or `null` when reading them throws. A throw
   * is not a "flags cleared" transition: the caller skips the tick and keeps
   * the previous state, so a transient failure neither flickers the overlay
   * nor re-arms a flash whose duration already ended.
   */
  private readActiveFlags(connection: SimConnection): readonly OverlayFlag[] | null {
    try {
      return connection.activeFlags();
    } catch (err) {
      this.logger.debug(`Flag overlay: reading active flags failed: ${err}`);

      return null;
    }
  }

  /**
   * Process a flag-state update.
   */
  private onFlagUpdate(flags: readonly OverlayFlag[]): void {
    const stateKey = flags.map((f) => f.label).join(",");

    if (stateKey === this.lastFlagStateKey) return;

    this.logger.info("Flag state changed");
    this.logger.debug(`Active flags=[${stateKey || "none"}]`);

    this.lastFlagStateKey = stateKey;
    this.currentFlags = flags;
    this.flagFlashTick = 0;

    if (flags.length > 0) {
      this.startFlagFlash();
    } else {
      this.stopFlagFlash();
    }
  }

  /**
   * Start or restart the flag flash timer.
   * Schedules an auto-stop after `flagFlashDurationSeconds` (issue #490).
   */
  private startFlagFlash(): void {
    // Clear existing timers to prevent leaks
    if (this.flagFlashTimer) {
      clearInterval(this.flagFlashTimer);
    }

    if (this.flagFlashAutoStopTimer) {
      clearTimeout(this.flagFlashAutoStopTimer);
      this.flagFlashAutoStopTimer = null;
    }

    this.logger.debug(
      `Starting flag flash: flags=[${this.currentFlags.map((f) => f.label).join(",")}], contexts=${this.flagOverlayContexts.size}`,
    );

    // Immediately show first flag
    this.applyFlagOverlayToContexts();

    this.flagFlashTimer = setInterval(() => {
      this.flagFlashTick++;

      if (this.flagFlashTick % 2 === 0) {
        // Even tick: show flag color
        this.applyFlagOverlayToContexts();
      } else {
        // Odd tick: restore original image
        this.restoreAllFlagOverlayImages();
      }
    }, BaseAction.FLAG_FLASH_INTERVAL_MS);

    // Auto-stop after configured duration. `0` keeps the flash running
    // indefinitely (issue #490 escape hatch — backwards-compat).
    const durationSeconds = getGlobalSettings().flagFlashDurationSeconds;

    if (durationSeconds > 0) {
      this.flagFlashAutoStopTimer = setTimeout(() => {
        this.flagFlashAutoStopTimer = null;
        this.endFlagFlashVisual();
      }, durationSeconds * 1000);
    }
  }

  /**
   * Stop the visual flash without clearing the cached flag state.
   * Called by the duration auto-stop (issue #490): subsequent telemetry
   * ticks with the same flag set are short-circuited by `lastFlagStateKey`,
   * so the flash doesn't immediately retrigger.
   */
  private endFlagFlashVisual(): void {
    if (this.flagFlashTimer) {
      clearInterval(this.flagFlashTimer);
      this.flagFlashTimer = null;
    }

    for (const contextId of this.flagOverlayActive) {
      this.restoreFlagOverlayImage(contextId);
    }

    this.flagOverlayActive.clear();
    this.flagFlashTick = 0;

    // INTENTIONAL: lastFlagStateKey and currentFlags stay set so the same
    // flag still out doesn't retrigger the flash via
    // onFlagUpdate's state-key short-circuit. stopFlagFlash() is
    // the only path that wipes that cache (called when flags actually clear).
    this.logger.debug("Flag flash auto-stopped after duration");
  }

  /**
   * Stop the flag flash and reset cached state.
   * Called when flags clear (`flags.length === 0`) or the action
   * unsubscribes from the sim connection — anywhere a fresh transition should
   * be allowed to retrigger the flash next.
   */
  private stopFlagFlash(): void {
    if (this.flagFlashAutoStopTimer) {
      clearTimeout(this.flagFlashAutoStopTimer);
      this.flagFlashAutoStopTimer = null;
    }

    this.endFlagFlashVisual();

    // Reset cached state so the next transition (including the same flag
    // re-appearing later) restarts the flash.
    this.lastFlagStateKey = "";
    this.currentFlags = [];
  }

  /**
   * Apply the current flag color to all overlay-enabled contexts.
   */
  private applyFlagOverlayToContexts(): void {
    if (this.currentFlags.length === 0) return;

    // Rotate through flags using even ticks only (tick 0, 2, 4... → index 0, 1, 2...)
    const flagIndex = Math.floor(this.flagFlashTick / 2) % this.currentFlags.length;
    const flagInfo = this.currentFlags[flagIndex];
    const flagSvg = this.generateFlagOverlaySvg(flagInfo);

    for (const contextId of this.flagOverlayContexts) {
      const entry = this.contexts.get(contextId);

      if (!entry) continue;

      this.flagOverlayActive.add(contextId);
      entry.action.setImage(flagSvg).catch((err) => {
        this.logger.warn(`Failed to set flag overlay for context ${contextId}: ${err}`);
      });
    }
  }

  /**
   * Restore original images for all overlay-enabled contexts (flash off-phase).
   */
  private restoreAllFlagOverlayImages(): void {
    for (const contextId of this.flagOverlayContexts) {
      this.restoreFlagOverlayImage(contextId);
    }
  }

  /**
   * Restore the original image for a context after flag overlay ends.
   */
  private restoreFlagOverlayImage(contextId: string): void {
    const entry = this.contexts.get(contextId);

    if (!entry) return;

    this.resendKeyImage(contextId, entry.action, entry.svg, "restore image");
  }

  /**
   * Unsubscribe from the sim connection if no contexts need flag overlay.
   */
  private cleanupFlagSubscriptionIfUnneeded(): void {
    if (this.flagOverlayContexts.size > 0 || !this.flagTelemetrySubId) return;

    try {
      getSimConnection().unsubscribe(this.flagTelemetrySubId);
    } catch (err) {
      this.logger.trace(`Flag overlay: unsubscription failed (no sim connection): ${err}`);
    }

    this.flagTelemetrySubId = null;
    this.stopFlagFlash();
    this.logger.debug("Flag overlay subscription stopped");
  }

  // -------------------------------------------------------------------------
  // Title template live updates (issue #899)
  // -------------------------------------------------------------------------

  /**
   * Track or untrack a context for live title-template updates based on its
   * user-entered title text. Called from onWillAppear and onDidReceiveSettings;
   * contexts without a template in their title stay untracked and cost nothing,
   * and one with a view has its title followed there, with the rest of its look.
   */
  private syncTitleTemplateTracking(action: IDeckActionContext, settings: Record<string, unknown>): void {
    if (this.surfaceOf(action)) return;

    const contextId = action.id;
    const overrides = settings.titleOverrides as Record<string, unknown> | undefined;
    const titleText = typeof overrides?.titleText === "string" ? overrides.titleText : undefined;

    if (titleText && titleHasTemplate(titleText)) {
      this.titleTemplateContexts.set(contextId, titleText);
      this.ensureTitleTemplateSubscription();
      this.logger.debug(`Title template tracked for context ${contextId}`);
    } else {
      this.untrackTitleTemplateContext(contextId);
    }
  }

  /**
   * Remove a context from title-template tracking and drop the shared
   * subscription when it was the last one.
   */
  private untrackTitleTemplateContext(contextId: string): void {
    if (!this.titleTemplateContexts.delete(contextId)) return;

    this.lastResolvedTitles.delete(contextId);
    this.titleTemplateThrottle.clear(contextId);
    this.cleanupTitleTemplateSubscriptionIfUnneeded();
  }

  /**
   * Ensure a single template-refresh subscription exists for title templates:
   * the sim's ticks, and the changes of a namespace that needs no sim (#1736).
   */
  private ensureTitleTemplateSubscription(): void {
    if (this.titleTemplateSubId) return;

    this.titleTemplateSubId = `${BaseAction.TITLE_TEMPLATE_SUBSCRIPTION_PREFIX}${++BaseAction.titleTemplateSubscriptionCounter}`;
    subscribeTemplateRefresh(this.titleTemplateSubId, () => this.onTitleTemplateRefresh());
    this.logger.debug("Title template subscription started");
  }

  /**
   * A template refresh does no work of its own: it schedules each tracked
   * context's refresh through the 10 Hz throttle (issue #493 pattern), and that
   * resolves the template. Resolving per tick asked for a template
   * context on every frame for every templated title, which rebuilds the
   * shared context each frame (#1339) — the same shape Telemetry Display had.
   */
  private onTitleTemplateRefresh(): void {
    for (const contextId of this.titleTemplateContexts.keys()) {
      this.titleTemplateThrottle.schedule(contextId, () => this.refreshTitleTemplate(contextId));
    }
  }

  /**
   * Throttled refresh for one templated title: resolve it against the current
   * context and, only when the result differs from the last one, regenerate
   * and push the icon. Re-reads the template at flush time, so a trailing
   * flush uses the latest title text and a context untracked since the tick
   * does nothing (untracking also clears its pending flush).
   */
  private refreshTitleTemplate(contextId: string): void {
    const template = this.titleTemplateContexts.get(contextId);

    if (template === undefined) return;

    const resolved = resolveTitleTemplate(template);

    if (this.lastResolvedTitles.get(contextId) === resolved) return;

    this.lastResolvedTitles.set(contextId, resolved);
    this.regenerateForTitleTemplate(contextId);
  }

  /**
   * Re-run the context's regenerate callback (which re-resolves the title
   * template against current telemetry) and push the image when it changed.
   * Mirrors the setRegenerateCallback reconciliation path, including the
   * flag-overlay gate.
   *
   * Teardown window: a subclass may await work in onWillDisappear before
   * calling super, and during that window a pending trailing flush (or a
   * telemetry tick's leading-edge refresh) can still land here for the
   * disappearing context — the base class has no earlier hook, so this
   * window cannot be closed from here (the #493/#532 clear-before-await
   * convention applies to action-owned throttles, which CAN clear at
   * handler entry). That is
   * accepted: the same window exists for every base-owned subscription
   * (flag flash, sim presence), and the worst case is a setImage to a dead
   * context whose rejection is caught and logged below.
   */
  private regenerateForTitleTemplate(contextId: string): void {
    const entry = this.contexts.get(contextId);

    if (!entry?.regenerate) return;

    try {
      const newSvg = entry.regenerate();

      if (newSvg === entry.svg) return;

      entry.svg = newSvg;

      if (this.flagOverlayActive.has(contextId)) return;

      this.resendKeyImage(contextId, entry.action, newSvg, "update title-template image");
    } catch {
      // regenerate failed, keep existing svg
    }
  }

  /**
   * End the template-refresh subscription if no contexts have templated titles.
   */
  private cleanupTitleTemplateSubscriptionIfUnneeded(): void {
    if (this.titleTemplateContexts.size > 0 || !this.titleTemplateSubId) return;

    unsubscribeTemplateRefresh(this.titleTemplateSubId);
    this.titleTemplateSubId = null;
    this.logger.debug("Title template subscription stopped");
  }
}
