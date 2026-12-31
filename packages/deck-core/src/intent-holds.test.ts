import type { SendOutcome, SimCommander } from "@iracedeck/sim-contract";
import { createFakeStateSource, simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { _resetIntentHolds, holdIntent, withHoldsEnded } from "./intent-holds.js";
import { _resetSimCommander, initializeSimCommander } from "./sim-commander.js";
import { _resetSimState, initializeSimState } from "./sim-state.js";
import type { IDeckActionHandler } from "./types.js";

const KEY = "key-1";
const OTHER = "key-2";
const event = (id = KEY) => ({ action: { id }, payload: { settings: {} } }) as never;

let source: ReturnType<typeof createFakeStateSource>;
let release: ReturnType<typeof vi.fn<(contextId: string) => Promise<void>>>;
let calls: string[];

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
  source = createFakeStateSource();
  initializeSimState(source);
  source.set(simState({}));
  initializeSimCommander({ release } as unknown as SimCommander);
});

afterEach(() => {
  _resetIntentHolds();
  _resetSimCommander();
  _resetSimState();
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

  it("when the sim goes away, for every key that holds, and not at any other update", async () => {
    const handler = holder();

    await handler.onKeyDown!(event());
    await handler.onDialDown!(event(OTHER));
    source.set(simState({ car: { tractionControl1: 1 } }));
    expect(release).not.toHaveBeenCalled();

    source.set(null);
    expect(release.mock.calls).toEqual([[KEY], [OTHER]]);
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
  source.set(null);

  const handler = holder();

  await handler.onKeyDown!(event());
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
  await handler.onWillDisappear!(event());

  expect(release).toHaveBeenCalledTimes(2);
});

it("releases nothing for a key that never held, and listens to the sim only while one does", async () => {
  const idle = withHoldsEnded({ onKeyDown: async () => {} });

  await idle.onKeyDown!(event());
  await idle.onKeyUp!(event());
  await idle.onWillDisappear!(event());
  expect(release).not.toHaveBeenCalled();

  const before = source.listenerCount();
  const handler = holder();

  await handler.onKeyDown!(event());
  expect(source.listenerCount()).toBe(before + 1);
  await handler.onKeyUp!(event());
  expect(source.listenerCount()).toBe(before);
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
