import type { IDeckActionContext } from "@iracedeck/deck-core";
import { describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "./context-settings-action.test-support.js";

/**
 * The fake base's effective-settings half (#1864): the real channel, reset on
 * appear and disappear as `BaseAction` resets it, so an action test that
 * overrides `effectiveSettings` sees the real answer and push.
 */
class FakeAction extends ContextSettingsActionBase {
  logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  focus = "always";

  protected override effectiveSettings(): Record<string, string> {
    return { focusMode: this.focus };
  }

  publish(action: IDeckActionContext): Promise<void> {
    return this.publishEffectiveSettings({ action });
  }
}

function context(id = "ctx-1"): { action: IDeckActionContext; sent: unknown[] } {
  const sent: unknown[] = [];
  const action = {
    id,
    sendToPropertyInspector: async (payload: unknown) => {
      sent.push(payload);
    },
  } as unknown as IDeckActionContext;

  return { action, sent };
}

const REQUEST = { event: "effectiveSettingsRequest", version: 1 };
const answer = (focusMode: string) => ({ event: "effectiveSettings", version: 1, values: { focusMode } });

describe("ContextSettingsActionBase effective settings (#1864)", () => {
  it("answers a request from the action's effectiveSettings and ignores any other message", async () => {
    const fake = new FakeAction();
    const { action, sent } = context();

    await fake.onSendToPlugin({ action, message: { event: "other" } });
    await fake.onSendToPlugin({ action, message: REQUEST });

    expect(sent).toEqual([answer("always")]);
  });

  it("answers with no values when the action declares none", async () => {
    const fake = new (class extends ContextSettingsActionBase {
      logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    })();
    const { action, sent } = context();

    await fake.onSendToPlugin({ action, message: REQUEST });

    expect(sent).toEqual([{ event: "effectiveSettings", version: 1, values: {} }]);
  });

  it("pushes only a change", async () => {
    const fake = new FakeAction();
    const { action, sent } = context();

    await fake.onSendToPlugin({ action, message: REQUEST });
    await fake.publish(action);
    fake.focus = "never";
    await fake.publish(action);

    expect(sent).toEqual([answer("always"), answer("never")]);
  });

  it.each(["onWillAppear", "onWillDisappear"] as const)(
    "forgets what the PI was last sent on %s, so the next push goes out",
    async (member) => {
      const fake = new FakeAction();
      const { action, sent } = context();

      await fake.onSendToPlugin({ action, message: REQUEST });
      await fake[member]({ action, payload: { settings: {} } });
      await fake.publish(action);

      expect(sent).toEqual([answer("always"), answer("always")]);
    },
  );
});
