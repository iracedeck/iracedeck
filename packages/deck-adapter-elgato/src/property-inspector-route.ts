/**
 * The Elgato side of the plugin-to-Property-Inspector channel (#1864): what a
 * context's `sendToPropertyInspector` does on this host.
 *
 * `@elgato/streamdeck` addresses only the one PI it has seen appear:
 * `ui.sendToPropertyInspector(payload)` sends to `ui.action`, the action of the
 * last `propertyInspectorDidAppear`, and does nothing while none is visible. So
 * a payload goes out only while `ui.action` is its own context. Otherwise it is
 * held as that context's latest undelivered payload (a newer one replaces it)
 * and sent when the SDK reports that context's PI appearing. This is what
 * answers a PI's request that arrives before the host's
 * `propertyInspectorDidAppear` (the PI's socket and the host's notice are
 * independent), and what shows a PI the newest value pushed while it was
 * closed.
 *
 * A payload is held only for a context the adapter's `ContextEventOrder` holds
 * live, and the adapter drops it at the arrival of the context's
 * `willDisappear`, so the map holds at most one payload per live context, and a
 * send made while its context is gone is dropped rather than shown by a later
 * appearance. The route cannot tell which appearance a send came from: a PI
 * request queued behind an exclusive task can run once its context has
 * disappeared and appeared again, and its answer, which the channel always
 * sends (spec decision 6), carries the ended appearance's values and is held
 * for the new one like any other payload, until a push from the new
 * appearance replaces it.
 *
 * Design: docs/superpowers/specs/2026-11-30-issue-1864-plugin-to-pi-channel.md (decision 3).
 */
import type { UIController } from "@elgato/streamdeck";
import type { JsonObject } from "@elgato/utils";
import type { ILogger } from "@iracedeck/logger";

/** The part of the SDK's `streamDeck.ui` the route reads and sends through. */
export type PropertyInspectorUi = Pick<UIController, "action" | "sendToPropertyInspector">;

export class PropertyInspectorRoute {
  /** Each live context's latest payload that no visible PI has received yet. */
  private readonly held = new Map<string, Readonly<Record<string, unknown>>>();
  private logger: ILogger | undefined;

  /**
   * @param ui The SDK's `streamDeck.ui`, whose `action` the SDK's own listener
   *   sets before any listener the adapter adds runs.
   * @param isLive Whether the adapter's order holds `context` live.
   * @param createLogger Called once, on the first line logged, so constructing
   *   the adapter logs nothing.
   */
  constructor(
    private readonly ui: PropertyInspectorUi,
    private readonly isLive: (context: string) => boolean,
    private readonly createLogger: () => ILogger,
  ) {}

  /**
   * Send `payload` to `context`'s PI if it is the visible one, else hold it
   * for that PI's appearance (or drop it, for a context that is not live).
   * Never rejects: a failed SDK send is logged at debug.
   */
  send(context: string, payload: Readonly<Record<string, unknown>>): Promise<void> {
    if (this.isVisible(context)) {
      // A newer payload than anything held: nothing older may follow it.
      this.held.delete(context);

      return this.deliver(context, payload);
    }

    if (!this.isLive(context)) {
      this.log().debug(`Dropped a Property Inspector payload for ${context}: the context is not live`);

      return Promise.resolve();
    }

    this.held.set(context, payload);
    this.log().debug(`Holding a Property Inspector payload for ${context} until its Property Inspector appears`);

    return Promise.resolve();
  }

  /**
   * The SDK reported `context`'s PI appearing: send its held payload, if any,
   * and forget it. Another context's held payload stays where it is.
   */
  appeared(context: string): void {
    const payload = this.held.get(context);

    if (payload === undefined) return;

    // The SDK sets `ui.action` before this listener runs; should it ever not,
    // the payload stays held rather than going to whichever PI is visible.
    if (!this.isVisible(context)) return;

    this.held.delete(context);
    this.log().debug(`Sending the held Property Inspector payload for ${context}`);
    void this.deliver(context, payload);
  }

  /** `context`'s `willDisappear` arrived: its held payload is dropped. */
  forget(context: string): void {
    this.held.delete(context);
  }

  private isVisible(context: string): boolean {
    return this.ui.action?.id === context;
  }

  /**
   * Hand `payload` to the SDK, which reads `ui.action` synchronously at the
   * call, so the PI checked just before is the one addressed.
   */
  private async deliver(context: string, payload: Readonly<Record<string, unknown>>): Promise<void> {
    try {
      await this.ui.sendToPropertyInspector(payload as JsonObject);
    } catch (error) {
      this.log().debug(`Property Inspector send for ${context} failed: ${String(error)}`);
    }
  }

  private log(): ILogger {
    this.logger ??= this.createLogger();

    return this.logger;
  }
}
