import { IRACING_TEMPLATE_NAMESPACES, type SDKController } from "@iracedeck/iracing-sdk";
import { templateContextFromMaps } from "@iracedeck/template-engine";
import { describe, expect, it, vi } from "vitest";

import { SimIRacingConnection } from "./sim-iracing-connection.js";

// SessionFlags bits (irsdk_Flags): green 0x4, yellow 0x8.
const GREEN = 0x4;
const YELLOW = 0x8;

function fakeController(overrides: Partial<Record<keyof SDKController, unknown>> = {}) {
  return {
    getConnectionStatus: vi.fn(() => true),
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
    getCurrentTelemetry: vi.fn(() => ({ SessionFlags: 0 })),
    getCurrentTemplateContext: vi.fn(() => null),
    ...overrides,
  } as unknown as SDKController;
}

/** Delivers one controller tick carrying `telemetry` to `connection`'s subscription. */
function tick(controller: SDKController, telemetry: unknown, isConnected = true): void {
  const [, callback] = vi.mocked(controller.subscribe).mock.calls[0];
  callback(telemetry as never, isConnected);
}

describe("SimIRacingConnection", () => {
  it("reports the controller's connection status", () => {
    const controller = fakeController({ getConnectionStatus: vi.fn(() => false) });

    expect(new SimIRacingConnection(controller).isConnected()).toBe(false);
  });

  it("forwards ticks with only the connection flag", () => {
    const controller = fakeController();
    const onTick = vi.fn();

    new SimIRacingConnection(controller).subscribe("id-1", onTick);
    const [id, callback] = vi.mocked(controller.subscribe).mock.calls[0];
    callback({ SessionFlags: YELLOW } as never, true);

    expect(id).toBe("id-1");
    expect(onTick).toHaveBeenCalledWith(true);
  });

  it("unsubscribes by id", () => {
    const controller = fakeController();

    new SimIRacingConnection(controller).unsubscribe("id-1");

    expect(controller.unsubscribe).toHaveBeenCalledWith("id-1");
  });

  it("maps SessionFlags to overlay flags", () => {
    const controller = fakeController();
    const connection = new SimIRacingConnection(controller);

    connection.subscribe("id-1", vi.fn());
    tick(controller, { SessionFlags: YELLOW });
    const flags = connection.activeFlags();

    expect(flags.map((f) => f.label)).toContain("YELLOW");
    expect(flags[0]).toEqual(
      expect.objectContaining({ color: expect.any(String), textColor: expect.any(String), pulse: expect.any(Boolean) }),
    );
  });

  it("returns no flags after a disconnected tick", () => {
    const controller = fakeController();
    const connection = new SimIRacingConnection(controller);

    connection.subscribe("id-1", vi.fn());
    tick(controller, { SessionFlags: YELLOW | GREEN });
    tick(controller, { SessionFlags: YELLOW | GREEN }, false);

    expect(connection.activeFlags()).toEqual([]);
  });

  it("returns no flags while disconnected even after a tick carried flags", () => {
    const getConnectionStatus = vi.fn(() => true);
    const controller = fakeController({ getConnectionStatus });
    const connection = new SimIRacingConnection(controller);

    connection.subscribe("id-1", vi.fn());
    const [, callback] = vi.mocked(controller.subscribe).mock.calls[0];
    callback({ SessionFlags: YELLOW } as never, true);
    getConnectionStatus.mockReturnValue(false);

    expect(connection.activeFlags()).toEqual([]);
  });

  it("reads the flags from the tick's own telemetry, without a fresh telemetry read", () => {
    // The controller's current telemetry says no flags; the tick says yellow.
    const controller = fakeController();
    const connection = new SimIRacingConnection(controller);
    let labelsInTick: string[] = [];

    connection.subscribe("id-1", () => {
      labelsInTick = connection.activeFlags().map((f) => f.label);
    });
    const [, callback] = vi.mocked(controller.subscribe).mock.calls[0];
    callback({ SessionFlags: YELLOW } as never, true);

    expect(labelsInTick).toContain("YELLOW");
    expect(controller.getCurrentTelemetry).not.toHaveBeenCalled();
  });

  it("returns no flags before any tick, without reading telemetry", () => {
    const controller = fakeController({ getCurrentTelemetry: vi.fn(() => ({ SessionFlags: YELLOW })) });

    expect(new SimIRacingConnection(controller).activeFlags()).toEqual([]);
    expect(controller.getCurrentTelemetry).not.toHaveBeenCalled();
  });

  it("returns no flags when the tick carried no telemetry", () => {
    const controller = fakeController();
    const connection = new SimIRacingConnection(controller);

    connection.subscribe("id-1", vi.fn());
    tick(controller, null);

    expect(connection.activeFlags()).toEqual([]);
  });

  it("answers every namespace iRacing's context has", () => {
    expect(new SimIRacingConnection(fakeController()).templateNamespaces).toBe(IRACING_TEMPLATE_NAMESPACES);
  });

  it("hands over the controller's per-tick template context", () => {
    const context = templateContextFromMaps({ "track_ahead.car_number": "34" });
    const controller = fakeController({ getCurrentTemplateContext: vi.fn(() => context) });

    expect(new SimIRacingConnection(controller).templateContext()).toBe(context);
  });

  it("has no template context when the controller has none", () => {
    expect(new SimIRacingConnection(fakeController()).templateContext()).toBeNull();
  });
});
