import {
  pressAddMarker,
  pressDeleteMarker,
  pressJumpToFastestLap,
  pressJumpToRaceStart,
  pressMarkerStep,
  pressReplay,
  pressReplaySpeed,
} from "@iracedeck/replay-engine";
import { SIM_INTENTS } from "@iracedeck/sim-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { reportFailedPress } from "./command-progress.js";
import { outcomeOf, REPLAY_SENDERS } from "./replay-senders.js";

vi.mock("@iracedeck/replay-engine", () => ({
  pressReplay: vi.fn(async () => ({ kind: "sent", ok: true })),
  pressReplaySpeed: vi.fn(() => ({ kind: "held" })),
  pressJumpToFastestLap: vi.fn(() => ({ kind: "started" })),
  pressJumpToRaceStart: vi.fn(() => ({ kind: "ignored" })),
  pressMarkerStep: vi.fn(async () => ({ kind: "sent", ok: true })),
  pressAddMarker: vi.fn(() => ({ kind: "sent", ok: true })),
  pressDeleteMarker: vi.fn(() => ({ kind: "not-sent", reason: "none near enough" })),
}));

vi.mock("./command-progress.js", () => ({ reportFailedPress: vi.fn() }));

const origin = { contextId: "key-1", isRepeat: true };

beforeEach(() => vi.clearAllMocks());

describe("REPLAY_SENDERS", () => {
  it("has a sender for every replay intent", () => {
    expect(Object.keys(REPLAY_SENDERS)).toEqual(SIM_INTENTS.filter((intent) => intent.startsWith("replay.")));
  });

  it("hands the engine who pressed, whether it repeats and how far", async () => {
    expect(await REPLAY_SENDERS["replay.fastForward"]({ origin, steps: 3 })).toBe("sent");
    expect(pressReplay).toHaveBeenCalledWith("fast-forward", { origin: "key-1", repeat: true, steps: 3 });

    await REPLAY_SENDERS["replay.nextLap"]({ origin: { ...origin, isDial: true }, steps: 2 });
    expect(pressReplay).toHaveBeenLastCalledWith("next-lap", {
      origin: "key-1",
      repeat: true,
      isDial: true,
      steps: 2,
    });
  });

  it("steps from marker to marker, as many on as asked", async () => {
    expect(await REPLAY_SENDERS["replay.nextMarker"]({ origin: { ...origin, isDial: true }, steps: 3 })).toBe("sent");
    expect(pressMarkerStep).toHaveBeenLastCalledWith("next", {
      origin: "key-1",
      repeat: true,
      isDial: true,
      steps: 3,
    });

    await REPLAY_SENDERS["replay.previousMarker"]({ origin });
    expect(pressMarkerStep).toHaveBeenLastCalledWith("previous", expect.objectContaining({ origin: "key-1" }));
  });

  it("adds and deletes a marker, and hands back whether that came to anything", () => {
    const which = { within: 10, sparesIncidents: true };

    expect(REPLAY_SENDERS["replay.addMarker"]({ origin, value: 5 })).toBe("sent");
    expect(pressAddMarker).toHaveBeenCalledWith(5);
    expect(REPLAY_SENDERS["replay.deleteMarker"]({ origin, value: which })).toBe(
      outcomeOf({ kind: "not-sent" } as never),
    );
    expect(pressDeleteMarker).toHaveBeenCalledWith(which);
  });

  it("asks for a command of its own per intent", async () => {
    const keys = Object.entries(REPLAY_SENDERS).filter(
      ([intent]) => !/setSpeed|FastestLap|RaceStart|Marker/.test(intent),
    );

    // Each is handed one value here, whatever its own type is: only the command it names counts.
    for (const [, send] of keys) await (send as (press: object) => unknown)({ origin, value: 1 });

    const commands = vi.mocked(pressReplay).mock.calls.map(([command]) => command);

    expect(commands).toEqual([
      "play-pause",
      "play-backward",
      "stop",
      "fast-forward",
      "rewind",
      "slow-motion",
      "slow-motion-rewind",
      "frame-forward",
      "frame-backward",
      "speed-increase",
      "speed-decrease",
      "reverse",
      "next-session",
      "prev-session",
      "next-lap",
      "prev-lap",
      "next-incident",
      "prev-incident",
      "next-viewed-car-incident",
      "prev-viewed-car-incident",
      "next-my-incident",
      "prev-my-incident",
      "jump-to-beginning",
      "jump-to-live",
    ]);
  });

  it("sends a speed by its value, and each lap jump by its own press", () => {
    expect(REPLAY_SENDERS["replay.setSpeed"]({ origin, value: -0.25 })).toBe("waiting");
    expect(pressReplaySpeed).toHaveBeenCalledWith(-0.25, expect.objectContaining({ origin: "key-1" }));

    vi.mocked(pressReplaySpeed).mockClear();
    expect(REPLAY_SENDERS["replay.setSpeed"]({ origin, value: Number.NaN })).toBe("not-sent");
    expect(pressReplaySpeed).not.toHaveBeenCalled();

    expect(REPLAY_SENDERS["replay.jumpToViewedCarsFastestLap"]({ origin })).toBe("sent");
    expect(REPLAY_SENDERS["replay.jumpToMyFastestLap"]({ origin })).toBe("sent");
    expect(vi.mocked(pressJumpToFastestLap).mock.calls).toEqual([
      [{ origin: "key-1", target: "viewed-car" }],
      [{ origin: "key-1", target: "always-my-car" }],
    ]);

    vi.mocked(pressJumpToRaceStart).mockReturnValueOnce({ kind: "started" });
    expect(REPLAY_SENDERS["replay.jumpToRaceStart"]({ origin })).toBe("sent");
    expect(pressJumpToRaceStart).toHaveBeenCalledWith({ origin: "key-1" });
    expect(reportFailedPress).not.toHaveBeenCalled();
  });

  it.each([
    "replay.jumpToViewedCarsFastestLap",
    "replay.jumpToMyFastestLap",
    "replay.jumpToRaceStart",
  ] as const)("says a %s turned away behind another came to nothing", (intent) => {
    vi.mocked(pressJumpToFastestLap).mockReturnValueOnce({ kind: "ignored" });
    expect(REPLAY_SENDERS[intent]({ origin })).toBe("not-sent");
    expect(reportFailedPress).toHaveBeenCalledExactlyOnceWith("key-1");
  });
});

describe("one car's incidents", () => {
  const INCIDENT_INTENTS = [
    ["replay.viewedCar.incident.next", "next-viewed-car-incident"],
    ["replay.viewedCar.incident.previous", "prev-viewed-car-incident"],
    ["replay.myCar.incident.next", "next-my-incident"],
    ["replay.myCar.incident.previous", "prev-my-incident"],
  ] as const;

  it.each(INCIDENT_INTENTS)("%s presses %s", async (intent, command) => {
    expect(await REPLAY_SENDERS[intent]({ origin, steps: 2 })).toBe("sent");
    expect(pressReplay).toHaveBeenCalledWith(command, expect.objectContaining({ origin: "key-1", steps: 2 }));
    expect(reportFailedPress).not.toHaveBeenCalled();
  });

  it.each(INCIDENT_INTENTS)("%s with none to go to shows on its key, and not on a dial", async (intent) => {
    vi.mocked(pressReplay).mockResolvedValue({ kind: "not-sent", reason: "nothing that way" });

    expect(await REPLAY_SENDERS[intent]({ origin: { ...origin, isDial: true } })).toBe("not-sent");
    expect(reportFailedPress).not.toHaveBeenCalled();

    expect(await REPLAY_SENDERS[intent]({ origin })).toBe("not-sent");
    expect(reportFailedPress).toHaveBeenCalledExactlyOnceWith("key-1");

    vi.mocked(pressReplay).mockResolvedValue({ kind: "sent", ok: true });
  });
});

describe("outcomeOf", () => {
  it.each([
    [{ kind: "sent", ok: true }, "sent"],
    [{ kind: "sent", ok: false }, "not-sent"],
    [{ kind: "started" }, "sent"],
    [{ kind: "held" }, "waiting"],
    [{ kind: "taking-over", ok: true }, "waiting"],
    [{ kind: "taking-over", ok: false }, "not-sent"],
    [{ kind: "ignored" }, "not-sent"],
    [{ kind: "not-sent", reason: "no frame" }, "not-sent"],
    [{ kind: "refused", reason: "no lap" }, "not-sent"],
  ] as const)("%o is %s", (result, outcome) => {
    expect(outcomeOf(result)).toBe(outcome);
  });
});
