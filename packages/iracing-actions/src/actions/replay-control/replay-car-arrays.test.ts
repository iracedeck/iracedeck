import { REPLAY_LIVE_EDGE_MAX_FRAMES, type TelemetryData } from "@iracedeck/iracing-sdk";
import type { ReplayPosition } from "@iracedeck/replay-engine";
import { describe, expect, it } from "vitest";

import { carArraysTrusted, readingIsBlind } from "./replay-car-arrays.js";

describe("carArraysTrusted", () => {
  const io = (saved: boolean, inReplay = true) => ({ isSavedReplay: () => saved, inReplay: () => inReplay });

  it("trusts a saved replay wherever the cursor is", () => {
    expect(carArraysTrusted(io(true), { ReplayFrameNumEnd: 500_000 } as TelemetryData)).toBe(true);
    expect(carArraysTrusted(io(true), null)).toBe(true);
  });

  it(`trusts an in-session replay only within ${REPLAY_LIVE_EDGE_MAX_FRAMES} frames of the end of the tape`, () => {
    expect(REPLAY_LIVE_EDGE_MAX_FRAMES).toBe(120);
    expect(carArraysTrusted(io(false), { ReplayFrameNumEnd: 0 } as TelemetryData)).toBe(true);
    expect(carArraysTrusted(io(false), { ReplayFrameNumEnd: 120 } as TelemetryData)).toBe(true);
    expect(carArraysTrusted(io(false), { ReplayFrameNumEnd: 121 } as TelemetryData)).toBe(false);
    expect(carArraysTrusted(io(false), { ReplayFrameNumEnd: 1_201 } as TelemetryData)).toBe(false);
    expect(carArraysTrusted(io(false), { ReplayFrameNumEnd: -1 } as TelemetryData)).toBe(false);
    expect(carArraysTrusted(io(false), {} as TelemetryData)).toBe(false);
    expect(carArraysTrusted(io(false), null)).toBe(false);
  });

  it("trusts the arrays outside a replay, where they are the live field on screen (#1806)", () => {
    // Whatever the tape's end reads live: the arrays are not a replay's at all.
    expect(carArraysTrusted(io(false, false), { ReplayFrameNumEnd: 1_201 } as TelemetryData)).toBe(true);
    expect(carArraysTrusted(io(false, false), {} as TelemetryData)).toBe(true);
  });
});

describe("readingIsBlind", () => {
  const at: ReplayPosition = { frame: 5_000, time: 83.5, endFrame: 100_000, seeking: false };
  const io = (inReplay: boolean) => ({ inReplay: () => inReplay });

  it("is blind in a replay on a reading with no position: a tick read mid-seek", () => {
    expect(readingIsBlind(io(true), null)).toBe(true);
  });

  it("sees in a replay with a position, a move under way included: the caller decides what it trusts there", () => {
    expect(readingIsBlind(io(true), at)).toBe(false);
    expect(readingIsBlind(io(true), { ...at, seeking: true })).toBe(false);
  });

  it("is never blind outside a replay, where there is no replay position and the reading is the screen (#1806)", () => {
    expect(readingIsBlind(io(false), null)).toBe(false);
    expect(readingIsBlind(io(false), at)).toBe(false);
  });
});
