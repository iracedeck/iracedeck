import { getCpuProfileCapture, type ProfileCaptureStatus } from "@iracedeck/diagnostics";
import { silentLogger } from "@iracedeck/logger";
import { createFakeCommander } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { dialContext, eventOf, keyContext, lastImage, textsOf } from "../../shared/deck-events.test-support.js";
import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { TelemetryControl } from "./telemetry-control.js";
import { saveTelemetrySnapshot } from "./telemetry-snapshot.js";

vi.mock("./telemetry-snapshot.js", () => ({ saveTelemetrySnapshot: vi.fn() }));

vi.mock("@iracedeck/diagnostics", () => {
  let listener: ((status: ProfileCaptureStatus) => void) | undefined;
  const service = {
    status: () => ({ state: "idle" }),
    onStatus: (added: typeof listener) => {
      listener = added;

      return () => {};
    },
    capture: vi.fn(async () => {
      listener?.({ state: "capturing", startedAt: Date.now(), durationMs: 30_000 });

      return { ok: true };
    }),
  };

  return { isCpuProfileCaptureInitialized: () => true, getCpuProfileCapture: () => service };
});

// What every mode draws and sends over iRacing is in `moved-actions.replay.test.ts`,
// the capture's countdown in `profile-capture.test.ts` and the files in `telemetry-snapshot.test.ts`.

const VERSION = "3.14.0";
const CAPTURE = { mode: "capture-profile" };

const commander = createFakeCommander();
let deck: NeutralDeck;
let action: TelemetryControl;

beforeEach(async () => {
  vi.clearAllMocks();
  commander.sent.length = 0;
  deck = await NeutralDeck.start({ commander, version: VERSION });
  action = new TelemetryControl(silentLogger);
});

afterEach(() => deck.stop());

describe("what a press asks for", () => {
  it.each([
    ["toggle-logging", "telemetry.toggleLogging"],
    ["mark-event", "telemetry.markEvent"],
    ["start-recording", "telemetry.startRecording"],
    ["stop-recording", "telemetry.stopRecording"],
    ["restart-recording", "telemetry.restartRecording"],
    [undefined, "telemetry.toggleLogging"],
  ])("%s asks for %s once, from a key and from a dial's button", async (mode, intent) => {
    await action.onKeyDown(eventOf(keyContext(), { mode }));
    await action.onDialDown(eventOf(dialContext(), { mode }));

    expect(commander.sent.map((sent) => sent.intent)).toEqual([intent, intent]);
    expect(saveTelemetrySnapshot).not.toHaveBeenCalled();
  });

  it("Take Snapshot writes to the folder of the key and asks the sim for nothing", async () => {
    await action.onKeyDown(eventOf(keyContext(), { mode: "snapshot", outputDir: "snaps" }));

    expect(saveTelemetrySnapshot).toHaveBeenCalledExactlyOnceWith("snaps", expect.anything());
    expect(commander.sent).toEqual([]);
  });

  it("Capture CPU Profile starts the plugin's capture and asks the sim for nothing", async () => {
    await action.onKeyDown(eventOf(keyContext(), CAPTURE));

    expect(getCpuProfileCapture().capture).toHaveBeenCalledOnce();
    expect(commander.sent).toEqual([]);
  });
});

describe("a Capture CPU Profile key", () => {
  it("says how the capture goes instead of its title, the user's own included, until it gets another mode", async () => {
    const key = keyContext();
    const settings = { ...CAPTURE, titleOverrides: { titleText: "MINE" } };

    await action.onWillAppear(eventOf(key, settings));
    expect(textsOf(lastImage(key))).toEqual(["MINE"]);

    await action.onKeyDown(eventOf(key, settings));
    expect(textsOf(lastImage(key))).toEqual(["PROFILING", "30 s"]);

    // New settings make a key forget what it showed, so the countdown has to be put back.
    await action.onDidReceiveSettings(eventOf(key, { ...settings, colorOverrides: { backgroundColor: "#123456" } }));
    expect(textsOf(lastImage(key))).toEqual(["PROFILING", "30 s"]);

    await action.onDidReceiveSettings(eventOf(key, { mode: "mark-event" }));
    expect(textsOf(lastImage(key))).toEqual(["EVENT", "MARK"]);

    await action.onWillDisappear(eventOf(key));
  });
});

describe("the old name of the mode setting (#1794)", () => {
  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("over a host whose sends %s", (_case, holdSends) => {
    async function storedAfter(...steps: ((host: OrderedActionHost) => void)[]): Promise<OrderedActionHost> {
      const host = new OrderedActionHost(action, { holdSends });

      for (const step of steps) step(host);

      await host.drain();
      host.expectNoHandlerErrors();

      return host;
    }

    it("a new key is only stamped", async () => {
      const host = await storedAfter(
        (its) => its.appear({}),
        (its) => its.piWrite({ mode: "toggle-logging", addedWithVersion: VERSION }),
      );

      expect(host.sent).toEqual([{ addedWithVersion: VERSION }]);
    });

    it("an old key gets the new name beside its stamp (#1243)", async () => {
      const host = await storedAfter((its) => its.appear({ action: "mark-event" }));

      expect(host.stored).toEqual({ mode: "mark-event", addedWithVersion: VERSION });
    });

    it("keeps what the user changed meanwhile", async () => {
      const titleOverrides = { titleText: "MINE" };
      const host = await storedAfter(
        (its) => its.appear({ action: "mark-event" }),
        (its) => its.piWrite({ action: "mark-event", titleOverrides }),
      );

      expect(host.stored).toEqual({ mode: "mark-event", titleOverrides, addedWithVersion: VERSION });
    });

    it("never takes back a mode the user picked meanwhile", async () => {
      const host = await storedAfter(
        (its) => its.appear({ action: "mark-event" }),
        (its) => its.piWrite({ action: "mark-event", mode: "toggle-logging" }),
      );

      expect(host.stored).toMatchObject({ mode: "toggle-logging" });
    });
  });
});
