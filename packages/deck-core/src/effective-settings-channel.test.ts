import { EFFECTIVE_SETTINGS_EVENT, EFFECTIVE_SETTINGS_REQUEST_EVENT } from "@iracedeck/app-constants";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { describe, expect, it, vi } from "vitest";

import { EffectiveSettingsChannel, type EffectiveSettingsValues } from "./effective-settings-channel.js";
import type { IDeckActionContext, IDeckSendToPluginEvent } from "./types.js";

type Send = (payload: Readonly<Record<string, unknown>>) => Promise<void>;

function createLogger(): ILogger & {
  debug: ReturnType<typeof vi.fn<(message: string) => void>>;
  warn: ReturnType<typeof vi.fn<(message: string) => void>>;
} {
  return { ...silentLogger, debug: vi.fn<(message: string) => void>(), warn: vi.fn<(message: string) => void>() };
}

function context(
  id: string,
  send: Send = async () => undefined,
): IDeckActionContext & { send: ReturnType<typeof vi.fn<Send>> } {
  const spy = vi.fn<Send>(send);

  return {
    id,
    send: spy,
    setImage: async () => undefined,
    setTitle: async () => undefined,
    setSettings: async () => undefined,
    isKey: () => false,
    isDial: () => true,
    setFeedback: async () => undefined,
    setFeedbackLayout: async () => undefined,
    setTriggerDescription: async () => undefined,
    dialCanvas: () => null,
    setDialCanvas: async () => undefined,
    sendToPropertyInspector: spy,
  };
}

const REQUEST = { event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: 1 } as const;

function request(
  action: IDeckActionContext,
  message: Readonly<Record<string, unknown>> = REQUEST,
  ended = false,
): IDeckSendToPluginEvent {
  return { action, message, isSuperseded: () => ended, hasAppearanceEnded: () => ended };
}

/** A channel over a mutable per-context map, with its logger. */
function setUp(initial: Record<string, EffectiveSettingsValues> = {}) {
  const values = new Map<string, EffectiveSettingsValues>(Object.entries(initial));
  const logger = createLogger();
  const read = vi.fn((contextId: string): EffectiveSettingsValues => values.get(contextId) ?? {});
  const channel = new EffectiveSettingsChannel(logger, read);

  return { channel, values, logger, read };
}

const answer = (values: EffectiveSettingsValues) => ({ event: EFFECTIVE_SETTINGS_EVENT, version: 1, values });

describe("EffectiveSettingsChannel (#1864)", () => {
  describe("handle", () => {
    it("answers a request with the reader's values for the event's context", async () => {
      const { channel, read } = setUp({ "ctx-1": { "dial.mode": "cycle-driving" } });
      const action = context("ctx-1");

      await channel.handle(request(action));

      expect(read).toHaveBeenCalledWith("ctx-1");
      expect(action.send.mock.calls).toEqual([[answer({ "dial.mode": "cycle-driving" })]]);
    });

    it("answers a request carrying unknown fields", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.handle(request(action, { ...REQUEST, paths: ["a"], note: "newer PI" }));

      expect(action.send.mock.calls).toEqual([[answer({ a: 1 })]]);
    });

    it("answers values: {} when the reader reports nothing", async () => {
      const { channel } = setUp();
      const action = context("ctx-key");

      await channel.handle(request(action));

      expect(action.send.mock.calls).toEqual([[answer({})]]);
    });

    it.each([
      ["another event", { event: "openSettings" }],
      ["the answer's own event", { event: EFFECTIVE_SETTINGS_EVENT, version: 1, values: {} }],
      ["another version", { event: EFFECTIVE_SETTINGS_REQUEST_EVENT, version: 2 }],
      ["no version", { event: EFFECTIVE_SETTINGS_REQUEST_EVENT }],
      ["an adapter command", { event: "switchToProfile", profile: "iRacing" }],
    ])("ignores %s, reading nothing", async (_what, message) => {
      const { channel, read, logger } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.handle(request(action, message));

      expect(read).not.toHaveBeenCalled();
      expect(action.send).not.toHaveBeenCalled();
      expect(logger.debug).not.toHaveBeenCalled();
    });

    it("ignores a message that is not an object, should one reach it", async () => {
      const { channel } = setUp();
      const action = context("ctx-1");

      for (const message of [null, [], "effectiveSettingsRequest"]) {
        await channel.handle({ action, message: message as unknown as Record<string, unknown> });
      }

      expect(action.send).not.toHaveBeenCalled();
    });

    it("always answers, even when the values have not changed since the last answer or push", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.publish(request(action));
      await channel.handle(request(action));
      await channel.handle(request(action));

      expect(action.send).toHaveBeenCalledTimes(3);
    });

    it("records the answer as last sent, so a publish of the same values sends nothing", async () => {
      const { channel, values } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.handle(request(action));
      await channel.publish(request(action));

      expect(action.send).toHaveBeenCalledTimes(1);

      values.set("ctx-1", { a: 2 });
      await channel.publish(request(action));

      expect(action.send.mock.calls.at(-1)).toEqual([answer({ a: 2 })]);
    });

    it("answers a request whose appearance has ended, but records nothing for the next appearance", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.handle(request(action, REQUEST, true));

      expect(action.send).toHaveBeenCalledTimes(1);

      await channel.publish(request(action));

      expect(action.send).toHaveBeenCalledTimes(2);
    });

    it("logs the answer at debug, values included", async () => {
      const { channel, logger } = setUp({ "ctx-1": { "dial.mode": "cycle-car" } });

      await channel.handle(request(context("ctx-1")));

      expect(logger.debug.mock.calls).toEqual([['Answered effective settings for ctx-1: {"dial.mode":"cycle-car"}']]);
    });
  });

  describe("publish", () => {
    it("sends the first time, then once per changed value, never twice for the same JSON", async () => {
      const { channel, values } = setUp({ "ctx-1": { "dial.mode": "a" } });
      const action = context("ctx-1");

      await channel.publish(request(action));
      await channel.publish(request(action));

      values.set("ctx-1", { "dial.mode": "b" });
      await channel.publish(request(action));
      await channel.publish(request(action));

      values.set("ctx-1", { "dial.mode": "a" });
      await channel.publish(request(action));

      expect(action.send.mock.calls).toEqual([
        [answer({ "dial.mode": "a" })],
        [answer({ "dial.mode": "b" })],
        [answer({ "dial.mode": "a" })],
      ]);
    });

    it("treats the same values in another key order as no change", async () => {
      const { channel, values } = setUp({ "ctx-1": { a: 1, b: 2 } });
      const action = context("ctx-1");

      await channel.publish(request(action));
      values.set("ctx-1", { b: 2, a: 1 });
      await channel.publish(request(action));

      expect(action.send).toHaveBeenCalledTimes(1);
    });

    it("sends nothing, and reads nothing, when the event's appearance has ended", async () => {
      const { channel, read } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.publish(request(action, REQUEST, true));

      expect(read).not.toHaveBeenCalled();
      expect(action.send).not.toHaveBeenCalled();
    });

    it("sends for an event that carries no arrival fields", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.publish({ action });

      expect(action.send).toHaveBeenCalledTimes(1);
    });

    it("keeps each context's last sent apart", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 }, "ctx-2": { a: 1 } });
      const one = context("ctx-1");
      const two = context("ctx-2");

      await channel.publish(request(one));
      await channel.publish(request(two));
      await channel.publish(request(one));

      expect(one.send).toHaveBeenCalledTimes(1);
      expect(two.send).toHaveBeenCalledTimes(1);
    });

    it("sends a copy of the values, so a reader's later change does not alter what was sent", async () => {
      const shared: Record<string, string> = { a: "1" };
      const action = context("ctx-1");
      const channel = new EffectiveSettingsChannel(silentLogger, () => shared);

      await channel.publish({ action });
      shared.a = "2";

      expect(action.send.mock.calls[0]?.[0]).toEqual(answer({ a: "1" }));
    });

    it("logs the push at debug, values included", async () => {
      const { channel, logger } = setUp({ "ctx-1": { "dial.mode": "cycle-driving", n: 2, on: true } });

      await channel.publish(request(context("ctx-1")));

      expect(logger.debug.mock.calls).toEqual([
        ['Pushed effective settings to ctx-1: {"dial.mode":"cycle-driving","n":2,"on":true}'],
      ]);
    });
  });

  describe("appear and disappear", () => {
    it("appear resets last sent, so the next publish sends unchanged values", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.publish(request(action));
      channel.appear("ctx-1");
      await channel.publish(request(action));

      expect(action.send).toHaveBeenCalledTimes(2);
    });

    it("disappear drops last sent, so a context seen again starts afresh", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      await channel.handle(request(action));
      channel.disappear("ctx-1");
      await channel.publish(request(action));

      expect(action.send).toHaveBeenCalledTimes(2);
    });

    it("touch only their own context", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 }, "ctx-2": { a: 1 } });
      const one = context("ctx-1");
      const two = context("ctx-2");

      await channel.publish(request(one));
      await channel.publish(request(two));
      channel.appear("ctx-2");
      channel.disappear("ctx-3");
      await channel.publish(request(one));
      await channel.publish(request(two));

      expect(one.send).toHaveBeenCalledTimes(1);
      expect(two.send).toHaveBeenCalledTimes(2);
    });
  });

  describe("failures", () => {
    it("logs a rejected answer at debug and does not throw", async () => {
      const { channel, logger } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1", () => Promise.reject(new Error("socket closed")));

      await expect(channel.handle(request(action))).resolves.toBeUndefined();

      expect(logger.debug.mock.calls).toEqual([["Could not send effective settings to ctx-1: Error: socket closed"]]);
    });

    it("logs a send that throws synchronously at debug and does not throw", async () => {
      const { channel, logger } = setUp({ "ctx-1": { a: 1 } });
      const action = context("ctx-1");

      action.sendToPropertyInspector = () => {
        throw new Error("no route");
      };

      await expect(channel.publish(request(action))).resolves.toBeUndefined();

      expect(logger.debug.mock.calls).toEqual([["Could not send effective settings to ctx-1: Error: no route"]]);
    });

    it("a rejected push is tried again by the next publish of the same values", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 } });
      let fail = true;
      const action = context("ctx-1", async () => {
        if (fail) throw new Error("socket closed");
      });

      await channel.publish(request(action));
      fail = false;
      await channel.publish(request(action));
      await channel.publish(request(action));

      expect(action.send).toHaveBeenCalledTimes(2);
    });

    it("a push that rejects late forgets only its own record, never a later send's of the same values", async () => {
      const { channel, values } = setUp({ "ctx-1": { a: 1 } });
      let rejectFirst!: (error: Error) => void;
      const sends: Send[] = [
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      ];
      const action = context("ctx-1", (payload) => (sends.shift() ?? (async () => undefined))(payload));

      const first = channel.publish(request(action));

      values.set("ctx-1", { a: 2 });
      await channel.publish(request(action));
      values.set("ctx-1", { a: 1 });
      await channel.publish(request(action));
      rejectFirst(new Error("socket closed"));
      await first;
      await channel.publish(request(action));

      expect(action.send).toHaveBeenCalledTimes(3);
    });

    it("a rejected answer to an ended appearance's request forgets no record it did not make", async () => {
      const { channel } = setUp({ "ctx-1": { a: 1 } });
      let fail = false;
      const action = context("ctx-1", async () => {
        if (fail) throw new Error("socket closed");
      });

      await channel.publish(request(action));
      fail = true;
      await channel.handle(request(action, REQUEST, true));
      fail = false;
      await channel.publish(request(action));

      expect(action.send).toHaveBeenCalledTimes(2);
    });

    it("a reader that throws is warned, sends nothing and does not throw", async () => {
      const logger = createLogger();
      const channel = new EffectiveSettingsChannel(logger, () => {
        throw new Error("bad state");
      });
      const action = context("ctx-1");

      await expect(channel.handle(request(action))).resolves.toBeUndefined();
      await expect(channel.publish(request(action))).resolves.toBeUndefined();

      expect(action.send).not.toHaveBeenCalled();
      expect(logger.warn.mock.calls).toEqual([
        ["Could not read effective settings for ctx-1: Error: bad state"],
        ["Could not read effective settings for ctx-1: Error: bad state"],
      ]);
    });

    it("reads the logger at each line, so an owner may replace it after construction", async () => {
      const first = createLogger();
      const second = createLogger();
      let current: ILogger = first;
      const channel = new EffectiveSettingsChannel(
        () => current,
        () => ({ a: 1 }),
      );

      current = second;
      await channel.publish({ action: context("ctx-1") });

      expect(first.debug).not.toHaveBeenCalled();
      expect(second.debug).toHaveBeenCalledTimes(1);
    });
  });
});
