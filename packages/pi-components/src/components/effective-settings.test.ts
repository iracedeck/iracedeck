// @vitest-environment jsdom
import {
  EFFECTIVE_SETTINGS_EVENT,
  EFFECTIVE_SETTINGS_REQUEST_EVENT,
  EFFECTIVE_SETTINGS_VERSION,
} from "@iracedeck/app-constants";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type EffectiveValuesCallback,
  installEffectiveSettings,
  listenForEffectiveSettings,
  type StopListening,
} from "./effective-settings.js";
import { SETTINGS_WINDOW_FLAG } from "./settings-window-context.js";

type Global = { SDPIComponents?: unknown } & Record<string, unknown>;

const REQUEST = { event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: EFFECTIVE_SETTINGS_VERSION };

/** Let pending promise callbacks run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 3; i += 1) await Promise.resolve();
}

/** A frame as sdpi dispatches it on `sendToPropertyInspector`: the whole frame, the plugin's message as `payload`. */
function frame(payload: unknown): Record<string, unknown> {
  return { event: "sendToPropertyInspector", action: "com.example.action", context: "ctx", payload };
}

function answer(values: unknown, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return frame({ event: EFFECTIVE_SETTINGS_EVENT, version: EFFECTIVE_SETTINGS_VERSION, values, ...overrides });
}

/**
 * A fake sdpi client: an event manager shaped like sdpi's (handlers called in
 * turn, nothing replayed), a `send` spy, and a connection-info promise the test
 * resolves. `calls` records subscribes and sends in the order they happened.
 */
function fakeClient() {
  const calls: string[] = [];
  const handlers: ((message: unknown) => void)[] = [];
  let resolveInfo: (info: unknown) => void = () => {};
  const info = new Promise<unknown>((resolve) => {
    resolveInfo = resolve;
  });

  const client = {
    send: vi.fn((event: string, payload?: Record<string, unknown>) => {
      calls.push(`send:${event}`);

      return Promise.resolve(payload);
    }),
    getConnectionInfo: vi.fn(() => info),
    sendToPropertyInspector: {
      subscribe: vi.fn((handler: (message: unknown) => void) => {
        calls.push("subscribe");
        handlers.push(handler);
      }),
      unsubscribe: vi.fn((handler: (message: unknown) => void) => {
        handlers.splice(handlers.indexOf(handler), 1);
      }),
    },
  };

  (globalThis as Global).SDPIComponents = { streamDeckClient: client };

  return {
    client,
    calls,
    connect: () => resolveInfo({ actionInfo: { action: "com.example.action" } }),
    dispatch: (message: unknown) => {
      for (const handler of [...handlers]) handler(message);
    },
    handlerCount: () => handlers.length,
  };
}

describe("listenForEffectiveSettings (#1864)", () => {
  afterEach(() => {
    (globalThis as Global).SDPIComponents = undefined;
    delete (window as unknown as Global)[SETTINGS_WINDOW_FLAG];
    vi.restoreAllMocks();
  });

  it("subscribes before it requests, and requests only once the connection info resolves", async () => {
    const fake = fakeClient();

    listenForEffectiveSettings(vi.fn());
    await flush();

    expect(fake.calls).toEqual(["subscribe"]);
    expect(fake.client.send).not.toHaveBeenCalled();

    fake.connect();
    await flush();

    expect(fake.calls).toEqual(["subscribe", "send:sendToPlugin"]);
    expect(fake.client.send).toHaveBeenCalledTimes(1);
    expect(fake.client.send).toHaveBeenCalledWith("sendToPlugin", REQUEST);
  });

  it("sends exactly one request however many messages arrive, and never retries", async () => {
    const fake = fakeClient();

    listenForEffectiveSettings(vi.fn());
    fake.connect();
    await flush();

    fake.dispatch(answer({ "dial.mode": "cycle-driving" }));
    fake.dispatch(answer({ "dial.mode": "cycle-camera" }));
    fake.dispatch(frame({ event: "somethingElse" }));
    await flush();

    expect(fake.client.send).toHaveBeenCalledTimes(1);
  });

  it("delivers the answer and every later push", async () => {
    const fake = fakeClient();
    const onValues = vi.fn();

    listenForEffectiveSettings(onValues);
    fake.connect();
    await flush();

    fake.dispatch(answer({ "dial.mode": "cycle-driving" }));
    fake.dispatch(answer({ "dial.mode": "cycle-camera", count: 3, on: false }));

    expect(onValues.mock.calls).toEqual([
      [{ "dial.mode": "cycle-driving" }],
      [{ "dial.mode": "cycle-camera", count: 3, on: false }],
    ]);
  });

  it("delivers a push that arrives before the request is sent: it is listening from the start", () => {
    const fake = fakeClient();
    const onValues = vi.fn();

    listenForEffectiveSettings(onValues);
    fake.dispatch(answer({ "dial.mode": "cycle-driving" }));

    expect(onValues).toHaveBeenCalledWith({ "dial.mode": "cycle-driving" });
  });

  it("delivers an empty answer as empty values", () => {
    const fake = fakeClient();
    const onValues = vi.fn();

    listenForEffectiveSettings(onValues);
    fake.dispatch(answer({}));

    expect(onValues).toHaveBeenCalledWith({});
  });

  it("skips a values entry that is not a primitive, keeping the rest", () => {
    const fake = fakeClient();
    const onValues = vi.fn();

    listenForEffectiveSettings(onValues);
    fake.dispatch(answer({ "dial.mode": "cycle-driving", nested: { a: 1 }, list: [1] }, { extra: "ignored" }));

    expect(onValues).toHaveBeenCalledWith({ "dial.mode": "cycle-driving" });
  });

  it.each([
    ["another event", answer({ "dial.mode": "x" }, { event: "voicePackStatus" })],
    ["the request's own event", answer({ "dial.mode": "x" }, { event: EFFECTIVE_SETTINGS_REQUEST_EVENT })],
    ["another version", answer({ "dial.mode": "x" }, { version: 2 })],
    ["a version as a string", answer({ "dial.mode": "x" }, { version: "1" })],
    ["no version", frame({ event: EFFECTIVE_SETTINGS_EVENT, values: { "dial.mode": "x" } })],
    ["values that are not an object", answer("dial.mode=x")],
    ["values as an array", answer([["dial.mode", "x"]])],
    ["no values", frame({ event: EFFECTIVE_SETTINGS_EVENT, version: EFFECTIVE_SETTINGS_VERSION })],
    ["a payload that is not an object", frame("effectiveSettings")],
    ["a null payload", frame(null)],
    ["no payload", { event: "sendToPropertyInspector" }],
    ["a frame that is not an object", "effectiveSettings"],
    ["a null frame", null],
    ["an undefined frame", undefined],
  ])("ignores %s", (_name, message) => {
    const fake = fakeClient();
    const onValues = vi.fn();

    listenForEffectiveSettings(onValues);

    expect(() => fake.dispatch(message)).not.toThrow();
    expect(onValues).not.toHaveBeenCalled();
  });

  it("keeps a callback that throws from reaching sdpi's dispatcher, and keeps listening", () => {
    const fake = fakeClient();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const onValues = vi.fn().mockImplementationOnce(() => {
      throw new Error("boom");
    });

    listenForEffectiveSettings(onValues);

    expect(() => fake.dispatch(answer({ "dial.mode": "a" }))).not.toThrow();
    expect(error).toHaveBeenCalledTimes(1);

    fake.dispatch(answer({ "dial.mode": "b" }));

    expect(onValues).toHaveBeenLastCalledWith({ "dial.mode": "b" });
  });

  it("sends the request even when the connection info resolves to nothing usable", async () => {
    const fake = fakeClient();

    fake.client.getConnectionInfo.mockImplementation(() => Promise.reject(new Error("no registration")));

    listenForEffectiveSettings(vi.fn());
    await flush();

    expect(fake.client.send).toHaveBeenCalledWith("sendToPlugin", REQUEST);
  });

  it("stops delivering once stopped, and a request not yet sent is never sent", async () => {
    const fake = fakeClient();
    const onValues = vi.fn();

    const stop = listenForEffectiveSettings(onValues);

    stop();
    stop();
    fake.connect();
    await flush();
    fake.dispatch(answer({ "dial.mode": "cycle-driving" }));

    expect(fake.client.send).not.toHaveBeenCalled();
    expect(onValues).not.toHaveBeenCalled();
    expect(fake.handlerCount()).toBe(0);
    expect(fake.client.sendToPropertyInspector.unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("stops delivering once stopped on an event that cannot unsubscribe", () => {
    const fake = fakeClient();
    const onValues = vi.fn();

    (fake.client.sendToPropertyInspector as { unsubscribe?: unknown }).unsubscribe = undefined;

    const stop = listenForEffectiveSettings(onValues);

    stop();
    fake.dispatch(answer({ "dial.mode": "cycle-driving" }));

    expect(fake.handlerCount()).toBe(1);
    expect(onValues).not.toHaveBeenCalled();
  });

  it("does nothing without an sdpi client", async () => {
    const stop = listenForEffectiveSettings(vi.fn());

    await flush();

    expect(() => stop()).not.toThrow();
  });

  it("does nothing with a client that has no sendToPropertyInspector event: nothing could hear an answer", async () => {
    const send = vi.fn();

    (globalThis as Global).SDPIComponents = { streamDeckClient: { send, getConnectionInfo: async () => ({}) } };

    listenForEffectiveSettings(vi.fn());
    await flush();

    expect(send).not.toHaveBeenCalled();
  });

  it("does nothing in the settings window, whose page belongs to no action", async () => {
    const fake = fakeClient();
    const onValues = vi.fn();

    (window as unknown as Global)[SETTINGS_WINDOW_FLAG] = true;

    listenForEffectiveSettings(onValues);
    fake.connect();
    await flush();
    fake.dispatch(answer({ "dial.mode": "cycle-driving" }));

    expect(fake.client.sendToPropertyInspector.subscribe).not.toHaveBeenCalled();
    expect(fake.client.send).not.toHaveBeenCalled();
    expect(onValues).not.toHaveBeenCalled();
  });
});

describe("installEffectiveSettings", () => {
  it("exposes the listener as irdEffectiveSettings", () => {
    const win: { irdEffectiveSettings?: (onValues: EffectiveValuesCallback) => StopListening } = {};

    installEffectiveSettings(win);

    expect(typeof win.irdEffectiveSettings).toBe("function");
  });

  it("is idempotent: an existing irdEffectiveSettings is kept", () => {
    const existing = vi.fn(() => () => {});
    const win = { irdEffectiveSettings: existing };

    installEffectiveSettings(win);

    expect(win.irdEffectiveSettings).toBe(existing);
  });
});

/**
 * The same round trip against the REAL vendored sdpi-components bundle, so the
 * shape the listener assumes (the `sendToPropertyInspector` event manager, the
 * whole frame as its argument, `send` writing a `sendToPlugin` frame) is pinned
 * to what sdpi actually does rather than to the fake above.
 */
describe("against the vendored sdpi-components bundle", () => {
  type Frame = { event: string; action?: string; context?: string; payload?: unknown };

  const sent: Frame[] = [];

  class FakeSocket {
    static last: FakeSocket | undefined;

    onopen: (() => void) | null = null;
    onmessage: ((message: { data: string }) => void) | null = null;

    constructor() {
      FakeSocket.last = this;
      queueMicrotask(() => this.onopen?.());
    }

    send(data: string): void {
      sent.push(JSON.parse(data) as Frame);
    }
  }

  const ACTION = { action: "com.example.action", context: "ctx", device: "dev" };

  let sdpi: unknown;

  async function settle(): Promise<void> {
    for (let i = 0; i < 2; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  }

  function receive(message: Record<string, unknown>): void {
    FakeSocket.last?.onmessage?.({ data: JSON.stringify(message) });
  }

  beforeAll(async () => {
    (globalThis as unknown as { WebSocket: unknown }).WebSocket = FakeSocket;

    // A path, not a `new URL(…)`: under jsdom the global URL is not the one `fileURLToPath` accepts.
    const here = path.dirname(fileURLToPath(import.meta.url));
    const bundle = readFileSync(path.join(here, "../../browser/sdpi-components.js"), "utf-8");

    new Function(bundle)();

    sdpi = (globalThis as Global).SDPIComponents;

    (
      window as unknown as {
        connectElgatoStreamDeckSocket: (
          port: number,
          uuid: string,
          event: string,
          info: string,
          action: string,
        ) => void;
      }
    ).connectElgatoStreamDeckSocket(
      1,
      "pi",
      "registerPropertyInspector",
      "{}",
      JSON.stringify({ ...ACTION, payload: { settings: {} } }),
    );
    await settle();
  });

  beforeEach(() => {
    (globalThis as Global).SDPIComponents = sdpi;
    sent.length = 0;
  });

  it("asks once through sendToPlugin and delivers the plugin's answer and push", async () => {
    const onValues = vi.fn();

    const stop = listenForEffectiveSettings(onValues);

    await settle();

    expect(sent.filter((frame) => frame.event === "sendToPlugin")).toEqual([
      { event: "sendToPlugin", context: "pi", action: ACTION.action, payload: REQUEST },
    ]);

    receive({ ...ACTION, event: "sendToPropertyInspector", payload: answerPayload("cycle-driving") });
    receive({ ...ACTION, event: "sendToPropertyInspector", payload: { event: "voicePackStatus", version: 1 } });
    receive({ ...ACTION, event: "didReceiveSettings", payload: { settings: { "dial.mode": "ignored" } } });
    receive({ ...ACTION, event: "sendToPropertyInspector", payload: answerPayload("cycle-camera") });

    expect(onValues.mock.calls).toEqual([[{ "dial.mode": "cycle-driving" }], [{ "dial.mode": "cycle-camera" }]]);

    stop();
    receive({ ...ACTION, event: "sendToPropertyInspector", payload: answerPayload("cycle-tv") });

    expect(onValues).toHaveBeenCalledTimes(2);
  });

  function answerPayload(mode: string): Record<string, unknown> {
    return { event: EFFECTIVE_SETTINGS_EVENT, version: EFFECTIVE_SETTINGS_VERSION, values: { "dial.mode": mode } };
  }
});
