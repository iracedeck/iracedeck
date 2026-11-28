import { afterEach, describe, expect, it, vi } from "vitest";

import {
  classifyController,
  getConnectionInfo,
  installResolveController,
  resolveController,
  sendToPlugin,
} from "./sdpi-client.js";

type Global = { SDPIComponents?: unknown };

function setClient(client: unknown): void {
  (globalThis as Global).SDPIComponents = client === undefined ? undefined : { streamDeckClient: client };
}

/** A client whose registration reports this controller, as `dial-controller.ejs`' tests built it before #1813. */
function withController(controller: unknown): void {
  setClient({ send: vi.fn(), getConnectionInfo: async () => ({ actionInfo: { payload: { controller } } }) });
}

afterEach(() => {
  (globalThis as Global).SDPIComponents = undefined;
});

describe("classifyController", () => {
  it.each([
    ["Encoder", "Encoder"],
    ["Knob", "Encoder"],
    ["Keypad", "Keypad"],
    ["Information", "Keypad"],
    [undefined, "Keypad"],
    [null, "Keypad"],
    [42, "Keypad"],
  ])("classifies %s as %s", (controller, expected) => {
    expect(classifyController(controller)).toBe(expected);
  });
});

describe("resolveController: what dial-controller.ejs' inline resolver answered, now from the bundle (#1329, #1813)", () => {
  it.each([
    ["Encoder", "Encoder"],
    ["Knob", "Encoder"],
    ["Keypad", "Keypad"],
    ["Information", "Keypad"],
    [undefined, "Keypad"],
  ])("resolves a reported controller of %s to %s", async (controller, expected) => {
    withController(controller);

    expect(await resolveController()).toBe(expected);
  });

  it("resolves a keypad when there is no sdpi client", async () => {
    expect(await resolveController()).toBe("Keypad");
  });

  it("resolves a keypad when the registration carries no actionInfo or payload", async () => {
    for (const info of [{}, { actionInfo: {} }, { actionInfo: null }, "not an object", null]) {
      setClient({ send: vi.fn(), getConnectionInfo: async () => info });

      expect(await resolveController(), JSON.stringify(info)).toBe("Keypad");
    }
  });

  it('resolves null when the lookup throws, which every `=== "Encoder"` caller keeps as the keypad view', async () => {
    setClient({
      send: vi.fn(),
      getConnectionInfo: async () => {
        throw new Error("host gone");
      },
    });

    expect(await resolveController()).toBeNull();
  });

  it("resolves null when the client has no getConnectionInfo, as the inline call threw on one", async () => {
    setClient({ send: vi.fn() });

    expect(await resolveController()).toBeNull();
  });
});

describe("getConnectionInfo", () => {
  it("returns the registration the client holds", async () => {
    const info = {
      actionInfo: { action: "com.iracedeck.sd.core.replay-transport", payload: { controller: "Keypad" } },
    };

    setClient({ send: vi.fn(), getConnectionInfo: async () => info });

    expect(await getConnectionInfo()).toBe(info);
  });

  it("returns null with no client, a non-object, a missing method or a throwing lookup", async () => {
    expect(await getConnectionInfo()).toBeNull();

    setClient({ send: vi.fn(), getConnectionInfo: async () => "x" });
    expect(await getConnectionInfo()).toBeNull();

    setClient({ send: vi.fn() });
    expect(await getConnectionInfo()).toBeNull();

    setClient({
      send: vi.fn(),
      getConnectionInfo: () => Promise.reject(new Error("gone")),
    });
    expect(await getConnectionInfo()).toBeNull();
  });
});

describe("installResolveController", () => {
  it("installs resolveController as irdResolveController", async () => {
    const win: { irdResolveController?: () => Promise<"Encoder" | "Keypad" | null> } = {};

    installResolveController(win);
    withController("Knob");

    expect(win.irdResolveController).toBe(resolveController);
    expect(await win.irdResolveController?.()).toBe("Encoder");
  });

  it("leaves an already installed resolver in place, so a second bundle load is a no-op", () => {
    const first = async (): Promise<"Keypad"> => "Keypad";
    const win: { irdResolveController?: () => Promise<"Encoder" | "Keypad" | null> } = {
      irdResolveController: first,
    };

    installResolveController(win);

    expect(win.irdResolveController).toBe(first);
  });
});

describe("sendToPlugin", () => {
  it("sends through the client and reports whether one was there", () => {
    const send = vi.fn(async () => undefined);

    expect(sendToPlugin({ event: "x" })).toBe(false);

    setClient({ send });

    expect(sendToPlugin({ event: "x" })).toBe(true);
    expect(send).toHaveBeenCalledWith("sendToPlugin", { event: "x" });
  });
});
