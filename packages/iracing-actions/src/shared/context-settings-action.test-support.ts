/**
 * The settings half of `BaseAction` for an action test's fake base class
 * (#1761, #1794): the REAL `ContextSettings` record from
 * `@iracedeck/deck-core/testing`, driven from the lifecycle handlers as
 * `BaseAction` drives it, so an action that writes through `updateSettings` or
 * `seedSettings` runs the real semantics in its test — the write merges onto
 * the newest record, a superseded event parks its updater for the next
 * `didReceiveSettings`, an unchanged updater writes nothing, a disappeared
 * context writes nothing, a rejected write is warned and never thrown, and a
 * seed is held for the appearance, re-offered after every settings event that
 * is not superseded, and refused (warned) when its result is not add-only.
 *
 * A test file that mocks `@iracedeck/deck-core` extends it from inside the
 * factory, by dynamic import, since the factory is hoisted above the file's
 * imports:
 *
 * ```ts
 * vi.mock("@iracedeck/deck-core", async () => {
 *   const { ContextSettingsActionBase } = await import("../../shared/context-settings-action.test-support.js");
 *
 *   return {
 *     ConnectionStateAwareAction: class extends ContextSettingsActionBase {
 *       logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
 *     },
 *   };
 * });
 * ```
 *
 * `BaseAction`'s first-appearance `addedWithVersion` stamp is off by default,
 * so a test's write assertions see only the action's own writes; a test of the
 * stamp's interplay with those writes turns it on with
 * {@link ContextSettingsActionBase.stampVersion} and turns it off afterwards.
 * The stamp is built by deck-core's own `stampSeed` and written through
 * `seedSettings`, as `BaseAction` writes it: one rule, not a copy, so it is
 * held too and re-added after a PI whole-form write that lacks it.
 *
 * The effective-settings channel (#1864) is `BaseAction`'s too: the REAL
 * `EffectiveSettingsChannel`, reset on appear and disappear as `BaseAction`
 * resets it, so an action that overrides {@link ContextSettingsActionBase.effectiveSettings}
 * answers its Property Inspector's request through `onSendToPlugin` and pushes
 * a change through `publishEffectiveSettings` with the real semantics.
 */
import type {
  EffectiveSettingsPublishEvent,
  EffectiveSettingsValues,
  IDeckEvent,
  IDeckSendToPluginEvent,
} from "@iracedeck/deck-core";
import {
  ContextSettings,
  type ContextSettingsUpdater,
  EffectiveSettingsChannel,
  type FirstAppearanceFields,
  type SeedOptions,
  stampSeed,
} from "@iracedeck/deck-core/testing";
import type { ILogger } from "@iracedeck/logger";

export class ContextSettingsActionBase {
  /**
   * The `addedWithVersion` the fake stamps on a context's appearance, as
   * `BaseAction.onWillAppear` does with the plugin version, or `undefined`
   * (the default) for no stamp. Set it in a test and reset it after.
   */
  static stampVersion: string | undefined = undefined;

  /**
   * The record, logging to the subclass's `logger` field, read at each line
   * (the field is initialised after this one). `ContextSettings` writes only
   * `debug` and `warn`, which every fake's logger carries.
   */
  private readonly contextSettings = new ContextSettings(() => (this as unknown as { logger: ILogger }).logger);

  /** The channel, over the same logger and this action's {@link effectiveSettings}, as `BaseAction` holds it. */
  private readonly effectiveSettingsChannel = new EffectiveSettingsChannel(
    () => (this as unknown as { logger: ILogger }).logger,
    (contextId) => this.effectiveSettings(contextId),
  );

  /** As `BaseAction.effectiveSettings` (#1864): the values the context uses, for its PI; none by default. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected effectiveSettings(contextId: string): EffectiveSettingsValues {
    return {};
  }

  /** As `BaseAction.publishEffectiveSettings` (#1864): push the values when they changed. */
  protected publishEffectiveSettings(ev: EffectiveSettingsPublishEvent): Promise<void> {
    return this.effectiveSettingsChannel.publish(ev);
  }

  /** As `BaseAction.onSendToPlugin` (#1864): answer an effective-settings request, ignore anything else. */
  onSendToPlugin(ev: IDeckSendToPluginEvent): Promise<void> {
    return this.effectiveSettingsChannel.handle(ev);
  }

  /** As `BaseAction.getContextSettings`: the newest settings the plugin holds for the context. */
  protected getContextSettings(contextId: string): Readonly<Record<string, unknown>> | undefined {
    return this.contextSettings.get(contextId);
  }

  /** As `BaseAction.updateSettings`: a write computed from the context's newest settings. */
  protected updateSettings(ev: IDeckEvent<unknown>, update: ContextSettingsUpdater): Promise<boolean> {
    return this.contextSettings.update(ev, update);
  }

  /**
   * As `BaseAction.seedSettings` (#1794): a seed written like an update, then
   * held for the appearance, every run checked add-only but for a `null` or
   * `""` at a path declared in `options.fills`.
   */
  protected seedSettings(
    ev: IDeckEvent<unknown>,
    seed: ContextSettingsUpdater,
    options?: SeedOptions,
  ): Promise<boolean> {
    return this.contextSettings.seed(ev, seed, options);
  }

  /**
   * As `BaseAction.firstAppearanceUpdate` (#1840): fields a subclass adds to
   * the stamp's own write, and the paths among them it may fill; none by
   * default.
   */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  protected firstAppearanceUpdate(ev: IDeckEvent<unknown>): FirstAppearanceFields | undefined {
    return undefined;
  }

  /**
   * As `BaseAction.onWillAppear`: records the delivered settings, forgets
   * what the context's PI was last sent, then starts the stamp (when
   * {@link stampVersion} is set) synchronously, as the seed
   * `stampSeed` builds from the delivered settings with the fields
   * {@link firstAppearanceUpdate} adds in the same write, through
   * {@link seedSettings} with the fill paths `stampSeed` returns, and awaits
   * it last. A context delivered with a stamp gets the seed too, which keeps
   * that stamp for the appearance.
   */
  async onWillAppear(ev: IDeckEvent<unknown>): Promise<void> {
    this.contextSettings.appear(ev);
    this.effectiveSettingsChannel.appear(ev.action.id);

    const version = ContextSettingsActionBase.stampVersion;

    if (version === undefined) return;

    const seed = stampSeed(ev.payload.settings, version, this.firstAppearanceUpdate(ev), (fault) => {
      (this as unknown as { logger: ILogger }).logger.warn(
        `First-appearance fields for context ${ev.action.id} left out: ${fault.kind}`,
      );
    });

    await this.seedSettings(ev, seed.update, { fills: seed.fills });
  }

  /**
   * As `BaseAction.onDidReceiveSettings`: records the new settings, re-runs
   * any parked write and offers the held seeds again.
   */
  async onDidReceiveSettings(ev: IDeckEvent<unknown>): Promise<void> {
    await this.contextSettings.receive(ev);
  }

  /**
   * As `BaseAction.onWillDisappear`: drops the context's record, any parked
   * write and any held seed, and what its PI was last sent.
   */
  async onWillDisappear(ev: IDeckEvent<unknown>): Promise<void> {
    this.contextSettings.disappear(ev);
    this.effectiveSettingsChannel.disappear(ev.action.id);
  }
}
