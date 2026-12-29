/**
 * Runs over the REAL deck-core and a scripted sim connection (#1736): what a
 * key shows depends on deck-core's combined template context, its refresh
 * signal and its throttle, so a double of any of them would test itself.
 */
import { _resetSimConnection, _resetSimState, initializeSimConnection, initializeSimState } from "@iracedeck/deck-core";
import { createFakeSimConnection, type FakeSimConnection } from "@iracedeck/deck-core/testing";
import { dataUriToSvg } from "@iracedeck/icon-composer";
import { createFakeStateSource, simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  generateTelemetryDisplaySvg,
  generateValueContent,
  TelemetryDisplay,
  TelemetryDisplaySettings,
} from "./telemetry-display.js";

vi.mock("@iracedeck/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/settings")>()),
  getGlobalSettings: () => ({}),
  getGlobalColors: () => ({}),
  onGlobalSettingsChange: vi.fn(() => () => {}),
}));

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

/** Every image sent to the key, decoded, in order. */
function images(key: KeyAction): string[] {
  return key.setImage.mock.calls.map(([uri]) => dataUriToSvg(uri as string));
}

/** The value on the key's latest image: the icon draws it after the title, so it is the last text. */
function shownValue(key: KeyAction): string | undefined {
  return [...(images(key).at(-1) ?? "").matchAll(/<text [^>]*>([^<]*)<\/text>/g)].at(-1)?.[1];
}

async function appear(action: TelemetryDisplay, id: string, settings: Record<string, unknown>): Promise<KeyAction> {
  const key = keyAction(id);

  await action.onWillAppear({ action: key, payload: { settings: { title: "SPEED", ...settings } } } as never);
  // Past the window in which a key that has just been drawn waits.
  await vi.advanceTimersByTimeAsync(100);

  return key;
}

describe("TelemetryDisplay", () => {
  let sim: FakeSimConnection;
  let action: TelemetryDisplay;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    _resetSimConnection();
    sim = createFakeSimConnection();
    initializeSimConnection(sim.connection);
    action = new TelemetryDisplay();
  });

  afterEach(() => {
    _resetSimConnection();
    vi.useRealTimers();
  });

  describe("generateTelemetryDisplaySvg", () => {
    it("should produce a data URI", () => {
      const result = generateTelemetryDisplaySvg(
        "CAR #",
        "100",
        TelemetryDisplaySettings.parse({
          template: "{{sessionInfo.DriverInfo.DriverCarIdx}}",
          title: "CAR #",
          fontSize: 18,
        }),
      );

      expect(result).toContain("data:image/svg+xml");
    });

    it("should use custom colors via colorOverrides", () => {
      const result = generateTelemetryDisplaySvg(
        "TEST",
        "42",
        TelemetryDisplaySettings.parse({
          template: "42",
          title: "TEST",
          fontSize: 24,
          colorOverrides: {
            backgroundColor: "#ff0000",
            textColor: "#00ff00",
          },
        }),
      );

      expect(dataUriToSvg(result)).toContain("#ff0000");
      expect(dataUriToSvg(result)).toContain("#00ff00");
    });

    it("should use text color for title", () => {
      const result = generateTelemetryDisplaySvg(
        "SPEED",
        "150",
        TelemetryDisplaySettings.parse({
          template: "",
          title: "SPEED",
          fontSize: 18,
          colorOverrides: {
            textColor: "#ff0000",
          },
        }),
      );

      // titleColor should match textColor
      expect(dataUriToSvg(result)).toContain("#ff0000");
    });

    it("should encode title and value", () => {
      const result = generateTelemetryDisplaySvg(
        "SPEED",
        "150",
        TelemetryDisplaySettings.parse({
          template: "",
          title: "SPEED",
          fontSize: 18,
        }),
      );

      expect(dataUriToSvg(result)).toContain("SPEED");
      expect(dataUriToSvg(result)).toContain("150");
    });
  });

  describe("generateValueContent", () => {
    it("should generate a single text element for single-line value", () => {
      const result = generateValueContent("150", 18, "#ffffff");

      expect(result).toContain("<text");
      expect(result).toContain("150");
      // baseY = 88 + (18 - 44) / 3 = 79.33 (144x144 coordinates)
      expect(result).toMatch(/y="79\.3+/);
      expect(result).toContain('font-size="18"');
      expect(result).toContain('fill="#ffffff"');
      expect(result.match(/<text /g)?.length).toBe(1);
    });

    it("should generate multiple text elements for multiline value", () => {
      const result = generateValueContent("Line1\nLine2", 14, "#00ff00");

      expect(result).toContain("Line1");
      expect(result).toContain("Line2");
      expect(result.match(/<text /g)?.length).toBe(2);
      expect(result).toContain('fill="#00ff00"');
    });

    it("should filter out empty lines", () => {
      const result = generateValueContent("Line1\n\nLine2", 14, "#ffffff");

      expect(result.match(/<text /g)?.length).toBe(2);
    });

    it("should handle empty value", () => {
      const result = generateValueContent("", 18, "#ffffff");

      expect(result).toContain("<text");
      expect(result.match(/<text /g)?.length).toBe(1);
    });
  });

  describe("title template resolution (#899)", () => {
    it("resolves {{…}} placeholders in the title setting when rendering", async () => {
      sim.setVariables({ "self.car_number": "34" });
      const key = await appear(action, "key-1", { title: "CAR {{self.car_number}}", template: "x" });

      expect(images(key).at(-1)).toContain("CAR 34");
    });
  });

  describe("the value", () => {
    it("shows the resolved template while the sim has a context", async () => {
      sim.setVariables({ "telemetry.Speed": "100" });
      const key = await appear(action, "key-1", { template: "Speed: {{telemetry.Speed}}" });

      expect(shownValue(key)).toBe("Speed: 100");
    });

    it("shows --- without a sim context, the template's literal text included", async () => {
      const key = await appear(action, "key-1", { template: "Speed: {{telemetry.Speed}}" });

      expect(shownValue(key)).toBe("---");
    });

    it("shows --- when the template resolves to nothing", async () => {
      sim.setVariables({ "telemetry.Speed": "100" });
      const key = await appear(action, "key-1", { template: "{{telemetry.Unknown}}" });

      expect(shownValue(key)).toBe("---");
    });

    it("catches a sim that closes while the first image is on its way out, and comes back", async () => {
      sim.setVariables({ "telemetry.Speed": "100" });
      const key = keyAction("key-1");
      key.setImage.mockImplementationOnce(async () => {
        sim.state.context = null;
        sim.tick();
      });

      await action.onWillAppear({
        action: key,
        payload: { settings: { title: "SPEED", template: "{{telemetry.Speed}}" } },
      } as never);
      await vi.advanceTimersByTimeAsync(200);

      expect(shownValue(key)).toBe("---");

      // The value it had before: the key must not take it as already shown.
      sim.setVariables({ "telemetry.Speed": "100" });
      sim.tick();
      await vi.advanceTimersByTimeAsync(200);

      expect(shownValue(key)).toBe("100");
    });

    it("falls back to --- once the sim's context goes", async () => {
      sim.setVariables({ "telemetry.Speed": "100" });
      const key = await appear(action, "key-1", { template: "Speed: {{telemetry.Speed}}" });

      sim.state.context = null;
      sim.tick();
      await vi.advanceTimersByTimeAsync(200);

      expect(shownValue(key)).toBe("---");
    });
  });

  describe("a refresh resolves inside the throttle (#1339)", () => {
    const SPEED = { template: "{{telemetry.Speed}}" };

    let contextReads: ReturnType<typeof vi.spyOn>;

    function setSpeed(speed: number): void {
      sim.setVariables({ "telemetry.Speed": String(speed) });
    }

    beforeEach(() => {
      initializeSimState(createFakeStateSource(simState()));
      setSpeed(100);
      contextReads = vi.spyOn(sim.connection, "templateContext");
    });

    afterEach(() => _resetSimState());

    it("asks for a context only on the leading and trailing edge of a burst", async () => {
      const key = await appear(action, "key-1", SPEED);
      contextReads.mockClear();
      key.setImage.mockClear();

      for (let speed = 101; speed <= 110; speed++) {
        setSpeed(speed);
        sim.tick();
        await vi.advanceTimersByTimeAsync(5);
      }

      // Ten ticks inside one 100 ms window: only the leading edge has resolved.
      expect(contextReads).toHaveBeenCalledTimes(1);
      expect(images(key)).toHaveLength(1);
      expect(shownValue(key)).toBe("101");

      await vi.advanceTimersByTimeAsync(100);

      // One trailing flush, resolved from the latest state.
      expect(contextReads).toHaveBeenCalledTimes(2);
      expect(images(key)).toHaveLength(2);
      expect(shownValue(key)).toBe("110");
    });

    it("drops a pending flush and ignores later ticks once the key disappears", async () => {
      const key = await appear(action, "key-1", SPEED);
      key.setImage.mockClear();

      setSpeed(101);
      sim.tick(); // leading edge renders 101
      setSpeed(102);
      await vi.advanceTimersByTimeAsync(10);
      sim.tick(); // inside the window: a trailing flush is pending
      expect(sim.subscribers.has("__template_refresh__")).toBe(true);

      contextReads.mockClear();
      await action.onWillDisappear({ action: key, payload: { settings: {} } } as never);
      await vi.advanceTimersByTimeAsync(500);
      sim.tick();
      await vi.advanceTimersByTimeAsync(500);

      expect(contextReads).not.toHaveBeenCalled();
      expect(images(key)).toHaveLength(1);
      expect(shownValue(key)).toBe("101");
      // The last reader has gone, and the sim subscription with it.
      expect(sim.subscribers.has("__template_refresh__")).toBe(false);
    });

    it("pushes no image when the resolved value has not changed", async () => {
      const key = await appear(action, "key-1", SPEED);
      contextReads.mockClear();
      key.setImage.mockClear();

      sim.tick();
      await vi.advanceTimersByTimeAsync(200);
      sim.tick();
      await vi.advanceTimersByTimeAsync(200);

      expect(contextReads).toHaveBeenCalledTimes(2); // one per refresh
      expect(key.setImage).not.toHaveBeenCalled();
    });

    it("pushes one image per change of the resolved value", async () => {
      const key = await appear(action, "key-1", SPEED);
      key.setImage.mockClear();

      setSpeed(120);
      sim.tick();
      await vi.advanceTimersByTimeAsync(200);
      sim.tick(); // same value again: no second push
      await vi.advanceTimersByTimeAsync(200);
      expect(shownValue(key)).toBe("120");

      setSpeed(130);
      sim.tick();
      await vi.advanceTimersByTimeAsync(200);

      expect(images(key)).toHaveLength(2);
      expect(shownValue(key)).toBe("130");
    });
  });
});
