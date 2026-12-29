import type { OverlayFlag, SimConnection } from "@iracedeck/deck-core";
import {
  IRACING_TEMPLATE_NAMESPACES,
  resolveAllActiveFlags,
  type SDKController,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import type { TemplateContext } from "@iracedeck/template-engine";

/**
 * iRacing's {@link SimConnection}: the SDK controller behind the deck layer's
 * sim-neutral interface (#1351). Flags come from `SessionFlags`, template
 * variables from the controller's per-tick template context.
 */
export class SimIRacingConnection implements SimConnection {
  readonly templateNamespaces = IRACING_TEMPLATE_NAMESPACES;

  /**
   * The telemetry the latest tick carried; null before the first tick and for
   * a disconnected one. Connection-wide, since every subscription sees the
   * same tick. `activeFlags()` reads it so the flag overlay costs no telemetry
   * read of its own: the tick already did one.
   */
  private tickTelemetry: TelemetryData | null = null;

  constructor(private readonly controller: SDKController) {}

  isConnected(): boolean {
    return this.controller.getConnectionStatus();
  }

  subscribe(id: string, onTick: (isConnected: boolean) => void): void {
    this.controller.subscribe(id, (telemetry, isConnected) => {
      this.tickTelemetry = isConnected ? telemetry : null;
      onTick(isConnected);
    });
  }

  unsubscribe(id: string): void {
    this.controller.unsubscribe(id);
  }

  /**
   * The flags of the latest tick's telemetry; empty while disconnected and
   * before any tick has been seen. Meant to be read from inside a tick, where
   * the latest tick is the current one.
   */
  activeFlags(): readonly OverlayFlag[] {
    if (!this.tickTelemetry || !this.controller.getConnectionStatus()) return [];

    return resolveAllActiveFlags(this.tickTelemetry.SessionFlags);
  }

  /** The controller's per-tick context, shared by every key that renders on the frame (#1337). */
  templateContext(): TemplateContext | null {
    return this.controller.getCurrentTemplateContext();
  }
}
