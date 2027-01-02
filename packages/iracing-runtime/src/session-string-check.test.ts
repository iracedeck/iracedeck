import { SESSION_STRING_WARNING_ID } from "@iracedeck/deck-iracing";
import { HEALTHY_SESSION_INFO, type SessionInfoHealth } from "@iracedeck/iracing-sdk";
import { clearWarning, setWarning } from "@iracedeck/settings";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { createSessionStringSubscriber } from "./session-string-check.js";

vi.mock("@iracedeck/settings", () => ({ clearWarning: vi.fn(), setWarning: vi.fn() }));

const repaired = (): SessionInfoHealth => ({
  repairedKeys: ["DriverInfo.Drivers[].AbbrevName"],
  failed: null,
  legacyMode: true,
});

describe("createSessionStringSubscriber (#1916)", () => {
  let sessionInfo: Record<string, unknown> | null;
  let health: SessionInfoHealth;
  let tick: (connected?: boolean) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    sessionInfo = {};
    health = HEALTHY_SESSION_INFO;

    const subscriber = createSessionStringSubscriber({
      getSessionInfo: () => sessionInfo,
      getSessionInfoHealth: () => health,
    });

    tick = (connected = true) => subscriber({}, connected);
  });

  it("raises the banner once for a repaired string and clears it once for a clean one", () => {
    health = repaired();
    tick();
    tick();

    expect(setWarning).toHaveBeenCalledExactlyOnceWith(SESSION_STRING_WARNING_ID, "warning", expect.any(String));

    health = HEALTHY_SESSION_INFO;
    tick();
    tick();

    expect(clearWarning).toHaveBeenCalledExactlyOnceWith(SESSION_STRING_WARNING_ID);
  });

  it("raises the banner for a string that did not parse, though there is no session info", () => {
    sessionInfo = null;
    health = { repairedKeys: [], failed: "Unexpected token", legacyMode: false };
    tick();

    expect(setWarning).toHaveBeenCalledOnce();
  });

  it("leaves the banner alone on a disconnect and until the next connection's string is read", () => {
    health = repaired();
    tick();
    tick(false);
    sessionInfo = null;
    health = HEALTHY_SESSION_INFO;
    tick();

    expect(clearWarning).not.toHaveBeenCalled();

    sessionInfo = {};
    tick();

    expect(clearWarning).toHaveBeenCalledOnce();
  });

  it("writes again on the next tick after a write that threw", () => {
    health = repaired();
    vi.mocked(setWarning).mockImplementationOnce(() => {
      throw new Error("store");
    });

    expect(() => tick()).toThrow("store");
    tick();

    expect(setWarning).toHaveBeenCalledTimes(2);
  });
});
