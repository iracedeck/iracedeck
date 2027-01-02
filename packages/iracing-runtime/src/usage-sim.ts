import { onIRacingTerminated } from "@iracedeck/deck-iracing";
import type { IEventBus } from "@iracedeck/event-bus";
import { type SDKController, unitSystemOf } from "@iracedeck/iracing-sdk";
import { getSessionDescriptor, isPlayerOnTrack, onTranslatorTick } from "@iracedeck/sim-events-iracing";
import type { UsageSim } from "@iracedeck/usage-data";

/**
 * The usage data client's view of the sim (#1814, spec §5.4), built beside the
 * host's as the host's is (#1500): a separate interface per reader, never
 * members added to another's surface. Each member calls through when it is
 * used, so building it subscribes nothing and adds no startup call. The session
 * descriptor, the on-track read and the after-tick hook are the translator's;
 * a session change is the bus's `session.changed` (so the translator's identity
 * rule decides a boundary, #1509), and an incident and a pit stop are the bus's
 * `incident.occurred` / `incident.unannounced` and `pitStop.completed` (#1883); the sim's exit is the app monitor's; the
 * connection is the controller's; and the unit system is `iracing-sdk`'s
 * `unitSystemOf` over the controller's current telemetry
 * (`getCurrentTelemetry()`, spec §5.4), null before there is any (or while it
 * carries no `DisplayUnits`), so a day sealed before the sim has said reports
 * `unknown` rather than a guess.
 *
 * @internal Exported for `sim.test.ts`.
 */
export function createUsageSim(core: {
  readonly bus: IEventBus;
  readonly controller: Pick<SDKController, "getConnectionStatus" | "getCurrentTelemetry">;
}): UsageSim {
  return {
    getSessionDescriptor: () => getSessionDescriptor(),
    isPlayerOnTrack: () => isPlayerOnTrack(),
    isConnected: () => core.controller.getConnectionStatus(),
    getUnitSystem: () => {
      const displayUnits = core.controller.getCurrentTelemetry()?.DisplayUnits;

      return displayUnits === undefined ? null : unitSystemOf(displayUnits);
    },
    onTick: (listener) => onTranslatorTick(listener),
    onSessionChanged: (listener) => core.bus.subscribe("session.changed", () => listener()),
    // iRacing says all of it: the incident count, the tank and the pit service flags.
    raceFacts: { incidents: true, refuelling: true, tires: true },
    onIncident: (listener) => {
      // The announced ones, and those the driver left before they settled.
      const stops = [
        core.bus.subscribe("incident.occurred", ({ data }) => listener(data)),
        core.bus.subscribe("incident.unannounced", ({ data }) => listener(data)),
      ];

      return () => {
        for (const stop of stops) stop();
      };
    },
    onPitStop: (listener) => core.bus.subscribe("pitStop.completed", ({ data }) => listener(data)),
    onSimTerminated: (listener) => onIRacingTerminated(listener),
  };
}
