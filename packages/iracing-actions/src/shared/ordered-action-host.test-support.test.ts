import { describe, expect, it, vi } from "vitest";

import { OrderedActionHost } from "./ordered-action-host.test-support.js";

type Ev = {
  action: { id: string; isKey(): boolean; isDial(): boolean; setSettings(s: Record<string, unknown>): Promise<void> };
  payload: { settings: Record<string, unknown> };
  isSuperseded(): boolean;
  hasAppearanceEnded(): boolean;
};

/** An action that records every event it is handed, and runs `appearBody` inside its appear. */
function recordingAction(appearBody?: (ev: Ev) => Promise<void>) {
  const events: { kind: string; ev: Ev }[] = [];

  return {
    events,
    async onWillAppear(ev: Ev) {
      events.push({ kind: "willAppear", ev });
      await appearBody?.(ev);
    },
    async onDidReceiveSettings(ev: Ev) {
      events.push({ kind: "didReceiveSettings", ev });
    },
    async onWillDisappear(ev: Ev) {
      events.push({ kind: "willDisappear", ev });
    },
  };
}

describe("OrderedActionHost (#1794)", () => {
  it("delivers each event with the settings stored at its arrival, on a key context by default", async () => {
    const action = recordingAction();
    const host = new OrderedActionHost(action);

    host.appear({ mode: "a" });
    host.piWrite({ mode: "b" });
    host.disappear();
    await host.drain();

    expect(action.events.map(({ kind, ev }) => [kind, ev.payload.settings])).toEqual([
      ["willAppear", { mode: "a" }],
      ["didReceiveSettings", { mode: "b" }],
      ["willDisappear", { mode: "b" }],
    ]);
    expect(host.context.id).toBe("ctx-1");
    expect(host.context.isKey()).toBe(true);
    expect(host.context.isDial()).toBe(false);
    host.expectNoHandlerErrors();
  });

  it("builds a dial context when asked", () => {
    const host = new OrderedActionHost(recordingAction(), { surface: "dial", contextId: "d1" });

    expect(host.context.id).toBe("d1");
    expect(host.context.isDial()).toBe(true);
    expect(host.context.isKey()).toBe(false);
  });

  it("gives each event the real arrival tokens: a PI change arriving during the appear supersedes it", async () => {
    const action = recordingAction(() => new Promise((resolve) => setImmediate(resolve)));
    const host = new OrderedActionHost(action);

    host.appear({ mode: "a" });
    host.piWrite({ mode: "b" });
    await host.drain();

    const [appear, receive] = action.events;

    expect(appear.ev.isSuperseded()).toBe(true);
    expect(receive.ev.isSuperseded()).toBe(false);
    expect(appear.ev.hasAppearanceEnded()).toBe(false);

    host.disappear();
    await host.drain();

    expect(appear.ev.hasAppearanceEnded()).toBe(true);
  });

  it("stores and records each plugin write, settling at once by default", async () => {
    let settled = false;
    const host = new OrderedActionHost(
      recordingAction(async (ev) => {
        await ev.action.setSettings({ mode: "a", seeded: true });
        settled = true;
      }),
    );

    host.appear({ mode: "a" });
    await host.drain();

    expect(settled).toBe(true);
    expect(host.sent).toEqual([{ mode: "a", seeded: true }]);
    expect(host.stored).toEqual({ mode: "a", seeded: true });
  });

  it("holds each send until released when asked, storing it at once", async () => {
    let settled = false;
    const host = new OrderedActionHost(
      recordingAction(async (ev) => {
        await ev.action.setSettings({ mode: "a", seeded: true });
        settled = true;
      }),
      { holdSends: true },
    );

    host.appear({ mode: "a" });
    await new Promise((resolve) => setImmediate(resolve));

    expect(host.stored).toEqual({ mode: "a", seeded: true });
    expect(settled).toBe(false);

    host.releaseSends();
    await new Promise((resolve) => setImmediate(resolve));

    expect(settled).toBe(true);
  });

  it("collects a handler's rejection and names it", async () => {
    const host = new OrderedActionHost(
      recordingAction(async () => {
        throw new Error("boom");
      }),
    );

    host.appear({});
    await host.drain();

    expect(host.handlerErrors).toEqual([new Error("boom")]);
    expect(() => host.expectNoHandlerErrors()).toThrow(/boom/);
  });

  it("hands the action a context whose title and image calls resolve", async () => {
    const host = new OrderedActionHost(recordingAction());
    const resolved = vi.fn();

    await host.context.setTitle("").then(resolved);
    await host.context.setImage("x").then(resolved);

    expect(resolved).toHaveBeenCalledTimes(2);
  });

  it("drains a handler of many sequential held writes to the end", async () => {
    const host = new OrderedActionHost(
      recordingAction(async (ev) => {
        for (let n = 1; n <= 20; n += 1) await ev.action.setSettings({ n });
      }),
      { holdSends: true },
    );

    host.appear({});
    await host.drain();

    expect(host.sent).toHaveLength(20);
    expect(host.stored).toEqual({ n: 20 });
    host.expectNoHandlerErrors();
  });

  it("throws from drain rather than return while a handler is still blocked", async () => {
    const host = new OrderedActionHost(recordingAction(() => new Promise<void>(() => {})));

    host.appear({});

    await expect(host.drain()).rejects.toThrow("1 handler(s) still running");
  });
});
