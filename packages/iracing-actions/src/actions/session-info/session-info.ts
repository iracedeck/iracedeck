import {
  ConnectionStateAwareAction,
  type IDeckDidReceiveSettingsEvent,
  type IDeckKeyDownEvent,
  type IDeckWillAppearEvent,
  type IDeckWillDisappearEvent,
  type SimKeyView,
} from "@iracedeck/deck-core";
import { getEventBus, isEventBusInitialized, type TelemetryReadoutKind } from "@iracedeck/event-bus";

import { debugDroppedFields, parseKeepingValidFields } from "../../shared/keep-valid-settings.js";
import { readoutKindFor, resolveReadoutFigure } from "./readout-request.js";
import { drawSessionInfo } from "./session-info-drawing.js";
import { type SessionInfoFlash, SessionInfoFlashes } from "./session-info-flash.js";
import { SessionInfoSettings } from "./session-info-settings.js";
import { type SessionInfoShown, showSessionInfo } from "./session-info-view.js";

/**
 * Session Info Action
 * Shows one value of the session, the car or the race, live. The Incidents item
 * flashes red when the count goes up, and the Flags item flashes a new flag and
 * keeps a black or meatball flag pulsing. With Speak value on press, a press has
 * the Race Engineer read the value out (issue #466).
 *
 * On the neutral contract (#714): it reads the neutral state and knows no sim.
 */
export const SESSION_INFO_UUID = "com.iracedeck.sd.core.session-info" as const;

export class SessionInfo extends ConnectionStateAwareAction<SessionInfoSettings> {
  private readonly flashes = new SessionInfoFlashes();

  protected override readonly keyView: SimKeyView = {
    readSettings: (stored) => this.parseSettings(stored),
    view: showSessionInfo,
    draw: drawSessionInfo,
    onState: (ird, previous, settings, key) => this.flashes.onState(ird, previous, settings, key),
  } satisfies SimKeyView<SessionInfoSettings, SessionInfoShown, SessionInfoFlash>;

  override async onWillAppear(ev: IDeckWillAppearEvent<SessionInfoSettings>): Promise<void> {
    this.flashes.stop(ev.action.id);
    await super.onWillAppear(ev);
  }

  override async onWillDisappear(ev: IDeckWillDisappearEvent<SessionInfoSettings>): Promise<void> {
    this.flashes.stop(ev.action.id);
    await super.onWillDisappear(ev);
  }

  override async onDidReceiveSettings(ev: IDeckDidReceiveSettingsEvent<SessionInfoSettings>): Promise<void> {
    this.flashes.stop(ev.action.id);
    await super.onDidReceiveSettings(ev);
  }

  /**
   * Speak value on press (issue #466): the press publishes the item's figure
   * for the Race Engineer. It changes nothing the key shows.
   */
  override async onKeyDown(ev: IDeckKeyDownEvent<SessionInfoSettings>): Promise<void> {
    const settings = this.parseSettings(ev.payload.settings);

    if (!settings.speakOnPress) return;

    const kind = readoutKindFor(settings);

    if (kind === null) return;

    this.requestTelemetryReadout(kind, settings.fuelLapWindow);
  }

  /**
   * Reads the figure now, in the driver's units, and publishes it as
   * `telemetryReadout.requested`. Whether it is spoken — the master gate, the
   * queue — is the audio layer's call. With no sim there is nothing true to say,
   * so nothing is published.
   */
  private requestTelemetryReadout(kind: TelemetryReadoutKind, fuelLapWindow: number): void {
    const ird = this.simState();

    if (!ird) {
      this.logger.debug("Telemetry readout skipped — no sim");

      return;
    }

    const data = resolveReadoutFigure(kind, fuelLapWindow, ird);

    if (!data) {
      this.logger.debug(`Telemetry readout skipped — no ${kind} reading`);

      return;
    }

    if (!isEventBusInitialized()) {
      this.logger.warn("Telemetry readout skipped — the event bus is not initialized");

      return;
    }

    getEventBus().publish({ event: "telemetryReadout.requested", timestamp: Date.now(), telemetry: null, data });
    this.logger.info(`Telemetry readout requested: ${data.kind}`);
  }

  private parseSettings(settings: unknown): SessionInfoSettings {
    return parseKeepingValidFields(SessionInfoSettings, settings, debugDroppedFields(this.logger));
  }
}
