import { dataUriToSvg } from "@iracedeck/deck-core";
import { _resetEventBus, getEventBus, initializeEventBus, type TelemetryReadoutRequest } from "@iracedeck/event-bus";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { SessionInfo } from "./session-info.js";

type State = Parameters<NeutralDeck["state"]>[0];

let deck: NeutralDeck;
let action: SessionInfo;

beforeEach(async () => {
  vi.useFakeTimers();
  deck = await NeutralDeck.start();
  action = new SessionInfo();
});

afterEach(() => {
  deck.stop();
  _resetEventBus();
  vi.useRealTimers();
});

/** A key on the deck: its events, and the images it was sent. */
function key(settings: Record<string, unknown>, id = "key") {
  const images: string[] = [];
  const ev = {
    action: {
      id,
      isKey: () => true,
      isDial: () => false,
      dialCanvas: () => null,
      setTitle: async () => {},
      setImage: async (image: string) => void images.push(dataUriToSvg(image)),
      setSettings: async () => {},
    },
    payload: { settings },
    isSuperseded: () => false,
    hasAppearanceEnded: () => false,
  } as never;

  return {
    images,
    appear: () => action.onWillAppear(ev),
    disappear: () => action.onWillDisappear(ev),
    press: () => action.onKeyDown(ev),
    receive: (next: Record<string, unknown>) =>
      action.onDidReceiveSettings({ ...(ev as object), payload: { settings: next } } as never),
  };
}

const RED = "#e74c3c";
const YELLOW = "#f1c40f";
const BLACK = "#1a1a1a";

/** Moves the clock on and says, for each step, whether the newest image is in `color`. */
async function litEvery(ms: number, steps: number, images: readonly string[], color: string): Promise<string> {
  let seen = "";

  for (let i = 0; i < steps; i += 1) {
    // Half a step in, so that a change on the step's edge has happened.
    await vi.advanceTimersByTimeAsync(ms / 2);
    seen += images.at(-1)!.includes(color) ? "X" : ".";
    await vi.advanceTimersByTimeAsync(ms / 2);
  }

  return seen;
}

describe("a Session Info key", () => {
  it("shows its item, and draws only when what it shows has changed", async () => {
    const { images, appear } = key({ mode: "laps" });

    await appear();
    expect(images.at(-1)).toContain("-/-");

    deck.state({ session: { lap: 3, lapsTotal: 15 } });
    await vi.advanceTimersByTimeAsync(200);
    expect(images.at(-1)).toContain("3/15");

    const drawn = images.length;

    deck.state({ session: { lap: 3, lapsTotal: 15, incidentCount: 4 } });
    await vi.advanceTimersByTimeAsync(200);
    expect(images).toHaveLength(drawn);
  });

  it("keeps the other settings when one of them can't be read (#1863)", async () => {
    const { images, appear } = key({ mode: "oil-temp", borderOverrides: { enabled: true, borderColor: "#123456" } });

    await appear();
    expect(images.at(-1)).toContain("INCIDENTS");
    expect(images.at(-1)).toContain("#123456");
  });
});

describe("the flash of a new incident", () => {
  const incidents = (incidentCount: number | null): State => ({ session: { incidentCount } });

  it("is red on and off for three seconds, starting at once, and ends on the count", async () => {
    const { images, appear } = key({ mode: "incidents" });

    deck.state(incidents(2));
    await appear();
    deck.state(incidents(4));
    await vi.advanceTimersByTimeAsync(0);
    expect(images.at(-1)).toContain("4x");
    expect(images.at(-1)).toContain(RED);
    expect(await litEvery(250, 14, images, RED)).toBe("X.X.X.X.X.X...");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("doesn't come for the first count, the same one or a lower one", async () => {
    const { images, appear } = key({ mode: "incidents" });

    await appear();

    for (const count of [3, 3, 0]) {
      deck.state(incidents(count));
      expect(await litEvery(250, 2, images, RED)).toBe("..");
    }
  });

  it("doesn't come after a replay or with the sim back, unless the count went up meanwhile", async () => {
    const { images, appear } = key({ mode: "incidents" });

    deck.state(incidents(2));
    await appear();

    for (const without of [incidents(null), null]) {
      deck.state(without);
      expect(await litEvery(250, 2, images, RED)).toBe("..");
      deck.state(incidents(2));
      expect(await litEvery(250, 2, images, RED)).toBe("..");
    }

    deck.state(incidents(null));
    deck.state(incidents(3));
    expect(await litEvery(250, 2, images, RED)).toBe("X.");
  });

  it("starts over with one more incident", async () => {
    const { images, appear } = key({ mode: "incidents" });

    deck.state(incidents(0));
    await appear();
    deck.state(incidents(1));
    await vi.advanceTimersByTimeAsync(300);
    deck.state(incidents(2));
    expect(await litEvery(250, 14, images, RED)).toBe("X.X.X.X.X.X...");
  });
});

describe("the flash of a flag", () => {
  const flagged = (flag: "yellow" | "black" | "repair" | null): State => ({ session: { flag } });

  it("has the flag's color on and off, and settles on it", async () => {
    const { images, appear } = key({ mode: "flags" });

    deck.state(flagged(null));
    await appear();
    deck.state(flagged("yellow"));
    expect(await litEvery(250, 14, images, YELLOW)).toBe("X.X.X.X.X.XXXX");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("goes on for as long as a black flag is out", async () => {
    const { images, appear } = key({ mode: "flags" });

    deck.state(flagged(null));
    await appear();
    deck.state(flagged("black"));
    expect(await litEvery(500, 20, images, `fill="${BLACK}"`)).toBe("X.X.X.X.X.X.X.X.X.X.");
    deck.state(flagged(null));
    await vi.advanceTimersByTimeAsync(200);
    expect(images.at(-1)).toContain("--");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts at once for a flag that is gone before the key would be drawn", async () => {
    const { images, appear } = key({ mode: "flags" });

    deck.state(flagged(null));
    await appear();

    const before = images.length;

    deck.state(flagged("yellow"));
    deck.state(flagged(null));
    await vi.advanceTimersByTimeAsync(0);
    expect(images.slice(before).some((image) => image.includes(YELLOW))).toBe(true);
  });

  it("is steady on a key that appears with the flag out, and on one with new settings", async () => {
    const { images, appear, receive } = key({ mode: "flags" });

    deck.state(flagged("repair"));
    await appear();
    expect(await litEvery(500, 4, images, "REPAIR")).toBe("XXXX");
    expect(vi.getTimerCount()).toBe(0);

    deck.state(flagged("black"));
    await receive({ mode: "flags", blankWhenNoFlag: true });
    expect(await litEvery(500, 4, images, `fill="${BLACK}"`)).toBe("XXXX");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("ends with the key", async () => {
    const { appear, disappear } = key({ mode: "flags" });

    deck.state(flagged(null));
    await appear();
    deck.state(flagged("black"));
    await disappear();
    await vi.advanceTimersByTimeAsync(200);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("Speak value on press (issue #466)", () => {
  let spoken: TelemetryReadoutRequest[];

  beforeEach(() => {
    spoken = [];
    initializeEventBus();
    getEventBus().subscribe("telemetryReadout.requested", ({ data }) => void spoken.push(data));
  });

  const state: State = {
    fuel: { level: 40, usedPerLap: [2.5, 2.44] },
    session: { airTemperature: 23, incidentCount: 4 },
  };

  it("publishes the figure the key shows", async () => {
    deck.state(state);

    await key({ mode: "fuel", fuelSubMode: "lastLap", fuelFormat: "percentage" }).press();
    await key({ mode: "fuel", fuelSubMode: "avgN", fuelLapWindow: "2" }).press();
    await key({ mode: "air-temp" }).press();

    expect(spoken).toEqual([
      { kind: "fuel-last-lap", value: 2.44, unit: "liters", laps: null },
      { kind: "fuel-average", value: expect.closeTo(2.47, 6), unit: "liters", laps: 2 },
      { kind: "air-temp", value: 23, unit: "celsius", laps: null },
    ]);
  });

  it("publishes a fuel figure that isn't there yet, so the engineer can say so", async () => {
    deck.state({});
    await key({ mode: "fuel", fuelSubMode: "avgN" }).press();
    expect(spoken).toEqual([{ kind: "fuel-average", value: null, unit: "liters", laps: null }]);
  });

  it("publishes nothing with the setting off, for an item with no speech, or with no reading", async () => {
    deck.state(state);
    await key({ mode: "air-temp", speakOnPress: "false" }).press();
    await key({ mode: "incidents" }).press();
    await key({ mode: "fuel" }).press();
    await key({ mode: "tire-temps" }).press();
    await key({ mode: "track-temp" }).press();
    expect(spoken).toEqual([]);
  });

  it("publishes nothing with no sim, and nothing before there is a bus", async () => {
    await key({ mode: "fuel", fuelSubMode: "lastLap" }).press();
    expect(spoken).toEqual([]);

    deck.state(state);
    _resetEventBus();
    await expect(key({ mode: "air-temp" }).press()).resolves.toBeUndefined();
  });

  it("changes nothing the key shows", async () => {
    const { images, appear, press } = key({ mode: "air-temp" });

    deck.state(state);
    await appear();

    const drawn = images.length;

    await press();
    await vi.advanceTimersByTimeAsync(200);
    expect(spoken).toHaveLength(1);
    expect(images).toHaveLength(drawn);
  });
});
