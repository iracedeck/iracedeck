/**
 * Tests for BaseAction: the image store, the flag overlay (its gating,
 * lifecycle, duration auto-stop of issue #490 and sim connection),
 * regenerate-callback reconciliation, title template updates, and the one
 * image funnel that draws the disconnected look (#1599) and the deprecation
 * badge (#1813), and the dial-screen funnel every dial frame and name card
 * passes (#1670), with the dial record and redraw of the badge (#1813).
 *
 * The harness serves a fake sim connection so the flag-overlay and title
 * subscriptions register callbacks the test can drive directly via fake timers.
 */
import type { Deprecation } from "@iracedeck/app-constants";
import type { OverlayBuilder } from "@iracedeck/icon-composer";
import { type ILogger, silentLogger } from "@iracedeck/logger";
import { onGlobalSettingsChange } from "@iracedeck/settings";
import { templateContextFromMaps } from "@iracedeck/template-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BaseAction } from "./base-action.js";
import { arrivalEventFields, CONTEXT_EVENT_WAIT_LIMIT_MS, ContextEventOrder } from "./context-event-order.js";
import type { ContextSettingsUpdater, FirstAppearanceFields, SeedOptions } from "./context-settings.js";
import {
  CORNER_BADGE_SCALE,
  type DialCanvasProfile,
  SD_PLUS_STRIP_CANVAS,
  STREAM_DOCK_KNOB_CANVAS,
} from "./dial-canvas.js";
import { createFakeSimConnection, type FakeSimConnection } from "./fake-sim-connection.test-support.js";
import { _resetPluginConfig, initPluginConfig } from "./plugin-config.js";
import { _resetSimConnection, initializeSimConnection, type OverlayFlag } from "./sim-connection.js";
import { registerTemplateNamespace } from "./template-namespace-registry.js";
import { resolveTitleTemplate } from "./title-template.js";
import type {
  IDeckActionContext,
  IDeckActionHandler,
  IDeckDidReceiveSettingsEvent,
  IDeckEvent,
  IDeckWillAppearEvent,
  IDeckWillDisappearEvent,
} from "./types.js";

// The real sim-connection singleton, initialised with a fake per test, so the
// pre-initialisation queue and its replay are exercised as they run in the plugin.
const sim: { fake: FakeSimConnection | null } = { fake: null };

const { mockGetGlobalSettings } = vi.hoisted(() => ({
  mockGetGlobalSettings: vi.fn<() => Record<string, unknown>>(() => ({})),
}));

vi.mock("@iracedeck/settings", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;

  return {
    ...actual,
    getGlobalSettings: mockGetGlobalSettings,
    onGlobalSettingsChange: vi.fn(() => () => {}),
  };
});

/** What the mocked disconnected look turns an image into, so a test can see which sends were decorated. */
const decorated = (svg: string): string => `DISCONNECTED(${svg})`;

/** What the mocked deprecation badge turns an image into (#1813). */
const deprecated = (svg: string): string => `DEPRECATED(${svg})`;

/**
 * `composer.real` switches the mocked overlays to icon-composer's own, for the
 * tests that compare the funnel's bytes with the real drawing. Otherwise
 * `applyOverlays` wraps the image in each builder's tag, in the builders'
 * order, so `DEPRECATED(DISCONNECTED(x))` says both were drawn, deprecation last.
 */
const { composer } = vi.hoisted(() => ({ composer: { real: false } }));

vi.mock("@iracedeck/icon-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@iracedeck/icon-composer")>();
  type Tagged = OverlayBuilder & { look?: string };
  const tag = (builder: OverlayBuilder, look: string): Tagged => Object.assign(builder, { look });

  return {
    ...actual,
    applyOverlays: vi.fn((svg: string, builders: readonly Tagged[]) =>
      composer.real
        ? actual.applyOverlays(svg, builders)
        : builders.reduce((image, builder) => `${builder.look}(${image})`, svg),
    ),
    disconnectedOverlay: () => tag(actual.disconnectedOverlay(), "DISCONNECTED"),
    deprecationOverlay: (options?: Parameters<typeof actual.deprecationOverlay>[0]) =>
      tag(actual.deprecationOverlay(options), "DEPRECATED"),
  };
});

const FLAG_YELLOW: OverlayFlag = { label: "YELLOW", color: "#f1c40f", textColor: "#1a1a1a", pulse: false };
const FLAG_BLUE: OverlayFlag = { label: "BLUE", color: "#3498db", textColor: "#ffffff", pulse: false };

beforeEach(() => {
  _resetSimConnection();
  sim.fake = createFakeSimConnection();
  initializeSimConnection(sim.fake.connection);
});

class TestAction extends BaseAction {
  /** The contexts {@link showsDisconnected} answers true for. */
  readonly disconnectedContexts = new Set<string>();

  /** When set, {@link showsDisconnected} throws it. */
  decideError: Error | null = null;

  /** When set, {@link showsDeprecation} throws it (#1813). */
  deprecationDecideError: Error | null = null;

  protected override showsDisconnected(contextId: string): boolean {
    if (this.decideError) throw this.decideError;

    return this.disconnectedContexts.has(contextId);
  }

  protected override showsDeprecation(contextId: string, surface: "key" | "dial"): boolean {
    if (this.deprecationDecideError) throw this.deprecationDecideError;

    return super.showsDeprecation(contextId, surface);
  }

  // Expose protected showsDeprecation's own answer (#1813).
  deprecatedOn(contextId: string, surface: "key" | "dial"): boolean {
    return this.showsDeprecation(contextId, surface);
  }

  // Expose protected getContextSettings.
  settingsOf(contextId: string): unknown {
    return this.getContextSettings(contextId);
  }

  // Expose protected refreshAllImages, which the presence listener calls.
  refreshAll(only?: (contextId: string) => boolean): void {
    this.refreshAllImages(only);
  }

  // Expose the protected `flagOverlayActive` set for assertions.
  getOverlayActive(): Set<string> {
    return (this as unknown as { flagOverlayActive: Set<string> }).flagOverlayActive;
  }

  // Expose protected setKeyImage so tests can register a context — the
  // overlay code skips contexts that aren't in `this.contexts`.
  registerKey(ev: IDeckWillAppearEvent<Record<string, unknown>>, svg: string): Promise<void> {
    return (this as unknown as { setKeyImage: (e: unknown, s: string) => Promise<void> }).setKeyImage(ev, svg);
  }

  // Expose protected setRegenerateCallback for issue #642 reconciliation tests.
  registerRegenerateCallback(contextId: string, regenerate: () => string): void {
    return (this as unknown as { setRegenerateCallback: (id: string, r: () => string) => void }).setRegenerateCallback(
      contextId,
      regenerate,
    );
  }

  // Expose protected getKeyImage for issue #642 reconciliation tests.
  getStoredSvg(contextId: string): string | undefined {
    return (this as unknown as { getKeyImage: (id: string) => string | undefined }).getKeyImage(contextId);
  }

  // Expose protected updateKeyImage for the image-store tests.
  updateImage(contextId: string, svg: string): Promise<boolean> {
    return (this as unknown as { updateKeyImage: (id: string, s: string) => Promise<boolean> }).updateKeyImage(
      contextId,
      svg,
    );
  }

  // Expose the protected `flagOverlayContexts` set: the contexts opted into the flag overlay.
  getOverlayContexts(): Set<string> {
    return (this as unknown as { flagOverlayContexts: Set<string> }).flagOverlayContexts;
  }

  // Expose protected generateFlagOverlaySvg.
  flagOverlaySvg(flag: OverlayFlag): string {
    return (this as unknown as { generateFlagOverlaySvg: (f: OverlayFlag) => string }).generateFlagOverlaySvg(flag);
  }

  // Expose the protected dial-screen funnel (#1670).
  drawDial(action: IDeckActionContext, image: string): Promise<void> {
    return this.setDialImage(action, image);
  }

  sendDialNameCard(action: IDeckActionContext, image: string): void {
    this.setDialNameCard(action, image);
  }

  // Expose protected updateSettings: a plugin-side write (#1761), which re-decides a dial (#1813).
  writeSettings(ev: IDeckEvent<Record<string, unknown>>, update: ContextSettingsUpdater): Promise<boolean> {
    return this.updateSettings(ev, update);
  }
}

interface TestContext {
  action: TestAction;
  fakeAction: IDeckActionContext;
  setImageSpy: ReturnType<typeof vi.fn>;
  driveFlags: (flags: OverlayFlag[]) => void;
}

/**
 * Make a key context appear on `action` with the flag overlay switched on, the
 * way the deck host does: appear, first image, then the settings that opt in.
 */
function appearWithFlagOverlay(
  action: TestAction,
  contextId: string,
): { fakeAction: IDeckActionContext; setImageSpy: ReturnType<typeof vi.fn> } {
  const setImageSpy = vi.fn().mockResolvedValue(undefined);
  const fakeAction: IDeckActionContext = {
    id: contextId,
    isKey: () => true,
    isDial: () => false,
    setImage: setImageSpy,
    setTitle: vi.fn().mockResolvedValue(undefined),
    setSettings: vi.fn().mockResolvedValue(undefined),
    setFeedback: vi.fn().mockResolvedValue(undefined),
    setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
    setTriggerDescription: vi.fn().mockResolvedValue(undefined),
    dialCanvas: () => null,
    setDialCanvas: vi.fn().mockResolvedValue(undefined),
    sendToPropertyInspector: vi.fn().mockResolvedValue(undefined),
  };

  const willAppear = {
    action: fakeAction,
    payload: { settings: {} },
  } as unknown as IDeckWillAppearEvent<Record<string, unknown>>;

  // Synchronous part of onWillAppear runs before the function's first await
  // (skipped here because plugin-config is not initialized in tests). Safe
  // to fire-and-forget.
  void action.onWillAppear(willAppear);

  // Register the context in `this.contexts` so applyFlagOverlayToContexts
  // can find it. Synchronous side effect (contexts.set) happens before the
  // awaited setImage call, so void-await is safe here too.
  void action.registerKey(willAppear, "<svg/>");

  // Opt the context into flag overlay + ensure the flag subscription registers.
  const settingsEvent = {
    action: fakeAction,
    payload: { settings: { flagsOverlay: true } },
  } as unknown as IDeckDidReceiveSettingsEvent<Record<string, unknown>>;

  void action.onDidReceiveSettings(settingsEvent);

  return { fakeAction, setImageSpy };
}

function createTestContext(): TestContext {
  const action = new TestAction();
  const { fakeAction, setImageSpy } = appearWithFlagOverlay(action, "ctx-1");

  return {
    action,
    fakeAction,
    setImageSpy,
    driveFlags: (flags) => {
      if (sim.fake!.subscribers.size === 0) {
        throw new Error("Flag callback was never captured — subscription did not register");
      }

      sim.fake!.state.flags = flags;
      sim.fake!.tick();
    },
  };
}

describe("BaseAction flag flash duration (issue #490)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockGetGlobalSettings.mockReturnValue({ flagFlashDurationSeconds: 5 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("auto-stops the flash after flagFlashDurationSeconds", () => {
    const ctx = createTestContext();

    ctx.driveFlags([FLAG_YELLOW]);
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(true);

    vi.advanceTimersByTime(5000);

    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(false);
  });

  it("does not auto-stop when flagFlashDurationSeconds is 0 (forever)", () => {
    mockGetGlobalSettings.mockReturnValue({ flagFlashDurationSeconds: 0 });

    const ctx = createTestContext();
    ctx.driveFlags([FLAG_YELLOW]);

    // Advance well past the default duration; flash must still be active.
    vi.advanceTimersByTime(60_000);

    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(true);
  });

  it("restarts the auto-stop timer on a new flag transition", () => {
    const ctx = createTestContext();

    ctx.driveFlags([FLAG_YELLOW]);
    vi.advanceTimersByTime(4000);
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(true);

    // New transition (Yellow + Blue is a different state-key than Yellow alone).
    ctx.driveFlags([FLAG_YELLOW, FLAG_BLUE]);

    // 4000 ms after the FIRST trigger, but only 0 ms into the SECOND window.
    vi.advanceTimersByTime(4000);
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(true);

    // Another 1500 ms (5500 ms into the second window) — now past the limit.
    vi.advanceTimersByTime(1500);
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(false);
  });

  it("does not retrigger when the same flag continues after auto-stop", () => {
    const ctx = createTestContext();

    ctx.driveFlags([FLAG_YELLOW]);
    vi.advanceTimersByTime(5000);
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(false);

    const callsBeforeRetick = ctx.setImageSpy.mock.calls.length;

    // Same flags come in again — onFlagUpdate should short-circuit
    // because lastFlagStateKey is still "YELLOW".
    ctx.driveFlags([FLAG_YELLOW]);

    expect(ctx.setImageSpy.mock.calls.length).toBe(callsBeforeRetick);
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(false);
  });

  it("restarts the flash when the same flag returns after a clear", () => {
    const ctx = createTestContext();

    ctx.driveFlags([FLAG_YELLOW]);
    vi.advanceTimersByTime(5000); // auto-stop fires

    ctx.driveFlags([]); // flags clear → stopFlagFlash() resets cache

    ctx.driveFlags([FLAG_YELLOW]); // fresh transition — should retrigger
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(true);
  });
});

describe("BaseAction flag overlay sim connection (#1351)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockGetGlobalSettings.mockReturnValue({ flagFlashDurationSeconds: 5 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("flashes every context that appeared before the sim connection existed, once it is initialised", () => {
    _resetSimConnection();
    const action = new TestAction();
    const contexts = ["ctx-1", "ctx-2", "ctx-3"].map((id) => ({ id, ...appearWithFlagOverlay(action, id) }));

    expect(sim.fake!.subscribers.size).toBe(0);

    initializeSimConnection(sim.fake!.connection);
    expect(sim.fake!.subscribers.size).toBe(1);

    sim.fake!.state.flags = [FLAG_YELLOW];
    sim.fake!.tick();

    for (const { id, setImageSpy } of contexts) {
      expect(action.getOverlayActive().has(id)).toBe(true);
      // The last image pushed is the flag overlay, not the key's own "<svg/>".
      expect(setImageSpy.mock.lastCall?.[0]).not.toBe("<svg/>");
    }
  });

  it("skips a tick whose activeFlags throws, keeping the previous flag state", () => {
    const ctx = createTestContext();

    ctx.driveFlags([FLAG_YELLOW]);
    vi.advanceTimersByTime(5000); // the duration setting ends the flash
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(false);

    const callsBeforeThrow = ctx.setImageSpy.mock.calls.length;
    const activeFlags = vi.spyOn(sim.fake!.connection, "activeFlags").mockImplementationOnce(() => {
      throw new Error("boom");
    });

    expect(() => sim.fake!.tick()).not.toThrow();
    expect(activeFlags).toHaveBeenCalled();
    // The throwing tick is skipped: no image is pushed.
    expect(ctx.setImageSpy.mock.calls.length).toBe(callsBeforeThrow);

    // The next good tick with the same flag does not restart the ended flash.
    ctx.driveFlags([FLAG_YELLOW]);
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(false);
    expect(ctx.setImageSpy.mock.calls.length).toBe(callsBeforeThrow);
  });

  it("clears the overlay when a tick reports the sim disconnected", () => {
    const ctx = createTestContext();

    ctx.driveFlags([FLAG_YELLOW]);
    const activeFlags = vi.spyOn(sim.fake!.connection, "activeFlags");

    sim.fake!.state.connected = false;
    sim.fake!.tick();

    expect(activeFlags).not.toHaveBeenCalled();
    expect(ctx.action.getOverlayActive().has("ctx-1")).toBe(false);
  });
});

describe("BaseAction regenerate-callback reconciliation (issue #642)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetGlobalSettings.mockReturnValue({});
  });

  function createReconciliationContext(): {
    action: TestAction;
    fakeAction: IDeckActionContext;
    setImageSpy: ReturnType<typeof vi.fn>;
  } {
    const action = new TestAction();
    const setImageSpy = vi.fn().mockResolvedValue(undefined);
    const fakeAction: IDeckActionContext = {
      id: "ctx-regen",
      isKey: () => true,
      isDial: () => false,
      setImage: setImageSpy,
      setTitle: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
      dialCanvas: () => null,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      sendToPropertyInspector: vi.fn().mockResolvedValue(undefined),
    };

    return { action, fakeAction, setImageSpy };
  }

  it("reconciles the icon when settings changed during the setKeyImage() await, closing the startup race", async () => {
    const { action, fakeAction, setImageSpy } = createReconciliationContext();
    const willAppear = {
      action: fakeAction,
      payload: { settings: {} },
    } as unknown as IDeckWillAppearEvent<Record<string, unknown>>;

    // Simulates: render svg "A" (e.g. bindingMissing=true because the global
    // settings cache was empty), then setKeyImage's await lets a settings
    // change land before the regenerate callback is registered.
    await action.registerKey(willAppear, "A");
    expect(setImageSpy).toHaveBeenLastCalledWith("A");

    // Registration now reconciles: the settings arrived, so regenerate()
    // returns the corrected icon "B".
    action.registerRegenerateCallback(fakeAction.id, () => "B");

    expect(setImageSpy).toHaveBeenLastCalledWith("B");
    expect(action.getStoredSvg(fakeAction.id)).toBe("B");
  });

  it("does not push a second setImage when the regenerated icon is unchanged", async () => {
    const { action, fakeAction, setImageSpy } = createReconciliationContext();
    const willAppear = {
      action: fakeAction,
      payload: { settings: {} },
    } as unknown as IDeckWillAppearEvent<Record<string, unknown>>;

    await action.registerKey(willAppear, "A");
    expect(setImageSpy).toHaveBeenCalledTimes(1);

    action.registerRegenerateCallback(fakeAction.id, () => "A");

    expect(setImageSpy).toHaveBeenCalledTimes(1);
    expect(action.getStoredSvg(fakeAction.id)).toBe("A");
  });

  it("does not crash and keeps the stored svg when the regenerate callback throws", async () => {
    const { action, fakeAction, setImageSpy } = createReconciliationContext();
    const willAppear = {
      action: fakeAction,
      payload: { settings: {} },
    } as unknown as IDeckWillAppearEvent<Record<string, unknown>>;

    await action.registerKey(willAppear, "A");
    expect(setImageSpy).toHaveBeenCalledTimes(1);

    expect(() =>
      action.registerRegenerateCallback(fakeAction.id, () => {
        throw new Error("boom");
      }),
    ).not.toThrow();

    expect(action.getStoredSvg(fakeAction.id)).toBe("A");
    expect(setImageSpy).toHaveBeenCalledTimes(1);
  });

  it("stores the reconciled svg but skips the visual push while flag overlay is active", async () => {
    const { action, fakeAction, setImageSpy } = createReconciliationContext();
    const willAppear = {
      action: fakeAction,
      payload: { settings: {} },
    } as unknown as IDeckWillAppearEvent<Record<string, unknown>>;

    await action.registerKey(willAppear, "A");
    expect(setImageSpy).toHaveBeenCalledTimes(1);

    // Simulate an active flag flash for this context (same set the flag
    // overlay machinery uses to gate visual updates in updateKeyImage).
    action.getOverlayActive().add(fakeAction.id);

    action.registerRegenerateCallback(fakeAction.id, () => "B");

    expect(action.getStoredSvg(fakeAction.id)).toBe("B");
    expect(setImageSpy).toHaveBeenCalledTimes(1);
  });
});

describe("BaseAction title template live updates (issue #899)", () => {
  const CONTEXT_ID = "ctx-title";
  const TEMPLATE_REFRESH_ID = "__template_refresh__";

  // What the fake connection answers for `self.car_number`; undefined renders
  // it empty, as a disconnected sim does. Every call to `readContext` is one
  // title resolution: a combined context asks the sim for its own at most once.
  let carNumber: string | undefined;
  const readContext = vi.fn(() => templateContextFromMaps({ "self.car_number": carNumber ?? "" }));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockGetGlobalSettings.mockReturnValue({});
    carNumber = undefined;
    sim.fake!.connection.templateContext = readContext;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function createTitleContext(titleText: string | undefined): {
    action: TestAction;
    fakeAction: IDeckActionContext;
    setImageSpy: ReturnType<typeof vi.fn>;
    driveTick: () => void;
  } {
    const action = new TestAction();
    const setImageSpy = vi.fn().mockResolvedValue(undefined);
    const fakeAction: IDeckActionContext = {
      id: CONTEXT_ID,
      isKey: () => true,
      isDial: () => false,
      setImage: setImageSpy,
      setTitle: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
      dialCanvas: () => null,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      sendToPropertyInspector: vi.fn().mockResolvedValue(undefined),
    };
    const willAppear = {
      action: fakeAction,
      payload: { settings: titleText === undefined ? {} : { titleOverrides: { titleText } } },
    } as unknown as IDeckWillAppearEvent<Record<string, unknown>>;

    void action.onWillAppear(willAppear);
    void action.registerKey(willAppear, "<svg>initial</svg>");

    return {
      action,
      fakeAction,
      setImageSpy,
      driveTick: () => {
        const onTick = titleSubscriber();

        if (!onTick) throw new Error("Title template callback was never captured — subscription did not register");

        onTick(true);
      },
    };
  }

  function titleSubscriber(): ((isConnected: boolean) => void) | undefined {
    for (const [id, onTick] of sim.fake!.subscribers) {
      if (id === TEMPLATE_REFRESH_ID) return onTick;
    }

    return undefined;
  }

  function setDisplayValue(value: string | undefined): void {
    carNumber = value;
  }

  it("subscribes to the sim connection when a context's user title contains a template", () => {
    createTitleContext("CAR {{self.car_number}}");

    expect(titleSubscriber()).toBeDefined();
  });

  it("does not subscribe for titles without templates", () => {
    createTitleContext("PLAIN TITLE");

    expect(titleSubscriber()).toBeUndefined();
  });

  it("does not subscribe when no title override is set", () => {
    createTitleContext(undefined);

    expect(titleSubscriber()).toBeUndefined();
  });

  it("re-renders through the regenerate callback when the resolved title changes", () => {
    const ctx = createTitleContext("{{self.car_number}}");

    setDisplayValue("34");
    ctx.action.registerRegenerateCallback(CONTEXT_ID, () => {
      return `<svg>${carNumber ?? ""}</svg>`;
    });
    expect(ctx.setImageSpy).toHaveBeenLastCalledWith("<svg>34</svg>");

    // Step past the 10 Hz window so the next change renders immediately.
    vi.advanceTimersByTime(200);
    setDisplayValue("35");
    ctx.driveTick();

    expect(ctx.setImageSpy).toHaveBeenLastCalledWith("<svg>35</svg>");
  });

  it("re-resolves a templated title on tick", () => {
    const ctx = createTitleContext("{{self.car_number}}");
    const regenerate = vi.fn(() => "<svg>regenerated</svg>");

    ctx.action.registerRegenerateCallback(CONTEXT_ID, regenerate);
    vi.advanceTimersByTime(200);
    regenerate.mockClear();

    setDisplayValue("A");
    sim.fake!.tick();
    expect(regenerate).toHaveBeenCalledOnce();

    // Past the 10 Hz window, a tick that resolves differently regenerates again.
    vi.advanceTimersByTime(200);
    setDisplayValue("B");
    sim.fake!.tick();
    expect(regenerate).toHaveBeenCalledTimes(2);
  });

  it("subscribes a title tracked before the sim connection existed once it is initialised", () => {
    _resetSimConnection();
    createTitleContext("{{self.car_number}}");
    expect(titleSubscriber()).toBeUndefined();

    initializeSimConnection(sim.fake!.connection);
    expect(titleSubscriber()).toBeDefined();
  });

  it("refreshes a title over the deck's own namespace when that changes, with the sim closed (#1736)", () => {
    let value = "one";
    let announce: () => void = () => {
      throw new Error("nobody listens to the namespace");
    };
    const remove = registerTemplateNamespace("clock", {
      context: { display: () => value, raw: () => ({ found: true, value }) },
      onChange: (listener) => {
        announce = listener;

        return () => {};
      },
    });

    try {
      sim.fake!.state.connected = false;
      const ctx = createTitleContext("{{clock.now}}");
      ctx.action.registerRegenerateCallback(CONTEXT_ID, () => `<svg>${resolveTitleTemplate("{{clock.now}}")}</svg>`);
      announce();
      vi.advanceTimersByTime(200);
      ctx.setImageSpy.mockClear();

      value = "two";
      announce();

      expect(ctx.setImageSpy).toHaveBeenLastCalledWith("<svg>two</svg>");
    } finally {
      remove();
    }
  });

  it("does not re-render when the resolved title is unchanged", () => {
    const ctx = createTitleContext("{{self.car_number}}");

    setDisplayValue("34");
    ctx.action.registerRegenerateCallback(CONTEXT_ID, () => {
      return `<svg>${carNumber ?? ""}</svg>`;
    });

    vi.advanceTimersByTime(200);
    ctx.driveTick();
    const callsAfterFirstTick = ctx.setImageSpy.mock.calls.length;

    vi.advanceTimersByTime(200);
    ctx.driveTick();

    expect(ctx.setImageSpy.mock.calls.length).toBe(callsAfterFirstTick);
  });

  it("coalesces rapid changes through the 10 Hz throttle and renders the latest value", () => {
    const ctx = createTitleContext("{{self.car_number}}");

    setDisplayValue("34");
    ctx.action.registerRegenerateCallback(CONTEXT_ID, () => {
      return `<svg>${carNumber ?? ""}</svg>`;
    });

    vi.advanceTimersByTime(200);
    setDisplayValue("35");
    ctx.driveTick();
    expect(ctx.setImageSpy).toHaveBeenLastCalledWith("<svg>35</svg>");
    const callsAfterImmediate = ctx.setImageSpy.mock.calls.length;

    // Second change inside the window — must coalesce, not render immediately.
    setDisplayValue("36");
    ctx.driveTick();
    expect(ctx.setImageSpy.mock.calls.length).toBe(callsAfterImmediate);

    // Trailing flush renders the latest value.
    vi.advanceTimersByTime(100);
    expect(ctx.setImageSpy).toHaveBeenLastCalledWith("<svg>36</svg>");
  });

  describe("resolution inside the throttle (#1339)", () => {
    // The regenerate callback reads `shown` rather than resolving a title,
    // so every readContext call counted here is a title resolution made by
    // the tick path.
    let shown = "34";
    const regenerate = vi.fn(() => `<svg>${shown}</svg>`);

    function setShown(value: string): void {
      shown = value;
      setDisplayValue(value);
    }

    function prepare(): ReturnType<typeof createTitleContext> {
      const ctx = createTitleContext("{{self.car_number}}");

      setShown("34");
      ctx.action.registerRegenerateCallback(CONTEXT_ID, regenerate);
      // One tick past the window records "34" as the last resolved title.
      vi.advanceTimersByTime(200);
      ctx.driveTick();
      vi.advanceTimersByTime(200);
      readContext.mockClear();
      regenerate.mockClear();
      ctx.setImageSpy.mockClear();

      return ctx;
    }

    it("a burst of ticks inside one window resolves the title at most on the leading and trailing edge", () => {
      const ctx = prepare();

      for (let i = 0; i < 10; i++) {
        ctx.driveTick();
        vi.advanceTimersByTime(5);
      }

      // Only the leading tick resolved; the other nine are one pending flush.
      expect(readContext).toHaveBeenCalledTimes(1);

      vi.advanceTimersByTime(100);

      expect(readContext).toHaveBeenCalledTimes(2);
    });

    it("an unchanged title neither regenerates nor pushes", () => {
      const ctx = prepare();

      for (let i = 0; i < 10; i++) {
        ctx.driveTick();
        vi.advanceTimersByTime(5);
      }

      vi.advanceTimersByTime(100);

      expect(regenerate).not.toHaveBeenCalled();
      expect(ctx.setImageSpy).not.toHaveBeenCalled();
    });

    it("a changed title pushes once, however many ticks carry the change", () => {
      const ctx = prepare();

      setShown("35");

      for (let i = 0; i < 10; i++) {
        ctx.driveTick();
        vi.advanceTimersByTime(5);
      }

      vi.advanceTimersByTime(100);

      expect(ctx.setImageSpy).toHaveBeenCalledTimes(1);
      expect(ctx.setImageSpy).toHaveBeenLastCalledWith("<svg>35</svg>");
    });

    it("a pending flush does nothing once the context is untracked", () => {
      const ctx = prepare();

      ctx.driveTick();
      setShown("35");
      ctx.driveTick();
      readContext.mockClear();

      const settingsEvent = {
        action: ctx.fakeAction,
        payload: { settings: { titleOverrides: { titleText: "PLAIN" } } },
      } as unknown as IDeckDidReceiveSettingsEvent<Record<string, unknown>>;

      void ctx.action.onDidReceiveSettings(settingsEvent);
      ctx.setImageSpy.mockClear();
      vi.advanceTimersByTime(200);

      expect(readContext).not.toHaveBeenCalled();
      expect(ctx.setImageSpy).not.toHaveBeenCalled();
    });
  });

  it("stops tracking when settings change to a non-templated title", () => {
    const ctx = createTitleContext("{{self.car_number}}");
    expect(titleSubscriber()).toBeDefined();

    const settingsEvent = {
      action: ctx.fakeAction,
      payload: { settings: { titleOverrides: { titleText: "PLAIN" } } },
    } as unknown as IDeckDidReceiveSettingsEvent<Record<string, unknown>>;

    void ctx.action.onDidReceiveSettings(settingsEvent);

    expect(titleSubscriber()).toBeUndefined();
  });

  it("unsubscribes when the last templated context disappears", () => {
    const ctx = createTitleContext("{{self.car_number}}");
    expect(titleSubscriber()).toBeDefined();

    const disappearEvent = {
      action: ctx.fakeAction,
      payload: { settings: {} },
    } as unknown as IDeckWillDisappearEvent<Record<string, unknown>>;

    void ctx.action.onWillDisappear(disappearEvent);

    expect(titleSubscriber()).toBeUndefined();
  });
});

describe("BaseAction image store and overlays", () => {
  type KeyEvent = IDeckEvent<Record<string, unknown>>;

  /** A key context whose writes are spies, in the event shape every lifecycle handler takes. */
  function keyEvent(contextId: string, settings: Record<string, unknown> = {}): KeyEvent {
    const action: IDeckActionContext = {
      id: contextId,
      isKey: vi.fn(() => true),
      isDial: () => false,
      setImage: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
      dialCanvas: () => null,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      sendToPropertyInspector: vi.fn().mockResolvedValue(undefined),
    };

    return { action, payload: { settings } };
  }

  let action: TestAction;

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetGlobalSettings.mockReturnValue({});
    action = new TestAction();
  });

  describe("setKeyImage", () => {
    it("should store the original SVG", async () => {
      const ev = keyEvent("context-1");
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

      await action.registerKey(ev, svg);

      expect(action.getStoredSvg("context-1")).toBe(svg);
    });

    it("should call action.setImage with the SVG when the key shows no disconnected look", async () => {
      const ev = keyEvent("context-1");
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';

      await action.registerKey(ev, svg);

      expect(ev.action.setImage).toHaveBeenCalledWith(svg);
    });

    it("should send the disconnected look when the key shows it", async () => {
      const ev = keyEvent("context-1");
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" fill="#ff0000"></svg>';

      action.disconnectedContexts.add("context-1");
      await action.registerKey(ev, svg);

      expect(ev.action.setImage).toHaveBeenCalledWith(decorated(svg));
    });

    it("should store the original SVG, not the decorated one", async () => {
      const ev = keyEvent("context-1");
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" fill="#ff0000"></svg>';

      action.disconnectedContexts.add("context-1");
      await action.registerKey(ev, svg);

      expect(action.getStoredSvg("context-1")).toBe(svg);
    });

    it("should not call setImage for non-key actions", async () => {
      const ev = keyEvent("context-1");

      vi.mocked(ev.action.isKey).mockReturnValue(false);

      await action.registerKey(ev, "<svg></svg>");

      expect(ev.action.setImage).not.toHaveBeenCalled();
    });

    it("should update stored SVG when called multiple times", async () => {
      const ev = keyEvent("context-1");

      await action.registerKey(ev, "<svg>first</svg>");
      await action.registerKey(ev, "<svg>second</svg>");

      expect(action.getStoredSvg("context-1")).toBe("<svg>second</svg>");
    });
  });

  describe("onWillDisappear", () => {
    it("should clear stored context", async () => {
      const ev = keyEvent("context-1");

      await action.registerKey(ev, "<svg></svg>");

      expect(action.getStoredSvg("context-1")).toBeDefined();

      await action.onWillDisappear(ev);

      expect(action.getStoredSvg("context-1")).toBeUndefined();
    });

    it("should not affect other contexts", async () => {
      const ev1 = keyEvent("context-1");
      const ev2 = keyEvent("context-2");

      await action.registerKey(ev1, "<svg>1</svg>");
      await action.registerKey(ev2, "<svg>2</svg>");

      await action.onWillDisappear(ev1);

      expect(action.getStoredSvg("context-1")).toBeUndefined();
      expect(action.getStoredSvg("context-2")).toBe("<svg>2</svg>");
    });
  });

  describe("updateKeyImage", () => {
    it("should update the stored SVG", async () => {
      const ev = keyEvent("context-1");

      await action.registerKey(ev, "<svg>original</svg>");
      await action.updateImage("context-1", "<svg>updated</svg>");

      expect(action.getStoredSvg("context-1")).toBe("<svg>updated</svg>");
    });

    it("should call action.setImage with the new SVG", async () => {
      const ev = keyEvent("context-1");

      await action.registerKey(ev, "<svg>original</svg>");
      vi.mocked(ev.action.setImage).mockClear();

      await action.updateImage("context-1", "<svg>updated</svg>");

      expect(ev.action.setImage).toHaveBeenCalledWith("<svg>updated</svg>");
    });

    it("should send the disconnected look when the key shows it", async () => {
      const ev = keyEvent("context-1");
      const updatedSvg = '<svg fill="#ff0000">updated</svg>';

      await action.registerKey(ev, "<svg>original</svg>");
      action.disconnectedContexts.add("context-1");
      vi.mocked(ev.action.setImage).mockClear();

      await action.updateImage("context-1", updatedSvg);

      expect(ev.action.setImage).toHaveBeenCalledWith(decorated(updatedSvg));
    });

    it("should store the original SVG, not the decorated one", async () => {
      const ev = keyEvent("context-1");
      const updatedSvg = '<svg fill="#ff0000">updated</svg>';

      await action.registerKey(ev, "<svg>original</svg>");
      action.disconnectedContexts.add("context-1");

      await action.updateImage("context-1", updatedSvg);

      expect(action.getStoredSvg("context-1")).toBe(updatedSvg);
    });

    it("should return false for unknown context", async () => {
      const result = await action.updateImage("unknown-context", "<svg></svg>");

      expect(result).toBe(false);
    });

    it("should return true for known context", async () => {
      const ev = keyEvent("context-1");

      await action.registerKey(ev, "<svg>original</svg>");

      const result = await action.updateImage("context-1", "<svg>updated</svg>");

      expect(result).toBe(true);
    });
  });

  describe("multiple action instances", () => {
    it("should have independent image stores", async () => {
      const action1 = new TestAction();
      const action2 = new TestAction();

      const ev1 = keyEvent("context-1");
      const ev2 = keyEvent("context-2");

      await action1.registerKey(ev1, "<svg>action1</svg>");
      await action2.registerKey(ev2, "<svg>action2</svg>");

      expect(action1.getStoredSvg("context-1")).toBe("<svg>action1</svg>");
      expect(action1.getStoredSvg("context-2")).toBeUndefined();

      expect(action2.getStoredSvg("context-2")).toBe("<svg>action2</svg>");
      expect(action2.getStoredSvg("context-1")).toBeUndefined();
    });
  });

  describe("flag overlay - image gating", () => {
    it("should store SVG but skip setImage when flag overlay is active", async () => {
      const ev = keyEvent("context-1", { flagsOverlay: true });

      await action.registerKey(ev, "<svg>original</svg>");
      vi.mocked(ev.action.setImage).mockClear();

      // Simulate flag overlay being active
      action.getOverlayActive().add("context-1");

      await action.updateImage("context-1", "<svg>updated-during-flag</svg>");

      // SVG is stored (for later restore)
      expect(action.getStoredSvg("context-1")).toBe("<svg>updated-during-flag</svg>");
      // But setImage was NOT called (flag overlay takes priority)
      expect(ev.action.setImage).not.toHaveBeenCalled();
    });

    it("should call setImage normally when flag overlay is not active", async () => {
      const ev = keyEvent("context-1", { flagsOverlay: true });

      await action.registerKey(ev, "<svg>original</svg>");
      vi.mocked(ev.action.setImage).mockClear();

      await action.updateImage("context-1", "<svg>updated</svg>");

      expect(ev.action.setImage).toHaveBeenCalledWith("<svg>updated</svg>");
    });

    it("should gate setKeyImage as well during active flag overlay", async () => {
      const ev = keyEvent("context-1", { flagsOverlay: true });

      await action.registerKey(ev, "<svg>original</svg>");

      action.getOverlayActive().add("context-1");
      vi.mocked(ev.action.setImage).mockClear();

      await action.registerKey(ev, "<svg>new-during-flag</svg>");

      expect(action.getStoredSvg("context-1")).toBe("<svg>new-during-flag</svg>");
      expect(ev.action.setImage).not.toHaveBeenCalled();
    });
  });

  describe("flag overlay - lifecycle", () => {
    it("should add context to flagOverlayContexts on onWillAppear with flagsOverlay=true", async () => {
      await action.onWillAppear(keyEvent("context-1", { flagsOverlay: true }));

      expect(action.getOverlayContexts().has("context-1")).toBe(true);
    });

    it("should not add context when flagsOverlay is false", async () => {
      await action.onWillAppear(keyEvent("context-1", { flagsOverlay: false }));

      expect(action.getOverlayContexts().has("context-1")).toBe(false);
    });

    it("should remove context from flagOverlayContexts on onWillDisappear", async () => {
      const ev = keyEvent("context-1", { flagsOverlay: true });

      await action.onWillAppear(ev);
      await action.onWillDisappear(ev);

      expect(action.getOverlayContexts().has("context-1")).toBe(false);
    });

    it("should update context on onDidReceiveSettings", async () => {
      await action.onWillAppear(keyEvent("context-1", { flagsOverlay: false }));
      expect(action.getOverlayContexts().has("context-1")).toBe(false);

      await action.onDidReceiveSettings(keyEvent("context-1", { flagsOverlay: true }));
      expect(action.getOverlayContexts().has("context-1")).toBe(true);
    });
  });

  describe("addedWithVersion persistence", () => {
    afterEach(() => {
      _resetPluginConfig();
    });

    it("should persist addedWithVersion on first appear when missing", async () => {
      initPluginConfig({ version: "1.13.0", platform: "stream-deck" });
      const ev = keyEvent("context-1", {});

      await action.onWillAppear(ev);

      expect(ev.action.setSettings).toHaveBeenCalledOnce();
      expect(ev.action.setSettings).toHaveBeenCalledWith({ addedWithVersion: "1.13.0" });
    });

    it("should not overwrite existing addedWithVersion", async () => {
      initPluginConfig({ version: "1.14.0", platform: "stream-deck" });
      const ev = keyEvent("context-1", { addedWithVersion: "1.12.0" });

      await action.onWillAppear(ev);

      expect(ev.action.setSettings).not.toHaveBeenCalled();
    });

    it("should not persist when plugin config is not initialized", async () => {
      const ev = keyEvent("context-1", {});

      await action.onWillAppear(ev);

      expect(ev.action.setSettings).not.toHaveBeenCalled();
    });
  });

  describe("flag overlay - SVG generation", () => {
    it("should generate a valid data URI for a flag", () => {
      const svg = action.flagOverlaySvg(FLAG_YELLOW);
      expect(svg).toContain("data:image/svg+xml");
      // Decode base64 to verify SVG content
      const base64 = svg.replace("data:image/svg+xml;base64,", "");
      const decoded = Buffer.from(base64, "base64").toString("utf-8");
      expect(decoded).toContain("#f1c40f");
      expect(decoded).toContain("72");
      expect(decoded).toContain("svg");
    });
  });
});

describe("BaseAction disconnected look: the one image funnel (#1599)", () => {
  const CONTEXT_ID = "ctx-look";
  const TEMPLATE_REFRESH_ID = "__template_refresh__";

  function fakeKey(contextId: string): IDeckActionContext {
    return {
      id: contextId,
      isKey: () => true,
      isDial: () => false,
      setImage: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
      dialCanvas: () => null,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      sendToPropertyInspector: vi.fn().mockResolvedValue(undefined),
    };
  }

  function appearEvent(
    key: IDeckActionContext,
    settings: Record<string, unknown> = {},
  ): IDeckWillAppearEvent<Record<string, unknown>> {
    return { action: key, payload: { settings } } as unknown as IDeckWillAppearEvent<Record<string, unknown>>;
  }

  function lastImage(key: IDeckActionContext): unknown {
    return vi.mocked(key.setImage).mock.lastCall?.[0];
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    mockGetGlobalSettings.mockReturnValue({ flagFlashDurationSeconds: 5 });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /**
   * Each funnel path, run once with the look and once without. `send` puts a
   * key on screen with "<svg>base</svg>" stored and then makes the path under
   * test send "<svg>new</svg>" (or the stored image, for the paths that resend
   * it); `expected` is the image the path sends undecorated.
   */
  const paths: Array<{
    name: string;
    expected: string;
    send: (action: TestAction, key: IDeckActionContext) => Promise<void> | void;
  }> = [
    {
      name: "setKeyImage",
      expected: "<svg>new</svg>",
      send: async (action, key) => {
        await action.registerKey(appearEvent(key), "<svg>new</svg>");
      },
    },
    {
      name: "updateKeyImage",
      expected: "<svg>new</svg>",
      send: async (action) => {
        await action.updateImage(CONTEXT_ID, "<svg>new</svg>");
      },
    },
    {
      name: "the regenerate-callback reconcile push",
      expected: "<svg>new</svg>",
      send: (action) => {
        action.registerRegenerateCallback(CONTEXT_ID, () => "<svg>new</svg>");
      },
    },
    {
      name: "the global-settings refresh",
      expected: "<svg>base</svg>",
      send: () => {
        const onChange = vi.mocked(onGlobalSettingsChange).mock.lastCall?.[0] as (() => void) | undefined;

        if (!onChange) throw new Error("the action registered no global-settings listener");

        onChange();
      },
    },
    {
      name: "refreshAllImages (the presence listener's push)",
      expected: "<svg>base</svg>",
      send: (action) => {
        action.refreshAll();
      },
    },
    {
      name: "the flag-overlay restore",
      expected: "<svg>base</svg>",
      send: async (action, key) => {
        action.getOverlayActive().add(CONTEXT_ID);
        await action.onDidReceiveSettings(
          appearEvent(key, { flagsOverlay: false }) as unknown as IDeckDidReceiveSettingsEvent<Record<string, unknown>>,
        );
      },
    },
    {
      name: "the title-template watcher",
      expected: "<svg>new</svg>",
      send: async (action, key) => {
        await action.onDidReceiveSettings(
          appearEvent(key, {
            titleOverrides: { titleText: "{{self.car_number}}" },
          }) as unknown as IDeckDidReceiveSettingsEvent<Record<string, unknown>>,
        );
        action.registerRegenerateCallback(CONTEXT_ID, () => "<svg>base</svg>");
        vi.advanceTimersByTime(200);
        action.registerRegenerateCallback(CONTEXT_ID, () => "<svg>new</svg>");
        // registerRegenerateCallback already pushed "new"; put "base" back as the
        // stored image so only the watcher can send "new" again.
        await action.updateImage(CONTEXT_ID, "<svg>base</svg>");
        vi.mocked(key.setImage).mockClear();

        sim.fake!.setVariables({ "self.car_number": "changed" });
        const onTick = [...sim.fake!.subscribers].find(([id]) => id === TEMPLATE_REFRESH_ID)?.[1];

        if (!onTick) throw new Error("the title-template subscription did not register");

        onTick(true);
      },
    },
  ];

  async function onScreen(): Promise<{ action: TestAction; key: IDeckActionContext }> {
    const action = new TestAction();
    const key = fakeKey(CONTEXT_ID);
    await action.onWillAppear(appearEvent(key));
    await action.registerKey(appearEvent(key), "<svg>base</svg>");
    vi.mocked(key.setImage).mockClear();

    return { action, key };
  }

  describe.each(paths)("$name", ({ expected, send }) => {
    it("sends the image decorated when the key shows the disconnected look", async () => {
      const { action, key } = await onScreen();
      action.disconnectedContexts.add(CONTEXT_ID);

      await send(action, key);

      expect(key.setImage).toHaveBeenCalled();
      expect(lastImage(key)).toBe(decorated(expected));
      // The stored original is never the decorated image.
      expect(action.getStoredSvg(CONTEXT_ID)).not.toContain("DISCONNECTED");
    });

    it("sends the image untouched when it does not", async () => {
      const { action, key } = await onScreen();

      await send(action, key);

      expect(key.setImage).toHaveBeenCalled();
      expect(lastImage(key)).toBe(expected);
    });
  });

  it("decides per context: two keys of one action get their own look", async () => {
    const action = new TestAction();
    const first = fakeKey("ctx-a");
    const second = fakeKey("ctx-b");
    await action.registerKey(appearEvent(first), "<svg>a</svg>");
    await action.registerKey(appearEvent(second), "<svg>b</svg>");
    action.disconnectedContexts.add("ctx-a");

    action.refreshAll();

    expect(lastImage(first)).toBe(decorated("<svg>a</svg>"));
    expect(lastImage(second)).toBe("<svg>b</svg>");
  });

  it("refreshAllImages with a filter pushes only the contexts it selects", async () => {
    const action = new TestAction();
    const first = fakeKey("ctx-a");
    const second = fakeKey("ctx-b");
    await action.registerKey(appearEvent(first), "<svg>a</svg>");
    await action.registerKey(appearEvent(second), "<svg>b</svg>");
    vi.mocked(first.setImage).mockClear();
    vi.mocked(second.setImage).mockClear();

    action.refreshAll((contextId) => contextId === "ctx-a");

    expect(first.setImage).toHaveBeenCalledOnce();
    expect(second.setImage).not.toHaveBeenCalled();
  });

  it("refreshAllImages pushes a context whose filter throws, as an unfiltered refresh would", async () => {
    const { action, key } = await onScreen();

    action.refreshAll(() => {
      throw new Error("bad settings");
    });

    expect(key.setImage).toHaveBeenCalledOnce();
  });

  it("refreshAllImages skips a context showing a flag frame", async () => {
    const { action, key } = await onScreen();
    action.disconnectedContexts.add(CONTEXT_ID);
    action.getOverlayActive().add(CONTEXT_ID);

    action.refreshAll();

    expect(key.setImage).not.toHaveBeenCalled();
  });

  it("sends the image undecorated when deciding the look throws", async () => {
    const { action, key } = await onScreen();
    action.disconnectedContexts.add(CONTEXT_ID);
    action.decideError = new Error("bad settings");

    await expect(action.updateImage(CONTEXT_ID, "<svg>new</svg>")).resolves.toBe(true);

    expect(lastImage(key)).toBe("<svg>new</svg>");
  });

  it("never decorates a flag frame", async () => {
    const action = new TestAction();
    const { setImageSpy } = appearWithFlagOverlay(action, CONTEXT_ID);
    action.disconnectedContexts.add(CONTEXT_ID);
    setImageSpy.mockClear();

    sim.fake!.state.flags = [FLAG_YELLOW];
    sim.fake!.tick();

    expect(setImageSpy).toHaveBeenCalledOnce();
    expect(setImageSpy.mock.lastCall?.[0]).toBe(action.flagOverlaySvg(FLAG_YELLOW));
  });

  describe("each context's settings", () => {
    it("are kept from onWillAppear and replaced by onDidReceiveSettings", async () => {
      const action = new TestAction();
      const key = fakeKey(CONTEXT_ID);

      expect(action.settingsOf(CONTEXT_ID)).toBeUndefined();

      await action.onWillAppear(appearEvent(key, { mode: "a" }));
      expect(action.settingsOf(CONTEXT_ID)).toEqual({ mode: "a" });

      await action.onDidReceiveSettings(
        appearEvent(key, { mode: "b" }) as unknown as IDeckDidReceiveSettingsEvent<Record<string, unknown>>,
      );
      expect(action.settingsOf(CONTEXT_ID)).toEqual({ mode: "b" });
    });

    it("are per context and dropped on onWillDisappear", async () => {
      const action = new TestAction();
      const first = fakeKey("ctx-a");
      const second = fakeKey("ctx-b");
      await action.onWillAppear(appearEvent(first, { mode: "a" }));
      await action.onWillAppear(appearEvent(second, { mode: "b" }));

      await action.onWillDisappear(appearEvent(first) as unknown as IDeckWillDisappearEvent<Record<string, unknown>>);

      expect(action.settingsOf("ctx-a")).toBeUndefined();
      expect(action.settingsOf("ctx-b")).toEqual({ mode: "b" });
    });
  });
});

describe("BaseAction settings writes against the newest settings (#1761)", () => {
  type Settings = Record<string, unknown>;
  type LifecycleKind = "willAppear" | "willDisappear" | "didReceiveSettings";

  const VERSION = "3.10.0";
  const PROFILES = ["profile-a", "profile-b"];

  /**
   * A deck host for one action over the real `ContextEventOrder`, as an
   * adapter wires it: it stores each context's settings as one whole object,
   * applying Property Inspector and plugin writes in the order they reach it,
   * and delivers each event through the order with the frame's settings and
   * the arrival's event fields (`arrivalEventFields`).
   */
  class FakeSettingsHost {
    readonly stored = new Map<string, Settings>();
    readonly pluginWrites: Settings[] = [];
    readonly delivered: LifecycleKind[] = [];
    /** When true, every plugin write comes back at once as a `didReceiveSettings` carrying it. */
    echo = false;
    /** When set, the next plugin write rejects with it and stores nothing. */
    failNext: Error | null = null;
    /**
     * When true, a plugin write is stored at once but its promise settles only
     * at {@link releaseSends}: the Mirabox and Ulanzi websocket, where a PI
     * change arrives while the plugin's write is still in flight (#1794).
     */
    deferSends = false;

    private readonly order = new ContextEventOrder(silentLogger);
    private readonly pending: Promise<unknown>[] = [];
    private readonly heldSends: (() => void)[] = [];

    /** Settle every deferred send, and send at once from here on. */
    releaseSends(): void {
      this.deferSends = false;

      for (const release of this.heldSends.splice(0)) release();
    }

    /** How many plugin writes are stored but still waiting for {@link releaseSends}. */
    get heldSendCount(): number {
      return this.heldSends.length;
    }
    private readonly handlerErrors: unknown[] = [];

    constructor(private readonly handler: IDeckActionHandler<Settings>) {}

    /** The key appears with `settings` stored on it. */
    appear(context: string, settings: Settings): void {
      this.stored.set(context, structuredClone(settings));
      this.deliver(context, "willAppear");
    }

    /** The Property Inspector writes its whole form: the host stores it and tells the plugin. */
    piWrite(context: string, settings: Settings): void {
      this.stored.set(context, structuredClone(settings));
      this.deliver(context, "didReceiveSettings");
    }

    disappear(context: string): void {
      this.deliver(context, "willDisappear");
    }

    /**
     * Let every delivered event, and whatever it starts, run to the end: drain
     * the handlers in rounds until a round delivers no further event (an echo,
     * a re-run), then rethrow the first handler rejection, so a test cannot
     * pass over a handler that threw after the write it asserts.
     */
    async settle(): Promise<void> {
      let delivered = -1;

      for (let round = 0; round < 50 && delivered !== this.pending.length; round += 1) {
        delivered = this.pending.length;
        await Promise.all(this.pending);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }

      if (delivered !== this.pending.length) throw new Error("FakeSettingsHost: events kept arriving after 50 rounds");

      if (this.handlerErrors.length > 0) throw this.handlerErrors[0];
    }

    private deliver(context: string, kind: LifecycleKind): void {
      // The frame's settings, as the host sends them at arrival.
      const settings = structuredClone(this.stored.get(context) ?? {});
      const result = this.order.enqueue(context, kind, (arrival) => {
        const ev: IDeckEvent<Settings> = {
          action: this.actionFor(context),
          payload: { settings },
          ...arrivalEventFields(arrival),
        };

        this.delivered.push(kind);

        if (kind === "willAppear") return this.handler.onWillAppear?.(ev);

        if (kind === "willDisappear") return this.handler.onWillDisappear?.(ev);

        return this.handler.onDidReceiveSettings?.(ev);
      });

      // Caught here so a rejection is never unhandled; settle() rethrows it.
      if (result) {
        this.pending.push(
          result.catch((error: unknown) => {
            this.handlerErrors.push(error);
          }),
        );
      }
    }

    private actionFor(context: string): IDeckActionContext {
      return {
        id: context,
        isKey: () => true,
        isDial: () => false,
        setImage: async () => undefined,
        setTitle: async () => undefined,
        setSettings: async (settings) => {
          if (this.failNext) {
            const error = this.failNext;

            this.failNext = null;
            throw error;
          }

          this.stored.set(context, structuredClone(settings));
          this.pluginWrites.push(structuredClone(settings));

          if (this.echo) this.deliver(context, "didReceiveSettings");

          if (this.deferSends) await new Promise<void>((resolve) => this.heldSends.push(resolve));
        },
        setFeedback: async () => undefined,
        setFeedbackLayout: async () => undefined,
        setTriggerDescription: async () => undefined,
        dialCanvas: () => null,
        setDialCanvas: async () => undefined,
        sendToPropertyInspector: async () => undefined,
      };
    }
  }

  /**
   * An action whose appear writes, after its base appear and an optional
   * gate, each updater in `appearWrites` in turn — the shape of the
   * profile-list write that #1761 is about — and whose disappear can be held.
   */
  class WritingAction extends BaseAction<Settings> {
    appearGate: Promise<void> | undefined;
    disappearGate: Promise<void> | undefined;
    appearWrites: ContextSettingsUpdater[] = [];
    /** Seeds the appear writes through {@link seedSettings} after {@link appearWrites} (#1794). */
    appearSeeds: ContextSettingsUpdater[] = [];
    /**
     * When set, the next {@link updateSettings} or {@link seedSettings} call
     * (the stamp is a seed since #1794) waits for it before it reaches the
     * record: a write delayed past the event order's limit, as an abandoned
     * handler's write is (#1824).
     */
    holdNextWrite: Promise<void> | undefined;

    protected override updateSettings(ev: IDeckEvent<Settings>, update: ContextSettingsUpdater): Promise<boolean> {
      const hold = this.holdNextWrite;

      if (hold === undefined) return super.updateSettings(ev, update);

      this.holdNextWrite = undefined;

      return hold.then(() => super.updateSettings(ev, update));
    }

    protected override seedSettings(
      ev: IDeckEvent<Settings>,
      seed: ContextSettingsUpdater,
      options?: SeedOptions,
    ): Promise<boolean> {
      const hold = this.holdNextWrite;

      if (hold === undefined) return super.seedSettings(ev, seed, options);

      this.holdNextWrite = undefined;

      return hold.then(() => super.seedSettings(ev, seed, options));
    }

    override async onWillAppear(ev: IDeckWillAppearEvent<Settings>): Promise<void> {
      await super.onWillAppear(ev);

      if (this.appearGate) await this.appearGate;

      for (const update of this.appearWrites) await this.updateSettings(ev, update);

      for (const seed of this.appearSeeds) await this.seedSettings(ev, seed);
    }

    override async onWillDisappear(ev: IDeckWillDisappearEvent<Settings>): Promise<void> {
      if (this.disappearGate) await this.disappearGate;

      await super.onWillDisappear(ev);
    }

    settingsOf(contextId: string): Readonly<Settings> | undefined {
      return this.getContextSettings(contextId);
    }
  }

  /** The profile-list write: only in the `focus` mode, and only when the list differs. */
  const profileList: ContextSettingsUpdater = (s) => {
    if (s.mode !== "focus") return undefined;

    if (JSON.stringify(s._deviceProfiles) === JSON.stringify(PROFILES)) return undefined;

    return { ...s, _deviceProfiles: PROFILES };
  };

  function gate(): { promise: Promise<void>; open: () => void } {
    let open: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => {
      open = resolve;
    });

    return { promise, open };
  }

  function createLogger() {
    return { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  }

  function setUp(): { action: WritingAction; host: FakeSettingsHost; logger: ReturnType<typeof createLogger> } {
    const logger = createLogger();
    const action = new WritingAction(logger as unknown as ConstructorParameters<typeof WritingAction>[0]);
    const host = new FakeSettingsHost(action);

    return { action, host, logger };
  }

  afterEach(() => {
    _resetPluginConfig();
  });

  it("the issue's repro: a PI change during the appear's await is not reverted, and the host ends with the PI's object", async () => {
    const { action, host } = setUp();
    const appear = gate();

    action.appearGate = appear.promise;
    action.appearWrites = [profileList];

    host.appear("ctx", { mode: "focus" });
    host.piWrite("ctx", { mode: "other" });
    appear.open();
    await host.settle();

    expect(host.pluginWrites).toEqual([]);
    expect(host.stored.get("ctx")).toEqual({ mode: "other" });
    expect(action.settingsOf("ctx")).toEqual({ mode: "other" });
  });

  it("without a PI change the same appear writes the list (the repro's positive control)", async () => {
    const { action, host } = setUp();
    const appear = gate();

    action.appearGate = appear.promise;
    action.appearWrites = [profileList];

    host.appear("ctx", { mode: "focus" });
    appear.open();
    await host.settle();

    expect(host.pluginWrites).toEqual([{ mode: "focus", _deviceProfiles: PROFILES }]);
    expect(host.stored.get("ctx")).toEqual({ mode: "focus", _deviceProfiles: PROFILES });
  });

  it("a superseded write whose change still applies is re-applied onto the PI's object", async () => {
    const { action, host } = setUp();
    const appear = gate();

    action.appearGate = appear.promise;
    action.appearWrites = [profileList];

    host.appear("ctx", { mode: "focus", car: 1 });
    host.piWrite("ctx", { mode: "focus", car: 2 });
    appear.open();
    await host.settle();

    expect(host.pluginWrites).toEqual([{ mode: "focus", car: 2, _deviceProfiles: PROFILES }]);
    expect(host.stored.get("ctx")).toEqual({ mode: "focus", car: 2, _deviceProfiles: PROFILES });
  });

  it("the addedWithVersion stamp and a second write in the same appear both reach the host", async () => {
    initPluginConfig({ version: VERSION, platform: "stream-deck" });
    const { action, host } = setUp();

    action.appearWrites = [profileList];

    host.appear("ctx", { mode: "focus" });
    await host.settle();

    expect(host.pluginWrites).toEqual([
      { mode: "focus", addedWithVersion: VERSION },
      { mode: "focus", addedWithVersion: VERSION, _deviceProfiles: PROFILES },
    ]);
    expect(host.stored.get("ctx")).toEqual({ mode: "focus", addedWithVersion: VERSION, _deviceProfiles: PROFILES });
  });

  it("getContextSettings returns the plugin's own write", async () => {
    initPluginConfig({ version: VERSION, platform: "stream-deck" });
    const { action, host } = setUp();

    action.appearWrites = [profileList];

    host.appear("ctx", { mode: "focus" });
    await host.settle();

    expect(action.settingsOf("ctx")).toEqual(host.stored.get("ctx"));
    expect(action.settingsOf("ctx")).toEqual({ mode: "focus", addedWithVersion: VERSION, _deviceProfiles: PROFILES });
  });

  it("a superseded stamp is re-applied onto the newer settings instead of reverting them", async () => {
    initPluginConfig({ version: VERSION, platform: "stream-deck" });
    const { action, host } = setUp();
    const teardown = gate();

    host.appear("ctx", { mode: "a", addedWithVersion: "1.0.0" });
    await host.settle();

    expect(host.pluginWrites).toEqual([]);

    // A page switch: the teardown is slow, a new key appears under the same
    // id, and the PI changes it before its appear can run.
    action.disappearGate = teardown.promise;
    host.disappear("ctx");
    host.appear("ctx", { mode: "a" });
    host.piWrite("ctx", { mode: "b" });
    teardown.open();
    await host.settle();

    expect(host.pluginWrites).toEqual([{ mode: "b", addedWithVersion: VERSION }]);
    expect(host.stored.get("ctx")).toEqual({ mode: "b", addedWithVersion: VERSION });
  });

  it("an updater that returns undefined writes nothing", async () => {
    initPluginConfig({ version: VERSION, platform: "stream-deck" });
    const { action, host } = setUp();
    const unchanged = vi.fn<ContextSettingsUpdater>(() => undefined);

    action.appearWrites = [unchanged];

    host.appear("ctx", { mode: "focus", addedWithVersion: "1.0.0" });
    await host.settle();

    expect(unchanged).toHaveBeenCalledOnce();
    expect(host.pluginWrites).toEqual([]);
  });

  it("a disappear during the appear's await means no write, and no re-run after a re-appear", async () => {
    const { action, host } = setUp();
    const appear = gate();
    const updater = vi.fn(profileList);

    action.appearGate = appear.promise;
    action.appearWrites = [updater];

    host.appear("ctx", { mode: "focus" });
    host.disappear("ctx");
    appear.open();
    await host.settle();

    // Parked without being run: the record it would read was no longer the newest.
    expect(updater).not.toHaveBeenCalled();
    expect(host.pluginWrites).toEqual([]);
    expect(action.settingsOf("ctx")).toBeUndefined();

    // The key comes back and the PI changes it: the parked write is gone.
    action.appearGate = undefined;
    action.appearWrites = [];
    host.appear("ctx", { mode: "focus" });
    host.piWrite("ctx", { mode: "focus", car: 3 });
    await host.settle();

    expect(updater).not.toHaveBeenCalled();
    expect(host.pluginWrites).toEqual([]);
    expect(host.stored.get("ctx")).toEqual({ mode: "focus", car: 3 });
  });

  it("a rejected write warns, keeps the change in the record, and the next write carries it", async () => {
    initPluginConfig({ version: VERSION, platform: "stream-deck" });
    const { action, host, logger } = setUp();

    action.appearWrites = [profileList];
    host.failNext = new Error("socket closed");

    host.appear("ctx", { mode: "focus" });
    await host.settle();

    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Failed to write settings for ctx"));
    expect(host.pluginWrites).toEqual([{ mode: "focus", addedWithVersion: VERSION, _deviceProfiles: PROFILES }]);
    expect(host.stored.get("ctx")).toEqual({ mode: "focus", addedWithVersion: VERSION, _deviceProfiles: PROFILES });
  });

  it("with a host that echoes every write, the writes converge with no loop", async () => {
    initPluginConfig({ version: VERSION, platform: "stream-deck" });
    const { action, host } = setUp();

    host.echo = true;
    action.appearWrites = [profileList];

    host.appear("ctx", { mode: "focus" });
    await host.settle();

    // The stamp's echo superseded the list write, which was re-applied on the
    // echo; that write's echo found nothing parked, and nothing wrote again.
    expect(host.pluginWrites).toEqual([
      { mode: "focus", addedWithVersion: VERSION },
      { mode: "focus", addedWithVersion: VERSION, _deviceProfiles: PROFILES },
    ]);
    expect(host.delivered).toEqual(["willAppear", "didReceiveSettings", "didReceiveSettings"]);
    expect(host.stored.get("ctx")).toEqual({ mode: "focus", addedWithVersion: VERSION, _deviceProfiles: PROFILES });
    expect(action.settingsOf("ctx")).toEqual(host.stored.get("ctx"));
  });

  // #1840 item 11: a field a subclass must persist with the stamp goes in the
  // stamp's own write, so a host that accepts one write and refuses the next
  // can never keep the stamp without it.
  describe("the first-appearance stamp carries a subclass's fields (#1840)", () => {
    /** A {@link WritingAction} whose `firstAppearanceUpdate` hands back `extra`, or throws `extraThrows`. */
    class StampExtrasAction extends WritingAction {
      extra: ContextSettingsUpdater | undefined;
      extraThrows: Error | undefined;
      readonly asked: IDeckWillAppearEvent<Settings>[] = [];

      protected override firstAppearanceUpdate(ev: IDeckWillAppearEvent<Settings>): FirstAppearanceFields | undefined {
        this.asked.push(ev);

        if (this.extraThrows) throw this.extraThrows;

        return this.extra === undefined ? undefined : { update: this.extra };
      }
    }

    /** Adds `seeded: true` while the settings have none: pure, as an updater must be. */
    const seed: ContextSettingsUpdater = (s) => (s.seeded === undefined ? { ...s, seeded: true } : undefined);

    function setUpExtras() {
      const logger = createLogger();
      const action = new StampExtrasAction(logger as unknown as ConstructorParameters<typeof StampExtrasAction>[0]);
      const host = new FakeSettingsHost(action);

      return { action, host, logger };
    }

    beforeEach(() => {
      initPluginConfig({ version: VERSION, platform: "stream-deck" });
    });

    it("merges the subclass's fields into the stamp's one write", async () => {
      const { action, host } = setUpExtras();

      action.extra = seed;
      host.appear("ctx", { mode: "focus" });
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "focus", addedWithVersion: VERSION, seeded: true }]);
      expect(action.settingsOf("ctx")).toEqual({ mode: "focus", addedWithVersion: VERSION, seeded: true });
    });

    it("a host that refuses every later write still keeps the fields with the stamp", async () => {
      const { action, host } = setUpExtras();
      const appear = gate();

      action.extra = seed;
      action.appearGate = appear.promise;
      // A second write in the same appear, which this host refuses.
      action.appearWrites = [(s) => (s.later ? undefined : { ...s, later: true })];

      host.appear("ctx", { mode: "focus" });
      // The stamp's write has landed; the appear waits at its gate.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(host.pluginWrites).toEqual([{ mode: "focus", addedWithVersion: VERSION, seeded: true }]);

      host.failNext = new Error("host refused");
      appear.open();
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "focus", addedWithVersion: VERSION, seeded: true }]);
      expect(host.stored.get("ctx")).toEqual({ mode: "focus", addedWithVersion: VERSION, seeded: true });
    });

    it("by default adds nothing: the stamp is written alone", async () => {
      const { action, host } = setUp();

      host.appear("ctx", { mode: "focus" });
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "focus", addedWithVersion: VERSION }]);
      expect(action["firstAppearanceUpdate"]({} as IDeckWillAppearEvent<Settings>)).toBeUndefined();
    });

    it("writes the stamp alone when the subclass's updater returns undefined", async () => {
      const { action, host } = setUpExtras();

      action.extra = () => undefined;
      host.appear("ctx", { mode: "focus" });
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "focus", addedWithVersion: VERSION }]);
    });

    it("adds nothing to a context already stamped: no stamp write, so no fields", async () => {
      const { action, host } = setUpExtras();

      action.extra = seed;
      host.appear("ctx", { mode: "focus", addedWithVersion: "1.0.0" });
      await host.settle();

      expect(host.pluginWrites).toEqual([]);
    });

    it("re-runs the fields with the stamp onto newer settings that superseded the appearance", async () => {
      const { action, host } = setUpExtras();
      const extra = vi.fn(seed);
      const teardown = gate();

      host.appear("ctx", { mode: "a", addedWithVersion: "1.0.0" });
      await host.settle();
      action.asked.length = 0;

      // As the stamp's own re-run test: a slow teardown, a new key under the
      // same id, and a PI change before its appear can run.
      action.extra = extra;
      action.disappearGate = teardown.promise;
      host.disappear("ctx");
      host.appear("ctx", { mode: "a" });
      host.piWrite("ctx", { mode: "b" });
      teardown.open();
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "b", addedWithVersion: VERSION, seeded: true }]);
      // Asked once, at the appearance: the re-run uses the updater it returned.
      expect(action.asked).toHaveLength(1);
      expect(extra).toHaveBeenCalledOnce();
    });

    it("a hook that throws costs only its fields: the stamp is still written, and the throw logged", async () => {
      const { action, host, logger } = setUpExtras();

      action.extraThrows = new Error("hook broke");
      host.appear("ctx", { mode: "focus" });
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "focus", addedWithVersion: VERSION }]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("hook broke"));
    });

    it("an updater that throws costs only its fields: the stamp is still written, and the throw logged", async () => {
      const { action, host, logger } = setUpExtras();

      action.extra = () => {
        throw new Error("updater broke");
      };
      host.appear("ctx", { mode: "focus" });
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "focus", addedWithVersion: VERSION }]);
      expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("updater broke"));
    });
  });

  // #1794: the stamp is a held seed, and seedSettings is the write an action
  // seeds through. Each runs over a host whose sends settle at once, and over
  // one whose sends settle only when released (Mirabox, Ulanzi).
  describe.each([
    ["settle at once", false],
    ["settle only when released", true],
  ] as const)("seeds through the record (#1794), over a host whose sends %s", (_case, deferred) => {
    /** Adds `keyStyle: "split"` while the settings have none: an add-only seed. */
    const keyStyleSeed: ContextSettingsUpdater = (s) =>
      s.keyStyle === undefined ? { ...s, keyStyle: "split" } : undefined;

    /** Camera Controls' dial default (#1840): `dial.mode` only while it is unset. */
    const dialModeDefault: ContextSettingsUpdater = (s) => {
      const dial = (s.dial ?? {}) as Record<string, unknown>;

      return dial.mode === undefined ? { ...s, dial: { ...dial, mode: "camera" } } : undefined;
    };

    class SeedingAction extends WritingAction {
      extra: ContextSettingsUpdater | undefined;
      /** The paths `extra` declares it may fill. */
      extraFills: readonly string[] | undefined;

      protected override firstAppearanceUpdate(): FirstAppearanceFields | undefined {
        return this.extra === undefined ? undefined : { update: this.extra, fills: this.extraFills };
      }
    }

    function setUpSeeding() {
      const logger = createLogger();
      const action = new SeedingAction(logger as unknown as ConstructorParameters<typeof SeedingAction>[0]);
      const host = new FakeSettingsHost(action);

      host.deferSends = deferred;

      return { action, host, logger };
    }

    beforeEach(() => {
      initPluginConfig({ version: VERSION, platform: "stream-deck" });
    });

    it("the stamp survives a PI whole-form write that lacks it: the held stamp is re-added", async () => {
      const { action, host } = setUpSeeding();

      host.appear("ctx", { mode: "a" });
      // A PI writing its whole form from a view older than the stamp, while
      // the stamp's send may still be in flight.
      host.piWrite("ctx", { mode: "b" });
      host.releaseSends();
      await host.settle();

      expect(host.pluginWrites).toEqual([
        { mode: "a", addedWithVersion: VERSION },
        { mode: "b", addedWithVersion: VERSION },
      ]);

      // And again later in the appearance.
      host.piWrite("ctx", { mode: "c" });
      await host.settle();

      expect(host.pluginWrites.at(-1)).toEqual({ mode: "c", addedWithVersion: VERSION });
      expect(host.stored.get("ctx")).toEqual({ mode: "c", addedWithVersion: VERSION });
      expect(action.settingsOf("ctx")).toEqual(host.stored.get("ctx"));
    });

    it("a PI write that keeps the stamp gets no write: the held stamp finds it present", async () => {
      const { host } = setUpSeeding();

      host.appear("ctx", { mode: "a" });
      host.releaseSends();
      await host.settle();
      host.piWrite("ctx", { mode: "b", addedWithVersion: VERSION });
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "a", addedWithVersion: VERSION }]);
    });

    it("a stamped delivery holds its own stamp: a later PI write without it gets the delivered stamp back, no fields (#1927)", async () => {
      const { action, host } = setUpSeeding();

      action.extra = dialModeDefault;
      host.appear("ctx", { mode: "a", addedWithVersion: "1.0.0" });
      host.releaseSends();
      await host.settle();

      // The record still holds the stamp: nothing to write, but the stamp is held.
      expect(host.pluginWrites).toEqual([]);
      expect(action["contextSettings"].heldCount("ctx")).toBe(1);

      host.piWrite("ctx", { mode: "b" });
      host.releaseSends();
      await host.settle();

      // Never the current version, which would make the old key read as new.
      expect(host.pluginWrites).toEqual([{ mode: "b", addedWithVersion: "1.0.0" }]);
      expect(host.stored.get("ctx")).toEqual({ mode: "b", addedWithVersion: "1.0.0" });
    });

    it("Camera Controls' dial default rides with a re-written stamp only while dial.mode is unset", async () => {
      const { action, host } = setUpSeeding();

      action.extra = dialModeDefault;
      host.appear("ctx", {});
      host.releaseSends();
      await host.settle();

      expect(host.pluginWrites).toEqual([{ addedWithVersion: VERSION, dial: { mode: "camera" } }]);

      // A PI write without the stamp but with a dial Mode: the stamp alone is re-added.
      host.piWrite("ctx", { dial: { mode: "orbit" } });
      await host.settle();

      expect(host.pluginWrites.at(-1)).toEqual({ dial: { mode: "orbit" }, addedWithVersion: VERSION });

      // A PI write without either: the stamp is re-added with the default.
      host.piWrite("ctx", { mode: "x" });
      await host.settle();

      expect(host.pluginWrites.at(-1)).toEqual({ mode: "x", addedWithVersion: VERSION, dial: { mode: "camera" } });
      expect(host.pluginWrites).toHaveLength(3);
    });

    // #1927's second read: Camera Controls reads a stored `dial.mode` of "" or
    // null as unset and fills it, so the stamp's seed declares `dial.mode`;
    // refused, the Mode would fall to a write of its own (#1840's hazard).
    describe("declared fills (#1927)", () => {
      /** Camera Controls' dial default as it reads `dial.mode`: unset when absent, `null` or `""`. */
      const cameraDialDefault: ContextSettingsUpdater = (s) => {
        const dial = (s.dial ?? {}) as Record<string, unknown>;

        if (dial.mode !== undefined && dial.mode !== null && dial.mode !== "") return undefined;

        return { ...s, dial: { ...dial, mode: "camera" } };
      };

      it.each([
        ["an empty string", ""],
        ["null", null],
      ])(
        "an unstamped dial storing dial.mode as %s gets the stamp and the Mode in one write",
        async (_case, stored) => {
          const { action, host, logger } = setUpSeeding();

          action.extra = cameraDialDefault;
          action.extraFills = ["dial.mode"];
          host.appear("ctx", { dial: { mode: stored, reverseRotation: true } });
          host.releaseSends();
          await host.settle();

          expect(host.pluginWrites).toEqual([
            { addedWithVersion: VERSION, dial: { mode: "camera", reverseRotation: true } },
          ]);
          expect(logger.warn).not.toHaveBeenCalled();
        },
      );

      it("an undeclared dial.mode stays strictly add-only: the Mode costs only itself, the stamp is written alone", async () => {
        const { action, host, logger } = setUpSeeding();

        action.extra = cameraDialDefault;
        host.appear("ctx", { dial: { mode: "" } });
        host.releaseSends();
        await host.settle();

        expect(host.pluginWrites).toEqual([{ addedWithVersion: VERSION, dial: { mode: "" } }]);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
          'First-appearance fields for context ctx would change or drop "dial.mode"; stamping alone',
        );
      });

      it.each([
        ["an empty string", ""],
        ["null", null],
      ])("a key storing addedWithVersion as %s is stamped", async (_case, stored) => {
        const { host, logger } = setUpSeeding();

        host.appear("ctx", { mode: "a", addedWithVersion: stored });
        host.releaseSends();
        await host.settle();

        expect(host.pluginWrites).toEqual([{ mode: "a", addedWithVersion: VERSION }]);
        expect(logger.warn).not.toHaveBeenCalled();
      });

      it("a declared path does not exempt its siblings: a fields update that also rewrites one costs only its fields", async () => {
        const { action, host, logger } = setUpSeeding();

        action.extra = (s) => ({ ...s, dial: { mode: "camera", reverseRotation: false } });
        action.extraFills = ["dial.mode"];
        host.appear("ctx", { dial: { mode: "", reverseRotation: true } });
        host.releaseSends();
        await host.settle();

        expect(host.pluginWrites).toEqual([{ addedWithVersion: VERSION, dial: { mode: "", reverseRotation: true } }]);
        expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
          'First-appearance fields for context ctx would change or drop "dial.reverseRotation"; stamping alone',
        );
      });
    });

    it("a firstAppearanceUpdate that overwrites a stored value costs only its fields: the stamp is written alone, warned", async () => {
      const { action, host, logger } = setUpSeeding();

      action.extra = (s) => ({ ...s, mode: "forced", extraKey: 1 });
      host.appear("ctx", { mode: "a" });
      host.releaseSends();
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "a", addedWithVersion: VERSION }]);
      expect(host.stored.get("ctx")).toEqual({ mode: "a", addedWithVersion: VERSION });
      expect(logger.warn).toHaveBeenCalledExactlyOnceWith(
        'First-appearance fields for context ctx would change or drop "mode"; stamping alone',
      );

      // The held stamp re-added after a PI write that lacks it is re-added alone too.
      host.piWrite("ctx", { mode: "b" });
      await host.settle();

      expect(host.pluginWrites.at(-1)).toEqual({ mode: "b", addedWithVersion: VERSION });
    });

    it("seedSettings writes once, and writes nothing once its keys are present", async () => {
      const { action, host } = setUpSeeding();
      const seed = vi.fn(keyStyleSeed);

      action.appearSeeds = [seed];
      host.appear("ctx", { mode: "a", addedWithVersion: "1.0.0" });
      // The seed's write is reached after the base appear's await: let it be
      // sent before releasing, so the deferred row holds it in flight.
      await vi.waitFor(() => expect(host.pluginWrites).toHaveLength(1));
      expect(host.heldSendCount).toBe(deferred ? 1 : 0);
      host.releaseSends();
      await host.settle();

      expect(host.pluginWrites).toEqual([{ mode: "a", addedWithVersion: "1.0.0", keyStyle: "split" }]);

      host.piWrite("ctx", { mode: "b", addedWithVersion: "1.0.0", keyStyle: "legacy" });
      await host.settle();

      // Offered again, found present (the user's own style), and nothing written.
      expect(seed).toHaveBeenCalledTimes(2);
      expect(host.pluginWrites).toHaveLength(1);
      expect(host.stored.get("ctx")).toEqual({ mode: "b", addedWithVersion: "1.0.0", keyStyle: "legacy" });
    });

    it("a seed superseded by a PI change lands onto it, and the PI's change is kept", async () => {
      const { action, host } = setUpSeeding();
      const appear = gate();

      action.appearGate = appear.promise;
      action.appearSeeds = [keyStyleSeed];
      host.appear("ctx", { mode: "a" });
      host.piWrite("ctx", { mode: "b" });
      appear.open();
      host.releaseSends();
      await host.settle();

      expect(host.stored.get("ctx")).toEqual({ mode: "b", addedWithVersion: VERSION, keyStyle: "split" });
      expect(action.settingsOf("ctx")).toEqual(host.stored.get("ctx"));
    });

    it("with a host that echoes every write, the stamp and a seed converge with no loop", async () => {
      const { action, host } = setUpSeeding();

      host.echo = true;
      action.appearSeeds = [keyStyleSeed];
      host.appear("ctx", { mode: "a" });
      host.releaseSends();
      await host.settle();

      expect(host.pluginWrites).toEqual([
        { mode: "a", addedWithVersion: VERSION },
        { mode: "a", addedWithVersion: VERSION, keyStyle: "split" },
      ]);
      expect(host.delivered).toEqual(["willAppear", "didReceiveSettings", "didReceiveSettings"]);
      expect(action.settingsOf("ctx")).toEqual(host.stored.get("ctx"));
    });
  });

  describe("an abandoned appearance (#1824)", () => {
    beforeEach(() => {
      // Fake timers that also fake `performance`, which the event order
      // measures its wait limit with: the first appear is abandoned by
      // advancing the clock, never by racing a real 10 s timer.
      vi.useFakeTimers({
        toFake: ["setTimeout", "clearTimeout", "setImmediate", "clearImmediate", "Date", "performance"],
      });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    /** Let every delivered handler that can run, run. */
    async function run(): Promise<void> {
      for (let round = 0; round < 5; round += 1) await vi.advanceTimersByTimeAsync(0);
    }

    it("its addedWithVersion stamp, written after a re-appear, is dropped, and the re-appear's own stamp stands", async () => {
      initPluginConfig({ version: VERSION, platform: "stream-deck" });
      const { action, host, logger } = setUp();
      const stampHeld = gate();

      // Appearance 1's stamp is held past the limit, so its appear is abandoned.
      action.holdNextWrite = stampHeld.promise;
      host.appear("ctx", { mode: "one" });
      await run();
      host.disappear("ctx");
      host.appear("ctx", { mode: "two" });
      await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
      await run();

      expect(host.pluginWrites).toEqual([{ mode: "two", addedWithVersion: VERSION }]);

      // Appearance 1's stamp now reaches the record: it is dropped, not parked
      // into appearance 2 for its next settings event to replay.
      stampHeld.open();
      await run();

      expect(logger.debug).toHaveBeenCalledWith(
        "Settings write for ctx dropped: it comes from an appearance that has ended",
      );
      expect(action["contextSettings"].parkedCount).toBe(0);
      // Nor is it held (#1794): only the re-appear's own stamp is.
      expect(action["contextSettings"].heldCount("ctx")).toBe(1);
      expect(host.pluginWrites).toEqual([{ mode: "two", addedWithVersion: VERSION }]);
      expect(host.stored.get("ctx")).toEqual({ mode: "two", addedWithVersion: VERSION });
      expect(action.settingsOf("ctx")).toEqual({ mode: "two", addedWithVersion: VERSION });

      vi.useRealTimers();
      await host.settle();
    });

    it("its disappear, reaching super after the re-appear, leaves the new appearance's settings record", async () => {
      const { action, host, logger } = setUp();
      const teardown = gate();

      host.appear("ctx", { mode: "one" });
      await run();

      // The action awaits before super.onWillDisappear, and is abandoned.
      action.disappearGate = teardown.promise;
      host.disappear("ctx");
      host.appear("ctx", { mode: "two" });
      await vi.advanceTimersByTimeAsync(CONTEXT_EVENT_WAIT_LIMIT_MS);
      await run();

      expect(action.settingsOf("ctx")).toEqual({ mode: "two" });

      teardown.open();
      await run();

      expect(logger.debug).toHaveBeenCalledWith(
        "Settings disappear for ctx ignored: the record belongs to a later appearance that is still current",
      );
      expect(action.settingsOf("ctx")).toEqual({ mode: "two" });

      // A PI change of appearance 2 replaces the record as usual.
      action.disappearGate = undefined;
      host.piWrite("ctx", { mode: "three" });
      await run();

      expect(action.settingsOf("ctx")).toEqual({ mode: "three" });

      vi.useRealTimers();
      await host.settle();
    });
  });
});

describe("BaseAction dial-screen funnel (#1670)", () => {
  const DATA_URI_FRAME = "data:image/svg+xml;base64,ZnJhbWU=";
  const RAW_FRAME = "<svg>knob</svg>";
  const NAME_CARD = "data:image/svg+xml;base64,bmFtZQ==";

  /** A dial context on `canvas`; `null` stands for a key, an Information area or a Ulanzi dial. */
  function fakeDial(canvas: DialCanvasProfile | null, contextId = "ctx-dial"): IDeckActionContext {
    return {
      id: contextId,
      isKey: () => canvas === null,
      isDial: () => canvas !== null,
      setImage: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
      dialCanvas: () => canvas,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      sendToPropertyInspector: vi.fn().mockResolvedValue(undefined),
    };
  }

  /** A logger whose debug lines the test can read. */
  function recordingLogger(): ILogger & { debug: ReturnType<typeof vi.fn<(message: string) => void>> } {
    return { ...silentLogger, debug: vi.fn<(message: string) => void>() };
  }

  const profiles = [
    { name: "Stream Deck+ strip", canvas: SD_PLUS_STRIP_CANVAS },
    { name: "Stream Dock knob", canvas: STREAM_DOCK_KNOB_CANVAS },
  ];

  describe("setDialImage", () => {
    it.each(profiles)("sends the image unchanged on the $name", async ({ canvas }) => {
      const action = new TestAction();
      const dial = fakeDial(canvas);

      await action.drawDial(dial, DATA_URI_FRAME);
      await action.drawDial(dial, RAW_FRAME);

      expect(vi.mocked(dial.setDialCanvas).mock.calls).toEqual([[DATA_URI_FRAME], [RAW_FRAME]]);
      expect(dial.setImage).not.toHaveBeenCalled();
    });

    it("sends nothing where the context has no dial canvas", async () => {
      const action = new TestAction();
      const context = fakeDial(null);

      await action.drawDial(context, DATA_URI_FRAME);

      expect(context.setDialCanvas).not.toHaveBeenCalled();
      expect(context.setImage).not.toHaveBeenCalled();
    });

    it("lets a rejection from the host reach the caller", async () => {
      const action = new TestAction();
      const dial = fakeDial(SD_PLUS_STRIP_CANVAS);
      vi.mocked(dial.setDialCanvas).mockRejectedValueOnce(new Error("host gone"));

      await expect(action.drawDial(dial, DATA_URI_FRAME)).rejects.toThrow("host gone");
    });
  });

  describe("setDialNameCard", () => {
    it("sends the card on the Stream Deck+ strip, where setImage is the app's dial tile", () => {
      const action = new TestAction();
      const dial = fakeDial(SD_PLUS_STRIP_CANVAS);

      action.sendDialNameCard(dial, NAME_CARD);

      expect(vi.mocked(dial.setImage).mock.calls).toEqual([[NAME_CARD]]);
      expect(dial.setDialCanvas).not.toHaveBeenCalled();
    });

    it.each([
      { name: "a Stream Dock knob, where setImage is the live screen", canvas: STREAM_DOCK_KNOB_CANVAS },
      { name: "a context with no dial canvas", canvas: null },
    ])("sends nothing on $name", ({ canvas }) => {
      const action = new TestAction();
      const context = fakeDial(canvas);

      action.sendDialNameCard(context, NAME_CARD);

      expect(context.setImage).not.toHaveBeenCalled();
      expect(context.setDialCanvas).not.toHaveBeenCalled();
    });

    it("logs a rejection at debug and never throws it", async () => {
      const logger = recordingLogger();
      const action = new TestAction(logger);
      const dial = fakeDial(SD_PLUS_STRIP_CANVAS);
      vi.mocked(dial.setImage).mockRejectedValueOnce(new Error("host gone"));

      expect(() => action.sendDialNameCard(dial, NAME_CARD)).not.toThrow();

      await vi.waitFor(() => {
        expect(logger.debug).toHaveBeenCalledWith("Dial name card push failed: Error: host gone");
      });
    });
  });
});

describe("BaseAction deprecation badge: decided in the one image funnel (#1813)", () => {
  const ACTION_UUID = "com.example.test-action";

  /** A Mode rule on the key: `mode` set to `old` (or its alias), unset reading as `new`. */
  const MODE_RULE: Deprecation = {
    id: "test-action-old-mode",
    actionUuids: [ACTION_UUID],
    deprecatedIn: "3.10.0",
    setting: { surface: "key", paths: ["mode"], unsetValue: "new", values: ["old", "old-alias"] },
    replacement: { actionUuid: "com.example.other-action", actionName: "Other Action" },
  };

  /** A rule for the dial surface only, which a key never matches. */
  const DIAL_RULE: Deprecation = {
    id: "test-action-dial-mode",
    actionUuids: [ACTION_UUID],
    deprecatedIn: "3.10.0",
    setting: { surface: "dial", paths: ["dial.mode"], unsetValue: "old", values: ["old"] },
    replacement: { actionUuid: "com.example.other-action", actionName: "Other Action" },
  };

  /** The whole action: every key of it, whatever its settings. */
  const WHOLE_RULE: Deprecation = {
    id: "test-action-whole",
    actionUuids: [ACTION_UUID],
    deprecatedIn: "3.10.0",
    replacement: { actionUuid: "com.example.other-action", actionName: "Other Action" },
  };

  /** A real 144×144 key image, for the tests that draw with icon-composer's own overlays. */
  const REAL_SVG =
    '<svg xmlns="http://www.w3.org/2000/svg" width="144" height="144" viewBox="0 0 144 144"><rect width="144" height="144" fill="#224466"/></svg>';

  function fakeKey(contextId: string, isKey = true): IDeckActionContext {
    return {
      id: contextId,
      isKey: () => isKey,
      isDial: () => !isKey,
      setImage: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
      dialCanvas: () => null,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      sendToPropertyInspector: vi.fn().mockResolvedValue(undefined),
    };
  }

  function appearEvent(
    key: IDeckActionContext,
    settings: Record<string, unknown> = {},
  ): IDeckWillAppearEvent<Record<string, unknown>> {
    return { action: key, payload: { settings } } as unknown as IDeckWillAppearEvent<Record<string, unknown>>;
  }

  function lastImage(key: IDeckActionContext): unknown {
    return vi.mocked(key.setImage).mock.lastCall?.[0];
  }

  /** The global-settings listener the action's constructor registered, as the settings store calls it. */
  function globalSettingsListener(): () => void {
    const onChange = vi.mocked(onGlobalSettingsChange).mock.lastCall?.[0] as (() => void) | undefined;

    if (!onChange) throw new Error("the action registered no global-settings listener");

    return onChange;
  }

  /** A key of `action` on screen with `settings`, showing `svg`; its sends so far cleared. */
  async function keyOnScreen(
    action: TestAction,
    contextId: string,
    settings: Record<string, unknown>,
    svg = "<svg>base</svg>",
  ): Promise<IDeckActionContext> {
    const key = fakeKey(contextId);
    await action.onWillAppear(appearEvent(key, settings));
    await action.registerKey(appearEvent(key, settings), svg);
    vi.mocked(key.setImage).mockClear();

    return key;
  }

  function withRules(...rules: Deprecation[]): TestAction {
    const action = new TestAction();
    action.setDeprecations(rules);

    return action;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    composer.real = false;
    mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: true });
  });

  afterEach(() => {
    composer.real = false;
    vi.useRealTimers();
  });

  describe("the decision", () => {
    it("draws the badge when the setting is on and a rule matches the key's own settings", async () => {
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });

      await action.updateImage("ctx-a", "<svg>new</svg>");

      expect(lastImage(key)).toBe(deprecated("<svg>new</svg>"));
      // The stored original is never the decorated image.
      expect(action.getStoredSvg("ctx-a")).toBe("<svg>new</svg>");
    });

    it("matches a legacy alias and an unset path read as the rule's unsetValue", async () => {
      const action = withRules({ ...MODE_RULE, setting: { ...MODE_RULE.setting!, unsetValue: "old" } });
      const alias = await keyOnScreen(action, "ctx-alias", { mode: "old-alias" });
      const unset = await keyOnScreen(action, "ctx-unset", {});

      action.refreshAll();

      expect(lastImage(alias)).toBe(deprecated("<svg>base</svg>"));
      expect(lastImage(unset)).toBe(deprecated("<svg>base</svg>"));
    });

    it("draws nothing when the setting is off, even though a rule matches", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });

      await action.updateImage("ctx-a", "<svg>new</svg>");

      expect(lastImage(key)).toBe("<svg>new</svg>");
    });

    it("draws nothing when the setting is on but no rule matches the key's settings", async () => {
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "new" });

      await action.updateImage("ctx-a", "<svg>new</svg>");

      expect(lastImage(key)).toBe("<svg>new</svg>");
    });

    it("asks for the key surface, so a dial-only rule never badges a key", async () => {
      const action = withRules(DIAL_RULE);
      const key = await keyOnScreen(action, "ctx-a", { dial: { mode: "old" } });

      await action.updateImage("ctx-a", "<svg>new</svg>");

      expect(lastImage(key)).toBe("<svg>new</svg>");
      expect(action.deprecatedOn("ctx-a", "dial")).toBe(true);
    });

    it("badges every key of a deprecated action, whatever its settings", async () => {
      const action = withRules(WHOLE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "anything" });

      action.refreshAll();

      expect(lastImage(key)).toBe(deprecated("<svg>base</svg>"));
    });

    it("decides per context: two keys of one action on different modes", async () => {
      const action = withRules(MODE_RULE);
      const onOld = await keyOnScreen(action, "ctx-old", { mode: "old" }, "<svg>a</svg>");
      const onNew = await keyOnScreen(action, "ctx-new", { mode: "new" }, "<svg>b</svg>");

      action.refreshAll();

      expect(lastImage(onOld)).toBe(deprecated("<svg>a</svg>"));
      expect(lastImage(onNew)).toBe("<svg>b</svg>");
    });

    it("decides against the settings a key last received, so moving off the Mode clears its badge", async () => {
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });

      // What an action's own onDidReceiveSettings does: super first, then redraw.
      await action.onDidReceiveSettings(
        appearEvent(key, { mode: "new" }) as unknown as IDeckDidReceiveSettingsEvent<Record<string, unknown>>,
      );
      await action.updateImage("ctx-a", "<svg>redrawn</svg>");

      expect(lastImage(key)).toBe("<svg>redrawn</svg>");
    });
  });

  describe("no rules", () => {
    it("never reads a setting or the context's settings, and sends the image as it came", async () => {
      const action = new TestAction();
      const readSettings = vi.spyOn(
        action as unknown as { getContextSettings: (id: string) => unknown },
        "getContextSettings",
      );
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });
      const { applyOverlays } = await import("@iracedeck/icon-composer");
      mockGetGlobalSettings.mockClear();
      vi.mocked(applyOverlays).mockClear();

      await action.updateImage("ctx-a", "<svg>new</svg>");
      action.refreshAll();

      expect(lastImage(key)).toBe("<svg>new</svg>");
      expect(mockGetGlobalSettings).not.toHaveBeenCalled();
      expect(readSettings).not.toHaveBeenCalled();
      // No look applies, so nothing is decoded or re-encoded.
      expect(applyOverlays).not.toHaveBeenCalled();
    });

    it("an empty rule list is the same as none", async () => {
      const action = withRules();
      await keyOnScreen(action, "ctx-a", { mode: "old" });
      mockGetGlobalSettings.mockClear();

      expect(action.deprecatedOn("ctx-a", "key")).toBe(false);
      expect(mockGetGlobalSettings).not.toHaveBeenCalled();
    });
  });

  it("keeps its own copy of the rules handed to setDeprecations", async () => {
    const rules: Deprecation[] = [MODE_RULE];
    const action = new TestAction();
    action.setDeprecations(rules);
    rules.length = 0;
    rules.push(WHOLE_RULE);
    const key = await keyOnScreen(action, "ctx-a", { mode: "new" });

    action.refreshAll();

    // Still only MODE_RULE: the key on `new` is not badged, as WHOLE_RULE would have it.
    expect(lastImage(key)).toBe("<svg>base</svg>");
  });

  describe("with the disconnected look", () => {
    it("draws both, the deprecation badge last", async () => {
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });
      action.disconnectedContexts.add("ctx-a");

      action.refreshAll();

      expect(lastImage(key)).toBe(deprecated(decorated("<svg>base</svg>")));
    });

    it("still draws the disconnected look when the deprecation decision throws", async () => {
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });
      action.disconnectedContexts.add("ctx-a");
      action.deprecationDecideError = new Error("bad rule");

      await expect(action.updateImage("ctx-a", "<svg>new</svg>")).resolves.toBe(true);

      expect(lastImage(key)).toBe(decorated("<svg>new</svg>"));
    });

    it("still draws the deprecation badge when the disconnected decision throws", async () => {
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });
      action.disconnectedContexts.add("ctx-a");
      action.decideError = new Error("bad settings");

      await expect(action.updateImage("ctx-a", "<svg>new</svg>")).resolves.toBe(true);

      expect(lastImage(key)).toBe(deprecated("<svg>new</svg>"));
    });

    it("sends the image undecorated when both decisions throw", async () => {
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });
      action.decideError = new Error("bad settings");
      action.deprecationDecideError = new Error("bad rule");

      await action.updateImage("ctx-a", "<svg>new</svg>");

      expect(lastImage(key)).toBe("<svg>new</svg>");
    });
  });

  describe("with icon-composer's own overlays", () => {
    it("draws the disconnected look alone byte for byte as applyDisconnectedLook does", async () => {
      composer.real = true;
      const actual = await vi.importActual<typeof import("@iracedeck/icon-composer")>("@iracedeck/icon-composer");
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "new" }, REAL_SVG);
      action.disconnectedContexts.add("ctx-a");

      action.refreshAll();
      await action.updateImage("ctx-a", actual.svgToDataUri(REAL_SVG));

      const [rawSend, uriSend] = vi.mocked(key.setImage).mock.calls.map((call) => call[0]);
      expect(rawSend).toBe(actual.applyDisconnectedLook(REAL_SVG));
      expect(uriSend).toBe(actual.applyDisconnectedLook(actual.svgToDataUri(REAL_SVG)));
      expect(rawSend).not.toBe(REAL_SVG);
    });

    it("draws both looks in one pass, the badge's markup after the disconnected look's", async () => {
      composer.real = true;
      const actual = await vi.importActual<typeof import("@iracedeck/icon-composer")>("@iracedeck/icon-composer");
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" }, REAL_SVG);
      action.disconnectedContexts.add("ctx-a");

      action.refreshAll();

      const sent = lastImage(key) as string;
      const disconnectedOnly = actual.applyDisconnectedLook(REAL_SVG);
      expect(sent).toBe(actual.applyOverlays(REAL_SVG, [actual.disconnectedOverlay(), actual.deprecationOverlay()]));
      // The disconnected look's markup comes first, unchanged; the badge follows it.
      const disconnectedMarkup = disconnectedOnly.slice(0, disconnectedOnly.lastIndexOf("</svg>"));
      expect(sent.startsWith(disconnectedMarkup)).toBe(true);
      expect(sent.length).toBeGreaterThan(disconnectedOnly.length);
    });

    it("yields to an image carrying the automatic-mode badge", async () => {
      composer.real = true;
      const actual = await vi.importActual<typeof import("@iracedeck/icon-composer")>("@iracedeck/icon-composer");
      const withAutoBadge = REAL_SVG.replace("</svg>", `<g ${actual.AUTO_BADGE_MARKUP}></g></svg>`);
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" }, withAutoBadge);

      action.refreshAll();

      expect(lastImage(key)).toBe(withAutoBadge);
    });
  });

  describe("redraws", () => {
    it("re-sends every key when the global settings change, so toggling the setting adds and removes the badge", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules(MODE_RULE);
      const key = await keyOnScreen(action, "ctx-a", { mode: "old" });
      const onChange = globalSettingsListener();

      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: true });
      onChange();
      expect(lastImage(key)).toBe(deprecated("<svg>base</svg>"));

      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      onChange();
      expect(lastImage(key)).toBe("<svg>base</svg>");
      expect(key.setImage).toHaveBeenCalledTimes(2);
    });

    it("never decorates a flag frame, and the restore brings the badge back", async () => {
      vi.useFakeTimers();
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: true, flagFlashDurationSeconds: 5 });
      const action = withRules(WHOLE_RULE);
      const { setImageSpy } = appearWithFlagOverlay(action, "ctx-flag");
      setImageSpy.mockClear();

      sim.fake!.state.flags = [FLAG_YELLOW];
      sim.fake!.tick();

      expect(setImageSpy).toHaveBeenCalledOnce();
      expect(setImageSpy.mock.lastCall?.[0]).toBe(action.flagOverlaySvg(FLAG_YELLOW));

      // The flash's off-phase restores the stored image, decorated again.
      vi.advanceTimersByTime(500);
      expect(setImageSpy.mock.lastCall?.[0]).toBe(deprecated("<svg/>"));
    });
  });

  describe("the appear log", () => {
    function loggedAction(rules: Deprecation[]): {
      action: TestAction;
      debug: ReturnType<typeof vi.fn>;
      info: ReturnType<typeof vi.fn>;
    } {
      const debug = vi.fn();
      const info = vi.fn();
      const action = new TestAction({ ...silentLogger, debug, info });
      action.setDeprecations(rules);

      return { action, debug, info };
    }

    const deprecationLines = (debug: ReturnType<typeof vi.fn>): unknown[] =>
      debug.mock.calls.map((call) => call[0]).filter((line) => String(line).startsWith("Deprecated "));

    it("names the matched rule ids at debug when a key on a deprecated Mode appears, and logs no info line", async () => {
      const { action, debug, info } = loggedAction([MODE_RULE, WHOLE_RULE]);

      await action.onWillAppear(appearEvent(fakeKey("ctx-a"), { mode: "old" }));

      expect(deprecationLines(debug)).toEqual(["Deprecated key ctx-a: test-action-old-mode, test-action-whole"]);
      expect(info).not.toHaveBeenCalled();
    });

    it("logs nothing for a key that matches no rule, nor for a dial that matches no dial rule", async () => {
      const { action, debug } = loggedAction([MODE_RULE]);

      await action.onWillAppear(appearEvent(fakeKey("ctx-key"), { mode: "new" }));
      await action.onWillAppear(appearEvent(fakeKey("ctx-dial", false), { mode: "old" }));

      expect(deprecationLines(debug)).toEqual([]);
    });

    it("names the matched dial rules of a dial, read on the dial surface", async () => {
      const { action, debug } = loggedAction([MODE_RULE, DIAL_RULE, WHOLE_RULE]);

      await action.onWillAppear(appearEvent(fakeKey("ctx-dial", false), { mode: "old", dial: { mode: "old" } }));

      // MODE_RULE is a key rule: the key setting on a dial context is not read.
      expect(deprecationLines(debug)).toEqual(["Deprecated dial ctx-dial: test-action-dial-mode, test-action-whole"]);
    });
  });
});

describe("BaseAction dial deprecation badge: the dial record and redraw (#1813)", () => {
  const ACTION_UUID = "com.example.test-action";
  const FRAME = "<svg>frame</svg>";
  const NAME_CARD = "data:image/svg+xml;base64,bmFtZQ==";

  /** A dial rule: `dial.mode` set to `old`, unset reading as `new`. */
  const DIAL_RULE: Deprecation = {
    id: "test-action-dial-mode",
    actionUuids: [ACTION_UUID],
    deprecatedIn: "3.10.0",
    setting: { surface: "dial", paths: ["dial.mode"], unsetValue: "new", values: ["old"] },
    replacement: { actionUuid: "com.example.other-action", actionName: "Other Action" },
  };

  /** A key rule on `mode`, which a dial never matches, even with the same setting. */
  const KEY_RULE: Deprecation = {
    id: "test-action-key-mode",
    actionUuids: [ACTION_UUID],
    deprecatedIn: "3.10.0",
    setting: { surface: "key", paths: ["mode"], unsetValue: "new", values: ["old"] },
    replacement: { actionUuid: "com.example.other-action", actionName: "Other Action" },
  };

  /** The whole action, on every surface. */
  const WHOLE_RULE: Deprecation = {
    id: "test-action-whole",
    actionUuids: [ACTION_UUID],
    deprecatedIn: "3.10.0",
    replacement: { actionUuid: "com.example.other-action", actionName: "Other Action" },
  };

  const ON_OLD = { dial: { mode: "old" } };
  const ON_NEW = { dial: { mode: "new" } };

  /** A context on `canvas`: a dial, or with `null` a Ulanzi-like dial with no screen; `isKey` for a key. */
  function fakeContext(contextId: string, canvas: DialCanvasProfile | null, isKey = false): IDeckActionContext {
    return {
      id: contextId,
      isKey: () => isKey,
      isDial: () => !isKey,
      setImage: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
      dialCanvas: () => canvas,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      sendToPropertyInspector: vi.fn().mockResolvedValue(undefined),
    };
  }

  function event<E>(context: IDeckActionContext, settings: Record<string, unknown>, isSuperseded?: () => boolean): E {
    return { action: context, payload: { settings }, isSuperseded } as unknown as E;
  }

  /** A dial of `action` that has appeared with `settings` (live), no frame drawn yet. */
  async function dialAppeared(
    action: TestAction,
    contextId: string,
    settings: Record<string, unknown>,
    canvas: DialCanvasProfile | null = SD_PLUS_STRIP_CANVAS,
  ): Promise<IDeckActionContext> {
    const dial = fakeContext(contextId, canvas);
    await action.onWillAppear(event(dial, settings));

    return dial;
  }

  /** A live dial showing `frame`, its sends so far cleared. */
  async function dialOnScreen(
    action: TestAction,
    contextId: string,
    settings: Record<string, unknown>,
    frame = FRAME,
    canvas: DialCanvasProfile = SD_PLUS_STRIP_CANVAS,
  ): Promise<IDeckActionContext> {
    const dial = await dialAppeared(action, contextId, settings, canvas);
    await action.drawDial(dial, frame);
    vi.mocked(dial.setDialCanvas).mockClear();

    return dial;
  }

  function sends(context: IDeckActionContext): unknown[] {
    return vi.mocked(context.setDialCanvas).mock.calls.map((call) => call[0]);
  }

  function withRules(rules: Deprecation[], logger?: ILogger): TestAction {
    const action = new TestAction(logger);
    action.setDeprecations(rules);

    return action;
  }

  /** The global-settings listener the newest action's constructor registered. */
  function globalSettingsListener(): () => void {
    const onChange = vi.mocked(onGlobalSettingsChange).mock.lastCall?.[0] as (() => void) | undefined;

    if (!onChange) throw new Error("the action registered no global-settings listener");

    return onChange;
  }

  /** Flip the "Show deprecation badges" setting, as the settings store would, and notify. */
  function toggleSetting(onChange: () => void, on: boolean): void {
    mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: on });
    onChange();
  }

  /** Let every pending microtask (a re-send's rejection handler) run. */
  const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  beforeEach(() => {
    vi.clearAllMocks();
    composer.real = false;
    mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: true });
  });

  afterEach(() => {
    composer.real = false;
  });

  describe("the decision in setDialImage", () => {
    it("draws the badge when the setting is on and a dial rule matches that dial's own settings", async () => {
      const action = withRules([DIAL_RULE]);
      const onOld = await dialAppeared(action, "ctx-old", ON_OLD);
      const onNew = await dialAppeared(action, "ctx-new", ON_NEW);

      await action.drawDial(onOld, FRAME);
      await action.drawDial(onNew, FRAME);

      expect(sends(onOld)).toEqual([deprecated(FRAME)]);
      expect(sends(onNew)).toEqual([FRAME]);
    });

    it("draws nothing when the setting is off, though a rule matches", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE]);
      const dial = await dialAppeared(action, "ctx-a", ON_OLD);

      await action.drawDial(dial, FRAME);

      expect(sends(dial)).toEqual([FRAME]);
    });

    it("never badges a dial on a key rule, nor a key on a dial rule", async () => {
      const action = withRules([KEY_RULE, DIAL_RULE]);
      const settings = { mode: "old", dial: { mode: "new" } };
      const dial = await dialAppeared(action, "ctx-dial", settings);
      const key = fakeContext("ctx-key", null, true);
      await action.onWillAppear(event(key, { mode: "new", dial: { mode: "old" } }));

      await action.drawDial(dial, FRAME);
      await action.registerKey(event(key, {}), "<svg>key</svg>");

      expect(sends(dial)).toEqual([FRAME]);
      expect(vi.mocked(key.setImage).mock.lastCall?.[0]).toBe("<svg>key</svg>");
    });

    it("badges both surfaces on a whole-action rule", async () => {
      const action = withRules([WHOLE_RULE]);
      const dial = await dialAppeared(action, "ctx-dial", {});
      const key = fakeContext("ctx-key", null, true);
      await action.onWillAppear(event(key, {}));

      await action.drawDial(dial, FRAME);
      await action.registerKey(event(key, {}), "<svg>key</svg>");

      expect(sends(dial)).toEqual([deprecated(FRAME)]);
      expect(vi.mocked(key.setImage).mock.lastCall?.[0]).toBe(deprecated("<svg>key</svg>"));
    });

    it.each([
      { name: "Stream Deck+ strip", canvas: SD_PLUS_STRIP_CANVAS },
      { name: "Stream Dock knob", canvas: STREAM_DOCK_KNOB_CANVAS },
    ])("draws icon-composer's badge at the $name's CORNER_BADGE_SCALE total", async ({ canvas }) => {
      composer.real = true;
      const actual = await vi.importActual<typeof import("@iracedeck/icon-composer")>("@iracedeck/icon-composer");
      const frame = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${canvas.width} ${canvas.height}"><g/></svg>`;
      const action = withRules([DIAL_RULE]);
      const dial = await dialAppeared(action, "ctx-a", ON_OLD, canvas);

      await action.drawDial(dial, frame);
      await action.drawDial(dial, actual.svgToDataUri(frame));

      const expected = [actual.deprecationOverlay({ scale: CORNER_BADGE_SCALE[canvas.id] })];
      expect(sends(dial)).toEqual([
        actual.applyOverlays(frame, expected),
        actual.applyOverlays(actual.svgToDataUri(frame), expected),
      ]);
      expect(sends(dial)[0]).toContain(`scale(${CORNER_BADGE_SCALE[canvas.id]})`);
    });

    it("sends the frame undecorated and still records it when the decision throws", async () => {
      const debug = vi.fn();
      const action = withRules([DIAL_RULE], { ...silentLogger, debug });
      const dial = await dialAppeared(action, "ctx-a", ON_OLD);
      action.deprecationDecideError = new Error("bad rule");

      await expect(action.drawDial(dial, FRAME)).resolves.toBeUndefined();

      expect(sends(dial)).toEqual([FRAME]);
      expect(debug).toHaveBeenCalledWith(
        expect.stringContaining("Dial deprecation badge: deciding for context ctx-a failed"),
      );

      // It was recorded: once the decision recovers, a redraw finds the change and re-sends the frame.
      action.deprecationDecideError = null;
      globalSettingsListener()();
      expect(sends(dial)).toEqual([FRAME, deprecated(FRAME)]);
    });

    it("sends nothing, and records nothing, where the dial has no canvas (Ulanzi)", async () => {
      const action = withRules([WHOLE_RULE]);
      const dial = await dialAppeared(action, "ctx-ulanzi", {}, null);
      const onChange = globalSettingsListener();

      await action.drawDial(dial, FRAME);
      toggleSetting(onChange, false);
      toggleSetting(onChange, true);

      expect(dial.setDialCanvas).not.toHaveBeenCalled();
      expect(dial.setImage).not.toHaveBeenCalled();
    });

    it("keeps #1670's contract: a rejection from the host reaches the caller", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = await dialAppeared(action, "ctx-a", ON_OLD);
      vi.mocked(dial.setDialCanvas).mockRejectedValueOnce(new Error("host gone"));

      await expect(action.drawDial(dial, FRAME)).rejects.toThrow("host gone");
    });

    it("never decorates the name card", () => {
      const action = withRules([WHOLE_RULE]);
      const dial = fakeContext("ctx-a", SD_PLUS_STRIP_CANVAS);
      void action.onWillAppear(event(dial, {}));

      action.sendDialNameCard(dial, NAME_CARD);

      expect(vi.mocked(dial.setImage).mock.calls).toEqual([[NAME_CARD]]);
    });
  });

  describe("the record", () => {
    it("is made before the send's await, so a redraw during a pending send re-sends that frame", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE]);
      const dial = await dialAppeared(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      let release!: () => void;
      vi.mocked(dial.setDialCanvas).mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );

      const pending = action.drawDial(dial, FRAME);
      toggleSetting(onChange, true);
      release();
      await pending;

      expect(sends(dial)).toEqual([FRAME, deprecated(FRAME)]);
    });

    it("holds the newest frame, which a redraw re-sends", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD, "<svg>first</svg>");
      await action.drawDial(dial, "<svg>second</svg>");

      toggleSetting(globalSettingsListener(), true);

      expect(sends(dial)).toEqual(["<svg>second</svg>", deprecated("<svg>second</svg>")]);
    });

    it("is not made for a context that never appeared: its frame is sent and never redrawn", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([WHOLE_RULE]);
      const dial = fakeContext("ctx-ghost", SD_PLUS_STRIP_CANVAS);

      await action.drawDial(dial, FRAME);
      toggleSetting(globalSettingsListener(), true);

      expect(sends(dial)).toEqual([FRAME]);
    });

    it("is dropped on disappear, and a late frame after it leaves none behind", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();

      await action.onWillDisappear(event<IDeckWillDisappearEvent<Record<string, unknown>>>(dial, ON_OLD));
      await action.drawDial(dial, "<svg>late</svg>");
      toggleSetting(onChange, false);
      toggleSetting(onChange, true);

      // The late frame is sent (as #1670 does), decided with no settings, and never redrawn.
      expect(sends(dial)).toEqual(["<svg>late</svg>"]);
    });

    it("starts afresh on a re-appear: the old record is not re-sent", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD, "<svg>before</svg>");
      const onChange = globalSettingsListener();
      await action.onWillDisappear(event<IDeckWillDisappearEvent<Record<string, unknown>>>(dial, ON_OLD));
      await action.onWillAppear(event(dial, ON_OLD));

      toggleSetting(onChange, false);

      expect(sends(dial)).toEqual([]);
    });
  });

  describe("refreshDialDecorations", () => {
    it("re-sends, on a toggle of the setting, only the dials whose decorations changed", async () => {
      const action = withRules([DIAL_RULE]);
      const onOld = await dialOnScreen(action, "ctx-old", ON_OLD, "<svg>old</svg>");
      const onNew = await dialOnScreen(action, "ctx-new", ON_NEW, "<svg>new</svg>");
      const onChange = globalSettingsListener();

      toggleSetting(onChange, false);
      expect(sends(onOld)).toEqual(["<svg>old</svg>"]);

      toggleSetting(onChange, true);
      expect(sends(onOld)).toEqual(["<svg>old</svg>", deprecated("<svg>old</svg>")]);

      // A global-settings change that moves no dial's look re-sends nothing.
      onChange();
      expect(sends(onOld)).toHaveLength(2);
      expect(onNew.setDialCanvas).not.toHaveBeenCalled();
    });

    it("re-decides one dial on its settings change, before the subclass redraws, and no other", async () => {
      const action = withRules([DIAL_RULE]);
      const moved = await dialOnScreen(action, "ctx-moved", ON_OLD);
      const other = await dialOnScreen(action, "ctx-other", ON_OLD);

      const received = action.onDidReceiveSettings(
        event<IDeckDidReceiveSettingsEvent<Record<string, unknown>>>(moved, ON_NEW),
      );

      // Synchronously, before the handler's own await.
      expect(sends(moved)).toEqual([FRAME]);
      await received;
      expect(sends(moved)).toEqual([FRAME]);
      expect(other.setDialCanvas).not.toHaveBeenCalled();
    });

    it("re-sends nothing when a settings change leaves the dial's look as it was", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);

      await action.onDidReceiveSettings(
        event<IDeckDidReceiveSettingsEvent<Record<string, unknown>>>(dial, { dial: { mode: "old", other: 1 } }),
      );

      expect(dial.setDialCanvas).not.toHaveBeenCalled();
    });

    it("re-decides the dial after a plugin-side updateSettings write", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_NEW);

      const written = action.writeSettings(event(dial, ON_NEW), (current) => ({ ...current, dial: { mode: "old" } }));

      // The record took the write synchronously, and the dial was re-sent with it.
      expect(sends(dial)).toEqual([deprecated(FRAME)]);
      await expect(written).resolves.toBe(true);
    });

    it("re-sends nothing for a write parked behind newer settings, and decides once they arrive", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = fakeContext("ctx-a", SD_PLUS_STRIP_CANVAS);

      // The appear the record took is overtaken too: the newer settings have
      // arrived and the record has not yet taken them, which is what parks a
      // write (#1824).
      await action.onWillAppear(event(dial, ON_NEW, () => true));
      await action.drawDial(dial, FRAME);
      vi.mocked(dial.setDialCanvas).mockClear();

      await action.writeSettings(
        event(dial, ON_NEW, () => true),
        (current) => ({ ...current, dial: { mode: "old" } }),
      );
      expect(dial.setDialCanvas).not.toHaveBeenCalled();

      // The newer settings arrive; the parked write re-runs on them and moves the dial to `old`.
      await action.onDidReceiveSettings(
        event<IDeckDidReceiveSettingsEvent<Record<string, unknown>>>(dial, { dial: { mode: "new" }, other: 1 }),
      );
      expect(sends(dial)).toEqual([deprecated(FRAME)]);
    });

    it("logs a failed re-send at debug and never throws it", async () => {
      const debug = vi.fn();
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE], { ...silentLogger, debug });
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);
      vi.mocked(dial.setDialCanvas).mockRejectedValueOnce(new Error("host gone"));

      expect(() => toggleSetting(globalSettingsListener(), true)).not.toThrow();
      await settle();

      expect(debug).toHaveBeenCalledWith("Dial redraw for context ctx-a failed: Error: host gone");
    });

    it("logs a re-send that throws synchronously at debug and still re-checks the other dials", async () => {
      const debug = vi.fn();
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE], { ...silentLogger, debug });
      const broken = await dialOnScreen(action, "ctx-broken", ON_OLD);
      const fine = await dialOnScreen(action, "ctx-fine", ON_OLD);
      vi.mocked(broken.setDialCanvas).mockImplementationOnce(() => {
        throw new Error("sync failure");
      });

      expect(() => toggleSetting(globalSettingsListener(), true)).not.toThrow();

      expect(debug).toHaveBeenCalledWith("Dial redraw for context ctx-broken failed: Error: sync failure");
      expect(sends(fine)).toEqual([deprecated(FRAME)]);
    });

    it("a single rejected re-send marks the look unknown, so the next refresh sends it again", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      vi.mocked(dial.setDialCanvas).mockRejectedValueOnce(new Error("host gone"));

      toggleSetting(onChange, true);
      await settle();

      // The badge never reached the screen, so the record must not claim it did.
      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME), deprecated(FRAME)]);

      // Once it has, nothing more is sent.
      onChange();
      expect(sends(dial)).toHaveLength(2);
    });

    it("keeps a newer frame recorded while a failed re-send was out", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      let fail!: (err: Error) => void;
      vi.mocked(dial.setDialCanvas).mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );

      toggleSetting(onChange, true);
      await action.drawDial(dial, "<svg>newer</svg>");
      fail(new Error("host gone"));
      await settle();

      // The newer frame, sent with the badge, is the one on screen: nothing to re-send.
      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME), deprecated("<svg>newer</svg>")]);

      // And it is the frame the record holds: a toggle off re-sends it bare.
      toggleSetting(onChange, false);
      expect(sends(dial)).toEqual([deprecated(FRAME), deprecated("<svg>newer</svg>"), "<svg>newer</svg>"]);
    });

    it("marks the look unknown when drawing the decorations throws, so the next refresh tries again", async () => {
      const debug = vi.fn();
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE], { ...silentLogger, debug });
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      const { applyOverlays } = await import("@iracedeck/icon-composer");
      vi.mocked(applyOverlays).mockImplementationOnce(() => {
        throw new Error("bad overlay");
      });

      expect(() => toggleSetting(onChange, true)).not.toThrow();
      expect(dial.setDialCanvas).not.toHaveBeenCalled();
      expect(debug).toHaveBeenCalledWith("Dial redraw for context ctx-a failed: Error: bad overlay");

      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME)]);
    });

    it("re-sends after two overlapping re-sends both fail, whatever the screen was left showing", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE]);
      // F0 on screen, undecorated.
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      const fails: ((err: Error) => void)[] = [];
      vi.mocked(dial.setDialCanvas).mockImplementation(
        () =>
          new Promise<void>((_resolve, reject) => {
            fails.push(reject);
          }),
      );

      toggleSetting(onChange, true); // send 1: badged
      toggleSetting(onChange, false); // send 2: bare
      expect(sends(dial)).toEqual([deprecated(FRAME), FRAME]);

      fails[0](new Error("host gone"));
      await settle();
      fails[1](new Error("host gone"));
      await settle();

      // Neither send is known to have landed, so the record claims no look: with the setting
      // still off and nothing about the look changed, the next refresh re-sends the bare frame.
      vi.mocked(dial.setDialCanvas).mockResolvedValue(undefined);
      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME), FRAME, FRAME]);

      // Once it has landed, nothing more is sent.
      onChange();
      expect(sends(dial)).toHaveLength(3);
    });

    it("leaves a newer frame's look alone when an older frame's re-send fails", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      let fail!: (err: Error) => void;
      vi.mocked(dial.setDialCanvas).mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );

      toggleSetting(onChange, true);
      await action.drawDial(dial, "<svg>newer</svg>");
      fail(new Error("host gone"));
      await settle();

      // The newer frame's badge is known to be on screen: a refresh with nothing changed sends nothing.
      onChange();
      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME), deprecated("<svg>newer</svg>")]);
    });

    it("leaves the look known when an older send of the same frame fails after a newer one landed", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = await dialAppeared(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      let fail!: (err: Error) => void;
      vi.mocked(dial.setDialCanvas).mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );

      // The same frame and look, sent twice: the newer send lands, then the older one fails.
      const older = action.drawDial(dial, FRAME);
      await action.drawDial(dial, FRAME);
      fail(new Error("host gone"));
      await expect(older).rejects.toThrow("host gone");

      // The newer send's badge is on screen: a refresh with nothing changed sends nothing.
      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME), deprecated(FRAME)]);
    });

    it("leaves the look known when an older re-send fails after a newer send of the same frame landed", async () => {
      mockGetGlobalSettings.mockReturnValue({ showDeprecationBadges: false });
      const action = withRules([DIAL_RULE]);
      const dial = await dialOnScreen(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      let fail!: (err: Error) => void;
      vi.mocked(dial.setDialCanvas).mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            fail = reject;
          }),
      );

      toggleSetting(onChange, true); // the re-send, badged, held
      await action.drawDial(dial, FRAME); // the same frame and look again, landed
      fail(new Error("host gone"));
      await settle();

      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME), deprecated(FRAME)]);
    });

    it("marks the look unknown when the newest send fails, though an older send of the same frame lands later", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = await dialAppeared(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      let land!: () => void;
      vi.mocked(dial.setDialCanvas)
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              land = resolve;
            }),
        )
        .mockRejectedValueOnce(new Error("host gone"));

      const older = action.drawDial(dial, FRAME);
      await expect(action.drawDial(dial, FRAME)).rejects.toThrow("host gone");
      land();
      await older;

      // The newest attempt failed, so the record claims no look: the next refresh re-sends.
      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME), deprecated(FRAME), deprecated(FRAME)]);
    });

    it("marks the look unknown when setDialImage's own send fails, and still rejects to the caller", async () => {
      const action = withRules([DIAL_RULE]);
      const dial = await dialAppeared(action, "ctx-a", ON_OLD);
      const onChange = globalSettingsListener();
      vi.mocked(dial.setDialCanvas).mockRejectedValueOnce(new Error("host gone"));

      await expect(action.drawDial(dial, FRAME)).rejects.toThrow("host gone");

      // Nothing about the look changed, but the badged frame never arrived: the next refresh re-sends it.
      onChange();
      expect(sends(dial)).toEqual([deprecated(FRAME), deprecated(FRAME)]);

      // Once it has, nothing more is sent.
      onChange();
      expect(sends(dial)).toHaveLength(2);
    });
  });
});

describe("BaseAction effective settings for the Property Inspector (#1864)", () => {
  type Values = Record<string, string | number | boolean>;

  /** An action that reports `values[contextId]` as its effective settings, and exposes the push. */
  class EffectiveAction extends BaseAction {
    readonly values = new Map<string, Values>();

    protected override effectiveSettings(contextId: string): Values {
      return this.values.get(contextId) ?? {};
    }

    publish(action: IDeckActionContext): Promise<void> {
      return this.publishEffectiveSettings({ action });
    }
  }

  /** A key context whose PI sends are recorded. */
  function piContext(contextId: string): { action: IDeckActionContext; sent: unknown[] } {
    const sent: unknown[] = [];
    const action: IDeckActionContext = {
      id: contextId,
      isKey: () => true,
      isDial: () => false,
      setImage: vi.fn().mockResolvedValue(undefined),
      setTitle: vi.fn().mockResolvedValue(undefined),
      setSettings: vi.fn().mockResolvedValue(undefined),
      setFeedback: vi.fn().mockResolvedValue(undefined),
      setFeedbackLayout: vi.fn().mockResolvedValue(undefined),
      setTriggerDescription: vi.fn().mockResolvedValue(undefined),
      dialCanvas: () => null,
      setDialCanvas: vi.fn().mockResolvedValue(undefined),
      sendToPropertyInspector: async (payload) => {
        sent.push(payload);
      },
    };

    return { action, sent };
  }

  const REQUEST = { event: "effectiveSettingsRequest", version: 1 };
  const answer = (values: Values) => ({ event: "effectiveSettings", version: 1, values });

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetGlobalSettings.mockReturnValue({});
  });

  it("answers a request with no values when the action declares none", async () => {
    const action = new (class extends BaseAction {})();
    const { action: context, sent } = piContext("ctx-1");

    await action.onSendToPlugin({ action: context, message: REQUEST });

    expect(sent).toEqual([answer({})]);
  });

  it("answers a request from the subclass's effectiveSettings, per context", async () => {
    const action = new EffectiveAction();
    action.values.set("ctx-1", { focusMode: "always" });
    action.values.set("ctx-2", { focusMode: "never" });
    const one = piContext("ctx-1");
    const two = piContext("ctx-2");

    await action.onSendToPlugin({ action: one.action, message: REQUEST });
    await action.onSendToPlugin({ action: two.action, message: REQUEST });

    expect(one.sent).toEqual([answer({ focusMode: "always" })]);
    expect(two.sent).toEqual([answer({ focusMode: "never" })]);
  });

  it("ignores a PI message that is not the request", async () => {
    const action = new EffectiveAction();
    const { action: context, sent } = piContext("ctx-1");

    await action.onSendToPlugin({ action: context, message: { event: "somethingElse" } });

    expect(sent).toEqual([]);
  });

  it("pushes a change through publishEffectiveSettings, and nothing when unchanged", async () => {
    const action = new EffectiveAction();
    action.values.set("ctx-1", { focusMode: "always" });
    const { action: context, sent } = piContext("ctx-1");

    await action.onSendToPlugin({ action: context, message: REQUEST });
    await action.publish(context);
    action.values.set("ctx-1", { focusMode: "never" });
    await action.publish(context);

    expect(sent).toEqual([answer({ focusMode: "always" }), answer({ focusMode: "never" })]);
  });

  it("forgets what it sent when the context appears again, so the next push goes out", async () => {
    const action = new EffectiveAction();
    action.values.set("ctx-1", { focusMode: "always" });
    const { action: context, sent } = piContext("ctx-1");

    await action.onSendToPlugin({ action: context, message: REQUEST });
    await action.onWillAppear({ action: context, payload: { settings: {} } });
    await action.publish(context);

    expect(sent).toEqual([answer({ focusMode: "always" }), answer({ focusMode: "always" })]);
  });

  it("forgets what it sent when the context disappears", async () => {
    const action = new EffectiveAction();
    action.values.set("ctx-1", { focusMode: "always" });
    const { action: context, sent } = piContext("ctx-1");

    await action.onSendToPlugin({ action: context, message: REQUEST });
    await action.onWillDisappear({ action: context, payload: { settings: {} } });
    await action.publish(context);

    expect(sent).toEqual([answer({ focusMode: "always" }), answer({ focusMode: "always" })]);
  });

  it("pushes nothing to an appearance that has ended", async () => {
    const action = new EffectiveAction();
    action.values.set("ctx-1", { focusMode: "always" });
    const { action: context, sent } = piContext("ctx-1");

    await action["publishEffectiveSettings"]({ action: context, hasAppearanceEnded: () => true });

    expect(sent).toEqual([]);
  });
});
