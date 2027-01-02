/**
 * Telemetry Control and the disconnected look (#1599): Capture CPU Profile
 * records the plugin's own CPU profile and needs no sim; every other mode
 * does.
 *
 * Runs over the REAL deck-core — `BaseAction`'s image funnel, the real
 * `ConnectionStateAwareAction` and the real sim-presence signal — with real
 * zod settings, so the per-key decision is the one a deck sees.
 */
import { _resetSimConnection, initializeSimConnection, isSimAbsent } from "@iracedeck/deck-core";
import { createFakeSimConnection, type FakeSimConnection } from "@iracedeck/deck-core/testing";
import { applyDisconnectedLook } from "@iracedeck/icon-composer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { TelemetryControl } from "./telemetry-control.js";

const ABSENT_DELAY_MS = 1000;

function keyAction(id: string) {
  return {
    id,
    isDial: () => false,
    isKey: () => true,
    dialCanvas: () => null,
    setTitle: vi.fn().mockResolvedValue(undefined),
    setImage: vi.fn().mockResolvedValue(undefined),
    setSettings: vi.fn().mockResolvedValue(undefined),
  };
}

type KeyAction = ReturnType<typeof keyAction>;

/** Lets the action's protected hook be called from the test. */
class TestTelemetryControl extends TelemetryControl {
  needsSimFor(settings: unknown): boolean {
    return this.needsSim(settings);
  }
}

function lastImage(action: KeyAction): string {
  const image = action.setImage.mock.lastCall?.[0];

  if (typeof image !== "string") throw new Error(`no image sent to ${action.id}`);

  return image;
}

describe("Telemetry Control and the disconnected look (#1599)", () => {
  let deck: NeutralDeck;
  let sim: FakeSimConnection;

  beforeEach(async () => {
    vi.useFakeTimers();
    _resetSimConnection();
    deck = await NeutralDeck.start();
    deck.set({ showDisconnectedState: true });
    sim = createFakeSimConnection({ connected: false });
    initializeSimConnection(sim.connection, { absentDelayMs: ABSENT_DELAY_MS });
  });

  afterEach(() => {
    _resetSimConnection();
    deck.stop();
    vi.useRealTimers();
  });

  describe("needsSim", () => {
    const action = new TestTelemetryControl();

    it.each([
      ["toggle-logging", true],
      ["mark-event", true],
      ["start-recording", true],
      ["stop-recording", true],
      ["restart-recording", true],
      ["snapshot", true],
      ["capture-profile", false],
    ])("the %s mode needs the sim: %s", (mode, expected) => {
      expect(action.needsSimFor({ mode })).toBe(expected);
    });

    it("answers for the schema default, Toggle Logging, when the key has no settings yet", () => {
      expect(action.needsSimFor({})).toBe(true);
      expect(action.needsSimFor(undefined)).toBe(true);
    });

    it("answers for the mode the key draws, never throwing, on garbage settings", () => {
      // An unknown mode fails the parse, and the key draws the defaults.
      expect(action.needsSimFor({ mode: "nonsense" })).toBe(true);
      expect(action.needsSimFor(null)).toBe(true);
      expect(action.needsSimFor("capture-profile")).toBe(true);
    });

    it("reads a legacy `action` payload through the same migration the key's parse does", () => {
      expect(action.needsSimFor({ action: "capture-profile" })).toBe(false);
      expect(action.needsSimFor({ action: "mark-event" })).toBe(true);
    });
  });

  describe("the look on the key image", () => {
    /** Shows a key on `action` with `settings`; returns its context and the image it drew undecorated. */
    async function shownKey(
      action: TelemetryControl,
      contextId: string,
      settings: Record<string, unknown>,
    ): Promise<{ key: KeyAction; drawn: string }> {
      const key = keyAction(contextId);

      await action.onWillAppear({ action: key, payload: { settings } } as never);

      return { key, drawn: lastImage(key) };
    }

    /** The sim's ticks go disconnected and stay so past the absent delay. */
    function simGone(): void {
      sim.tick();
      vi.advanceTimersByTime(ABSENT_DELAY_MS);
    }

    it("leaves the Capture CPU Profile key undecorated and decorates a Start Recording key while the sim is absent", async () => {
      const action = new TelemetryControl();
      const capture = await shownKey(action, "ctx-capture", { mode: "capture-profile" });
      const recording = await shownKey(action, "ctx-recording", { mode: "start-recording" });

      expect(applyDisconnectedLook(recording.drawn)).not.toBe(recording.drawn);

      simGone();

      expect(isSimAbsent()).toBe(true);
      expect(lastImage(recording.key)).toBe(applyDisconnectedLook(recording.drawn));
      expect(lastImage(capture.key)).toBe(capture.drawn);
    });
  });
});
