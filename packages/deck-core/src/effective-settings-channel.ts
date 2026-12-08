/**
 * The plugin's side of the effective-settings exchange with a Property
 * Inspector (#1864): which settings an action actually uses, for the paths
 * where they can differ from what the host stores.
 *
 * The PI asks once it is listening, and the plugin answers; after that the
 * plugin pushes whenever the values it reports change. Nothing is pushed on
 * the host's "PI appeared" notice, because no host rules out that notice
 * arriving before the PI page has subscribed (spec decision 1).
 *
 * `BaseAction` composes one channel per action instance, as it does
 * `ContextSettings`, and keeps only the hook (`effectiveSettings(contextId)`,
 * this channel's reader) and one-line delegations. The message shapes and
 * their lenient version-1 readers are `@iracedeck/app-constants`'.
 *
 * Design: docs/superpowers/specs/2026-11-30-issue-1864-plugin-to-pi-channel.md (decision 6).
 */
import {
  EFFECTIVE_SETTINGS_EVENT,
  EFFECTIVE_SETTINGS_VERSION,
  type EffectiveSettingsMessage,
  isEffectiveSettingsRequest,
} from "@iracedeck/app-constants";
import type { ILogger } from "@iracedeck/logger";

import type { IDeckActionContext, IDeckArrivalFields, IDeckSendToPluginEvent } from "./types.js";

/** The values an action reports for one context: setting path to the value it uses. */
export type EffectiveSettingsValues = Readonly<Record<string, string | number | boolean>>;

/**
 * Reads the values an action reports for a context, from its own per-context
 * state and its newest settings. Pure, like an `updateSettings` updater: it is
 * read on every answer and every publish.
 */
export type EffectiveSettingsReader = (contextId: string) => EffectiveSettingsValues;

/**
 * The event a push is made on behalf of: the handler's own event, whose
 * context handle sends and whose arrival fields say whether its appearance
 * is still current. Every deck event, a PI message's included, is one.
 */
export type EffectiveSettingsPublishEvent = IDeckArrivalFields & { readonly action: IDeckActionContext };

/** JSON of `values` with its keys sorted, so a reader that returns them in another order is no change. */
function canonicalJson(values: EffectiveSettingsValues): string {
  return JSON.stringify(Object.fromEntries(Object.entries(values).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

export class EffectiveSettingsChannel {
  /**
   * Per context, the canonical JSON of the values last sent to its PI in this
   * appearance. Each send that records one gets its own entry, so a failed
   * send forgets only the record it made, never a later send's of the same JSON.
   */
  private readonly lastSent = new Map<string, { readonly json: string }>();
  private readonly logger: () => ILogger;

  /**
   * @param logger - The logger to write to, or a function returning it, read
   *   at each line, for an owner whose logger may be replaced after
   *   construction (`BaseAction.logger` is a protected field).
   * @param read - The action's reader of the values it reports per context.
   */
  constructor(
    logger: ILogger | (() => ILogger),
    private readonly read: EffectiveSettingsReader,
  ) {
    this.logger = typeof logger === "function" ? logger : () => logger;
  }

  /**
   * Answer a PI's request: a message `isEffectiveSettingsRequest` accepts gets
   * `{ event: EFFECTIVE_SETTINGS_EVENT, version: 1, values }` through the
   * event's own context handle; every other message is ignored, an adapter's
   * own commands included. A live appearance's request is answered even when
   * the values have not changed, since a reopened PI is a new page that knows
   * nothing, and the answer becomes the context's "last sent" while its
   * appearance lasts. A request handled after its appearance ended (a task
   * queued behind a disappear) gets no answer and reads nothing, as a publish
   * does not: nothing an ended appearance sends may outlive its disappear. A PI
   * still open asks again, or gets the new appearance's push. Never rejects.
   */
  async handle(ev: IDeckSendToPluginEvent): Promise<void> {
    if (!isEffectiveSettingsRequest(ev.message) || ev.hasAppearanceEnded?.()) return;

    const context = ev.action.id;
    const values = this.readValues(context);

    if (values === undefined) return;

    const json = canonicalJson(values);
    const entry = { json };

    this.lastSent.set(context, entry);

    await this.send(ev.action, values, entry, `Answered effective settings for ${context}: ${json}`);
  }

  /**
   * Push the context's values when they differ from what its PI was last
   * sent, on behalf of `ev`, the event of the handler that may have changed
   * them. Skipped when `ev.hasAppearanceEnded?.()` is true: the PI belongs to
   * the context's current appearance, which pushes for itself. Never rejects.
   */
  async publish(ev: EffectiveSettingsPublishEvent): Promise<void> {
    if (ev.hasAppearanceEnded?.()) return;

    const context = ev.action.id;
    const values = this.readValues(context);

    if (values === undefined) return;

    const json = canonicalJson(values);

    if (this.lastSent.get(context)?.json === json) return;

    const entry = { json };

    this.lastSent.set(context, entry);
    await this.send(ev.action, values, entry, `Pushed effective settings to ${context}: ${json}`);
  }

  /** A new appearance of `contextId`: its PI has been sent nothing yet. */
  appear(contextId: string): void {
    this.lastSent.delete(contextId);
  }

  /** `contextId` has disappeared: forget what its PI was sent. */
  disappear(contextId: string): void {
    this.lastSent.delete(contextId);
  }

  /** The reader's values for `context`, or `undefined` (warned) when it throws. */
  private readValues(context: string): EffectiveSettingsValues | undefined {
    try {
      return this.read(context);
    } catch (error) {
      this.logger().warn(`Could not read effective settings for ${context}: ${String(error)}`);

      return undefined;
    }
  }

  /**
   * Send `values` as a version-1 message, logging `line` at debug once handed
   * to the host. A rejected send is logged at debug, never thrown — no host
   * confirms delivery, so a missed push cannot be an error — and forgets the
   * "last sent" entry it recorded, if no later send has replaced it, so the
   * next publish tries again.
   */
  private async send(
    action: IDeckActionContext,
    values: EffectiveSettingsValues,
    entry: { readonly json: string },
    line: string,
  ): Promise<void> {
    const message = {
      event: EFFECTIVE_SETTINGS_EVENT,
      version: EFFECTIVE_SETTINGS_VERSION,
      values: { ...values },
    } satisfies EffectiveSettingsMessage;

    try {
      await action.sendToPropertyInspector(message);
      this.logger().debug(line);
    } catch (error) {
      if (this.lastSent.get(action.id) === entry) this.lastSent.delete(action.id);

      this.logger().debug(`Could not send effective settings to ${action.id}: ${String(error)}`);
    }
  }
}
