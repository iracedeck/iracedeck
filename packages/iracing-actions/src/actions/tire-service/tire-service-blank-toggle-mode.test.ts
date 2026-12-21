/**
 * A Toggle Tires key stored with a blank `toggleMode` (#1928): `""` or `null`
 * fails the schema's enum. Until #1863 `migrateTireSettings` then fell back to
 * empty settings and a press sent the change-all macro; now only the blank
 * `toggleMode` is dropped, and the key stays Toggle Tires. `master`'s appear handler
 * filled such a value, and the appearance's writes fill it again: the stamp's
 * own write for an unstamped key (`tireToggleModeFields`), the plain seed for a
 * stamped one (`tireDefaultsSeed`). Runs the REAL `CommonSettings`, so the
 * schema refuses the blank value as production does; `tire-service.test.ts`'s
 * schema mock accepts anything.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ContextSettingsActionBase } from "../../shared/context-settings-action.test-support.js";
import { OrderedActionHost } from "../../shared/ordered-action-host.test-support.js";
import { migrateTireSettings, TireService } from "./tire-service.js";

const { mockSendMessage, mockPitClearTires } = vi.hoisted(() => ({
  mockSendMessage: vi.fn(async (_macro: string) => true),
  mockPitClearTires: vi.fn(() => true),
}));

const STAMP = "9.9.9";

vi.mock("@iracedeck/deck-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-core")>()),
  // The REAL base settings schema: a blank toggleMode fails it as in production.
  CommonSettings: (await import("@iracedeck/deck-core/testing")).CommonSettings,
  // The settings half is the shared fake base, on the REAL ContextSettings (#1761, #1794).
  ConnectionStateAwareAction: class MockConnectionStateAwareAction
    extends (await import("../../shared/context-settings-action.test-support.js")).ContextSettingsActionBase
  {
    logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    sdkController = {
      subscribe: vi.fn(),
      unsubscribe: vi.fn(),
      getConnectionStatus: vi.fn(() => true),
      getCurrentTelemetry: vi.fn(() => ({ PitSvFlags: 0, PlayerTireCompound: 0, PitSvTireCompound: 0 })),
    };
    setKeyImage = vi.fn().mockResolvedValue(undefined);
    setRegenerateCallback = vi.fn();
    updateKeyImage = vi.fn();
  },
  getGlobalTitleSettings: () => ({}),
  getGlobalBorderSettings: () => ({}),
  getGlobalGraphicSettings: () => ({}),
}));

vi.mock("@iracedeck/deck-iracing", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/deck-iracing")>()),
  getCommands: vi.fn(() => ({
    chat: { sendMessage: mockSendMessage },
    pit: { tireCompound: vi.fn(() => true), clearTires: mockPitClearTires },
  })),
  getSDK: vi.fn(() => ({ sdk: { getSessionInfo: () => null } })),
}));

vi.mock("@iracedeck/iracing-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/iracing-sdk")>()),
  // A car that changes each corner on its own, so the macro is the configured tire's.
  getTireChangeGranularity: vi.fn(() => null),
}));

vi.mock("@iracedeck/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@iracedeck/settings")>()),
  getGlobalColors: () => ({}),
}));

/** The change-all-tires macro, which a blank toggleMode used to make a Toggle Tires press send. */
const CHANGE_ALL_MACRO = "#t";

/** The toggle macro for the left-front tire alone. */
const LEFT_FRONT_MACRO = "#!lf";

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  ContextSettingsActionBase.stampVersion = undefined;
});

describe.each([
  ['""', ""],
  ["null", null],
] as const)("a Toggle Tires key stored with toggleMode %s (#1928)", (_case, blank) => {
  it("parses as Toggle Tires on its own tire while the blank value is stored, the blank alone dropped (#1863)", () => {
    const parsed = migrateTireSettings({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank });

    expect(parsed).toMatchObject({ mode: "toggle-tires", tires: ["lf"] });
    expect(parsed.toggleMode).toBeUndefined();
  });

  describe.each([
    ["with no stamp, filled in the stamp's write", {}, "toggle"],
    ["with a stamp, filled by the plain seed", { addedWithVersion: "1.20.0" }, "select"],
  ] as const)("%s", (_label, stamp, filled) => {
    describe.each([
      ["settle at once", false],
      ["settle only when released", true],
    ] as const)("over a host whose sends %s", (_hostCase, holdSends) => {
      it("sends the configured tire's toggle macro on a press after its appearance, not the change-all macro", async () => {
        ContextSettingsActionBase.stampVersion = STAMP;
        const action = new TireService();
        const host = new OrderedActionHost(action, { holdSends });

        host.appear({ mode: "toggle-tires", tires: ["lf"], toggleMode: blank, ...stamp });
        await host.drain();

        expect(host.stored).toMatchObject({ mode: "toggle-tires", tires: ["lf"], toggleMode: filled });
        host.expectNoHandlerErrors();

        // The host delivers its stored settings with the press.
        await action.onKeyDown({ action: host.context, payload: { settings: host.stored ?? {} } } as never);

        expect(mockSendMessage).toHaveBeenCalledExactlyOnceWith(LEFT_FRONT_MACRO);
        expect(mockSendMessage).not.toHaveBeenCalledWith(CHANGE_ALL_MACRO);
        expect(action["logger"].warn).not.toHaveBeenCalled();
      });
    });
  });
});
