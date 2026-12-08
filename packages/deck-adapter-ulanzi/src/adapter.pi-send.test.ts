/**
 * A context's `sendToPropertyInspector` resolves whatever its payload (#1940),
 * through the real adapter and the real client over a fake socket: a payload
 * `JSON.stringify` cannot serialise is dropped and logged by the client, never
 * a rejection the action would have to catch. The other adapter tests mock the
 * client's PI send, so this is where the two meet on it.
 */
import type { IDeckActionContext } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";
import { describe, expect, it, vi } from "vitest";

import { UlanziPlatformAdapter } from "./adapter.js";

/** WebSocket OPEN readyState constant (mirrors the client's WS_OPEN). */
const WS_OPEN = 1;

/** A fake socket recording each frame written and exposing the handlers the client registers. */
class FakeWebSocket {
  readyState = WS_OPEN;
  readonly sent: string[] = [];
  private readonly handlers = new Map<string, (...args: unknown[]) => void>();

  on(event: string, handler: (...args: unknown[]) => void): void {
    this.handlers.set(event, handler);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  emit(event: string, ...args: unknown[]): void {
    this.handlers.get(event)?.(...args);
  }
}

let lastSocket: FakeWebSocket | undefined;

vi.mock("ws", () => ({
  WebSocket: class {
    constructor() {
      lastSocket = new FakeWebSocket();

      return lastSocket as unknown as object;
    }
  },
}));

// Everything real but the launch arguments, which the test process does not carry.
vi.mock("./ulanzi-client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ulanzi-client.js")>()),
  parseConnectionParams: () => ({ address: "127.0.0.1", port: "3906", language: "en" }),
}));

const ACTION_UUID = "com.x.action";
const CONTEXT = "com.x.action___5___a";

/** The adapter connected to the fake socket, with one context appeared; returns its handle and the debug log. */
async function appeared(): Promise<{
  action: IDeckActionContext;
  socket: FakeWebSocket;
  debug: ReturnType<typeof vi.fn>;
}> {
  const debug = vi.fn();
  const logger: ILogger = {
    trace: vi.fn(),
    debug,
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    withLevel: () => logger,
    createScope: () => logger,
  };
  const adapter = new UlanziPlatformAdapter(logger);
  let action: IDeckActionContext | undefined;

  lastSocket = undefined;
  adapter.registerAction(ACTION_UUID, {
    onWillAppear: async (ev) => {
      action = ev.action;
    },
  });
  adapter.connect();

  const socket = await vi.waitFor(() => {
    if (lastSocket === undefined) throw new Error("the client has not opened its socket yet");

    return lastSocket;
  });

  socket.emit("open");
  socket.emit("message", JSON.stringify({ cmd: "add", uuid: ACTION_UUID, key: "5", actionid: "a", param: {} }));

  const handle = await vi.waitFor(() => {
    if (action === undefined) throw new Error("the context has not appeared yet");

    return action;
  });

  socket.sent.length = 0;
  debug.mockClear();

  return { action: handle, socket, debug };
}

describe("UlanziPlatformAdapter sendToPropertyInspector over the real client (#1940)", () => {
  it("delivers a serialisable payload as the context's cmd frame (delivery check before the drop check)", async () => {
    const { action, socket } = await appeared();

    await expect(action.sendToPropertyInspector({ event: "probe" })).resolves.toBeUndefined();

    expect(socket.sent.map((raw) => JSON.parse(raw) as unknown)).toEqual([
      { cmd: "sendToPropertyInspector", uuid: ACTION_UUID, key: "5", actionid: "a", payload: { event: "probe" } },
    ]);
  });

  it("resolves for a payload JSON cannot serialise, sending nothing and logging the drop", async () => {
    const { action, socket, debug } = await appeared();

    await expect(action.sendToPropertyInspector({ big: 1n })).resolves.toBeUndefined();

    expect(socket.sent).toEqual([]);
    expect(debug).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^sendToPropertyInspector for ${CONTEXT} dropped: TypeError`)),
    );
  });
});
