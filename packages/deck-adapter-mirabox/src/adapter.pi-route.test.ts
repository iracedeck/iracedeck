import { silentLogger } from "@iracedeck/logger";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VSDPlatformAdapter } from "./adapter.js";
import type { VSDConnectionParams } from "./vsd-client.js";

// The Property Inspector route (#1864) through the REAL `VSDClient` and its
// `routeEvent`, over a fake socket: `adapter.test.ts` mocks the client, so it
// cannot show what `routeEvent`'s await of every per-action handler before the
// global ones does to the `openSettings` listener. Spec:
// docs/superpowers/specs/2026-11-30-issue-1864-plugin-to-pi-channel.md (decision 3).

/** WebSocket OPEN readyState constant (mirrors the client's WS_OPEN). */
const WS_OPEN = 1;

/** A fake socket recording outbound frames and exposing its handlers. */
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

  /** Deliver one host frame as the socket's `message` event does. */
  receive(frame: Record<string, unknown>): void {
    this.emit("message", JSON.stringify(frame));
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

// The real client; only the launch arguments are faked.
vi.mock("./vsd-client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./vsd-client.js")>();
  const params: VSDConnectionParams = {
    port: "12345",
    pluginUuid: "com.test.plugin",
    registerEvent: "registerPlugin",
    hostVersion: null,
  };

  return { ...actual, parseConnectionParams: () => params };
});

const ACTION = "com.test.action";

/** Let every pending microtask and the next macrotask run. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A connected adapter over the fake socket, with its handshake frames cleared. */
async function connectedAdapter(): Promise<{ adapter: VSDPlatformAdapter; socket: FakeWebSocket }> {
  lastSocket = undefined;

  const adapter = new VSDPlatformAdapter(silentLogger);

  adapter.connect();

  // Read through a function: a direct read would stay narrowed to the
  // `undefined` assigned above, since the socket is created inside `connect`.
  const currentSocket = (): FakeWebSocket | undefined => lastSocket;

  await vi.waitFor(() => expect(currentSocket()).toBeDefined());

  const socket = currentSocket();

  if (socket === undefined) throw new Error("connect() created no socket");

  socket.emit("open");
  socket.sent.length = 0;

  return { adapter, socket };
}

describe("VSDPlatformAdapter Property Inspector route through the real client (#1864)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("an openSettings frame arriving while that key's appear task is pending reaches its listener at once", async () => {
    const { adapter, socket } = await connectedAdapter();
    let releaseAppear!: () => void;
    const onWillAppear = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseAppear = resolve;
        }),
    );
    const onSendToPlugin = vi.fn(async () => {});
    const openSettings = vi.fn();

    adapter.registerAction(ACTION, { onWillAppear, onSendToPlugin });
    adapter.onOpenSettingsRequest(openSettings);

    socket.receive({
      event: "willAppear",
      action: ACTION,
      context: "ctx-1",
      payload: { settings: {}, controller: "Keypad" },
    });
    await flush();

    expect(onWillAppear).toHaveBeenCalledOnce();

    socket.receive({ event: "sendToPlugin", action: ACTION, context: "ctx-1", payload: { event: "openSettings" } });
    await flush();

    // The appear is still running, and the listener did not wait for it.
    expect(openSettings).toHaveBeenCalledOnce();
    // The per-action delivery is ordered: it waits for the appearance.
    expect(onSendToPlugin).not.toHaveBeenCalled();

    releaseAppear();
    await vi.waitFor(() => expect(onSendToPlugin).toHaveBeenCalledOnce());

    expect(onSendToPlugin.mock.calls[0]).toEqual([expect.objectContaining({ message: { event: "openSettings" } })]);
  });

  it("an answer from onSendToPlugin goes out as the Elgato v1 sendToPropertyInspector frame", async () => {
    const { adapter, socket } = await connectedAdapter();

    adapter.registerAction(ACTION, {
      onSendToPlugin: async (ev) => {
        await ev.action.sendToPropertyInspector({ event: "answer", echo: ev.message.event });
      },
    });

    socket.receive({
      event: "willAppear",
      action: ACTION,
      context: "ctx-1",
      payload: { settings: {}, controller: "Knob" },
    });
    socket.receive({ event: "sendToPlugin", action: ACTION, context: "ctx-1", payload: { event: "request" } });
    await flush();

    expect(socket.sent.map((raw) => JSON.parse(raw) as unknown)).toEqual([
      {
        event: "sendToPropertyInspector",
        action: ACTION,
        context: "ctx-1",
        payload: { event: "answer", echo: "request" },
      },
    ]);
  });
});
