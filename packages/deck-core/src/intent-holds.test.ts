import type { SendOutcome, SimCommander } from "@iracedeck/sim-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeSimConnection, type FakeSimConnection } from "./fake-sim-connection.test-support.js";
import { _resetIntentHolds, holdIntent, toggleTimedHold, withHoldsEnded } from "./intent-holds.js";
import { _resetSimCommander, initializeSimCommander } from "./sim-commander.js";
import { _resetSimConnection, initializeSimConnection } from "./sim-connection.js";
import type { IDeckActionHandler } from "./types.js";

const KEY = "key-1";
const OTHER = "key-2";
const event = (id = KEY) => ({ action: { id }, payload: { settings: {} } }) as never;

const ABSENT_AFTER_MS = 5000;

let sim: FakeSimConnection;
let release: ReturnType<typeof vi.fn<(contextId: string) => Promise<void>>>;
let calls: string[];

function connected(isConnected: boolean): void {
  sim.state.connected = isConnected;
  sim.tick();
}

const send = async (): Promise<SendOutcome> => {
  calls.push("send");

  return "sent";
};

/** A handler that holds on a press, and never releases. */
function holder(overrides: Partial<IDeckActionHandler> = {}): IDeckActionHandler {
  const hold = async (ev: { action: { id: string } }) => void (await holdIntent(ev.action.id, send));

  return withHoldsEnded({ onKeyDown: hold, onDialDown: hold, ...overrides });
}

beforeEach(() => {
  calls = [];
  release = vi.fn(async (contextId: string) => void calls.push(`release ${contextId}`));
  vi.useFakeTimers();
  sim = createFakeSimConnection();
  initializeSimConnection(sim.connection, { absentDelayMs: ABSENT_AFTER_MS });
  initializeSimCommander({ release } as unknown as SimCommander);
});

afterEach(() => {
  _resetIntentHolds();
  _resetSimCommander();
  _resetSimConnection();
  vi.useRealTimers();
});

describe("a hold ends", () => {
  it.each([
    ["a key is let go", "onKeyDown", "onKeyUp"],
    ["a dial is let go", "onDialDown", "onDialUp"],
    ["its key leaves the screen", "onKeyDown", "onWillDisappear"],
  ] as const)("when %s", async (_when, down, end) => {
    const handler = holder();

    await handler[down]!(event());
    expect(calls).toEqual(["send"]);

    await handler[end]!(event());
    expect(calls).toEqual(["send", `release ${KEY}`]);
  });

  it("when the sim goes away, for every key that holds", async () => {
    const handler = holder();

    await handler.onKeyDown!(event());
    await handler.onDialDown!(event(OTHER));
    connected(false);
    vi.advanceTimersByTime(ABSENT_AFTER_MS);
    expect(release.mock.calls).toEqual([[KEY], [OTHER]]);
  });

  it("not when the connection only drops for a moment", async () => {
    const handler = holder();

    await handler.onKeyDown!(event());
    connected(false);
    vi.advanceTimersByTime(ABSENT_AFTER_MS - 1);
    connected(true);
    vi.advanceTimersByTime(ABSENT_AFTER_MS);

    expect(release).not.toHaveBeenCalled();
  });

  it("when its key was let go before the action got as far as sending it", async () => {
    let goOn = (): void => {};
    const handler = holder({
      onKeyDown: async (ev) => {
        await new Promise<void>((resolve) => (goOn = resolve));
        await holdIntent(ev.action.id, send);
      },
    });

    const pressed = handler.onKeyDown!(event());
    await handler.onKeyUp!(event());
    goOn();
    await pressed;

    expect(calls).toEqual(["send", `release ${KEY}`]);
  });

  it("though the action's own handler fails", async () => {
    const handler = holder({ onKeyUp: () => Promise.reject(new Error("no")) });

    await handler.onKeyDown!(event());
    await expect(handler.onKeyUp!(event())).rejects.toThrow("no");

    expect(release).toHaveBeenCalledExactlyOnceWith(KEY);
  });
});

it("stays held with no sim, until the key is let go", async () => {
  const handler = holder();

  await handler.onKeyDown!(event());
  connected(false);
  vi.advanceTimersByTime(ABSENT_AFTER_MS);
  await handler.onKeyUp!(event());
  release.mockClear();

  await handler.onKeyDown!(event());
  vi.advanceTimersByTime(ABSENT_AFTER_MS);
  expect(release).not.toHaveBeenCalled();
  await handler.onKeyUp!(event());
  expect(release).toHaveBeenCalledOnce();
});

it("holds again on the next press", async () => {
  const handler = holder();

  await handler.onKeyDown!(event());
  await handler.onKeyUp!(event());
  await handler.onKeyDown!(event());

  expect(calls).toEqual(["send", `release ${KEY}`, "send"]);
});

it("tries once more as the key leaves the screen, for a release that failed", async () => {
  const handler = holder();

  await handler.onKeyDown!(event());
  await handler.onKeyUp!(event());
  await handler.onWillDisappear!(event());

  expect(release).toHaveBeenCalledTimes(2);
});

it("releases again when the sim goes away, for a release that failed as the key was let go", async () => {
  const handler = holder();

  await handler.onKeyDown!(event());
  await handler.onKeyUp!(event());
  connected(false);
  vi.advanceTimersByTime(ABSENT_AFTER_MS);

  expect(release.mock.calls).toEqual([[KEY], [KEY]]);
});

it("releases again when the sim goes away, for a release that failed as the key left the screen", async () => {
  const handler = holder();

  await handler.onKeyDown!(event());
  await handler.onWillDisappear!(event());
  connected(false);
  vi.advanceTimersByTime(ABSENT_AFTER_MS);

  expect(calls).toEqual(["send", `release ${KEY}`, `release ${KEY}`]);
});

it("releases again when the key is let go, for a release that failed as the sim went away", async () => {
  const handler = holder();

  await handler.onKeyDown!(event());
  connected(false);
  vi.advanceTimersByTime(ABSENT_AFTER_MS);
  await handler.onKeyUp!(event());

  expect(release.mock.calls).toEqual([[KEY], [KEY]]);
});

it("releases nothing for a key that never held", async () => {
  const idle = withHoldsEnded({ onKeyDown: async () => {} });

  await idle.onKeyDown!(event());
  await idle.onKeyUp!(event());
  await idle.onWillDisappear!(event());
  expect(release).not.toHaveBeenCalled();
});

it("calls each member on the handler itself, with its event", async () => {
  const members = [
    "keyPressShape",
    "dialPressShape",
    "touchPressShape",
    "onWillAppear",
    "onWillDisappear",
    "onDidReceiveSettings",
    "onSendToPlugin",
    "onKeyDown",
    "onKeyUp",
    "onDialDown",
    "onDialUp",
    "onDialRotate",
    "onTouchTap",
  ] as const satisfies readonly (keyof IDeckActionHandler)[];
  const seen: unknown[] = [];
  const handler = Object.fromEntries(
    members.map((member) => [
      member,
      function (this: unknown, ev: unknown) {
        seen.push([member, ev, this]);
      },
    ]),
  ) as unknown as IDeckActionHandler;
  const wrapped = withHoldsEnded(handler);
  const ev = event();

  for (const member of members) await wrapped[member]!(ev);

  expect(seen).toEqual(members.map((member) => [member, ev, handler]));
});

describe("a hold of a set length", () => {
  const HOLD_MS = 1500;
  const toggle = async (ev: { action: { id: string } }, sending = send) =>
    void (await toggleTimedHold(ev.action.id, HOLD_MS, sending));
  const toggler = (): IDeckActionHandler => holder({ onKeyDown: (ev) => toggle(ev) });

  it("lasts that long, whether or not the key is let go", async () => {
    const handler = toggler();

    await handler.onKeyDown!(event());
    await handler.onKeyUp!(event());
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(calls).toEqual(["send"]);

    vi.advanceTimersByTime(1);
    expect(calls).toEqual(["send", `release ${KEY}`]);
  });

  it("ends at once on the next press, and starts anew on the one after", async () => {
    const handler = toggler();

    await handler.onKeyDown!(event());
    await handler.onKeyUp!(event());
    await handler.onKeyDown!(event());
    expect(calls).toEqual(["send", `release ${KEY}`]);
    await handler.onKeyUp!(event());
    vi.advanceTimersByTime(HOLD_MS);

    calls = [];
    await handler.onKeyDown!(event());
    vi.advanceTimersByTime(HOLD_MS);
    expect(calls).toEqual(["send", `release ${KEY}`]);
  });

  it("gives way to an ordinary hold, which ends when the key is let go", async () => {
    const timed = toggler();
    const ordinary = holder({ onKeyDown: async (ev) => void (await holdIntent(ev.action.id, send)) });

    await timed.onKeyDown!(event());
    await timed.onKeyUp!(event());
    await ordinary.onKeyDown!(event());
    await ordinary.onKeyUp!(event());
    expect(calls).toEqual(["send", "send", `release ${KEY}`]);

    vi.advanceTimersByTime(HOLD_MS);
    expect(calls).toHaveLength(3);
  });

  it("is timed from when its press went out, and ends on a press made before that", async () => {
    let goOut = (): void => {};
    const waiting = async (): Promise<SendOutcome> => {
      await new Promise<void>((resolve) => (goOut = resolve));

      return send();
    };
    const pressed = toggle(event(), waiting);

    vi.advanceTimersByTime(HOLD_MS);
    expect(calls).toEqual([]);
    goOut();
    await pressed;
    vi.advanceTimersByTime(HOLD_MS - 1);
    expect(calls).toEqual(["send"]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(["send", `release ${KEY}`]);

    calls = [];

    const again = toggle(event(), waiting);

    await toggle(event());
    expect(calls).toEqual([`release ${KEY}`]);
    goOut();
    await again;
    vi.advanceTimersByTime(HOLD_MS);
    expect(calls).toEqual([`release ${KEY}`, "send"]);
  });

  it("ends when its key leaves the screen, also before its press went out", async () => {
    const handler = toggler();

    await handler.onKeyDown!(event());
    await handler.onWillDisappear!(event());
    vi.advanceTimersByTime(HOLD_MS);
    expect(calls).toEqual(["send", `release ${KEY}`]);

    calls = [];

    let goOut = (): void => {};
    const pressed = toggle(event(), async () => {
      await new Promise<void>((resolve) => (goOut = resolve));

      return send();
    });

    await handler.onWillDisappear!(event());
    calls = [];
    goOut();
    await pressed;
    expect(calls).toEqual(["send", `release ${KEY}`]);
  });

  it("is none when its press did not go out, so the next one is sent", async () => {
    await toggle(event(), async () => "not-sent");
    await toggle(event());
    expect(calls).toEqual(["send"]);
  });

  it("ends when the sim goes away", async () => {
    const outlasting = 2 * ABSENT_AFTER_MS;

    await toggleTimedHold(KEY, outlasting, send);
    connected(false);
    vi.advanceTimersByTime(ABSENT_AFTER_MS - 1);
    expect(release).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(release.mock.calls).toEqual([[KEY]]);

    vi.advanceTimersByTime(outlasting);
    expect(release).toHaveBeenCalledOnce();
  });
});
