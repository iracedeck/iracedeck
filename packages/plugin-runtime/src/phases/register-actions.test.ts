/**
 * `registerActions` hands every instance the deprecation rules of the UUID it
 * is registered under, before it is wrapped and registered (#1813). The action
 * list is mocked with real UUIDs, so the rules are the real registry's.
 */
import { DEPRECATIONS } from "@iracedeck/app-constants";
import type { IDeckActionHandler } from "@iracedeck/deck-core";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { cleanupTempBinDirs, createFakeCore, createFakeExtension } from "../test-support/fake-host.js";
import { type FakeActionInstance, fakeUsageDescriptor } from "../test-support/module-mocks.js";
import { implement, resetRecorder } from "../test-support/recorder.js";
import type { Input } from "../types.js";
import { registerActions } from "./register-actions.js";

vi.mock("@iracedeck/deck-core", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/deck-iracing", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("@iracedeck/usage-data", async (io) => (await import("../test-support/module-mocks.js")).recordedModule(io));
vi.mock("../actions.js", async () => {
  const { ACTION_HOOKS, fakeActionInstance, fakeUsageDescriptor } = await import("../test-support/module-mocks.js");
  const { stub } = await import("../test-support/recorder.js");
  const entry = (uuid: string) => ({ uuid, scope: uuid, create: fakeActionInstance, usage: fakeUsageDescriptor(uuid) });

  return {
    ...Object.fromEntries(ACTION_HOOKS.map((name) => [name, stub(name)])),
    SHARED_ACTIONS: [
      "com.iracedeck.sd.core.camera-focus",
      // The legacy Camera Cycle registration: the same class as Camera Controls, its own rules.
      "com.iracedeck.sd.core.camera-cycle",
      "com.iracedeck.sd.core.replay-transport",
      "com.iracedeck.sd.core.replay-control",
    ].map(entry),
    STREAM_DECK_ACTIONS: [],
  };
});

const CAMERA_CONTROLS = "com.iracedeck.sd.core.camera-focus";
const CAMERA_CYCLE_LEGACY = "com.iracedeck.sd.core.camera-cycle";
const REPLAY_TRANSPORT = "com.iracedeck.sd.core.replay-transport";
const REPLAY_CONTROL = "com.iracedeck.sd.core.replay-control";
const EXTRA = "com.iracedeck.sd.core.switch-profile";

const ruleIds = (rules: readonly { id: string }[] | undefined): string[] | undefined => rules?.map((rule) => rule.id);

/** The registry's rules for one UUID, in registry order. */
const rulesFor = (uuid: string): string[] =>
  DEPRECATIONS.filter((rule) => rule.actionUuids.includes(uuid)).map((rule) => rule.id);

describe("registerActions: deprecation rules (#1813)", () => {
  /** Each registration: its UUID, the handler the adapter got, and the rules it held at that moment. */
  let registered: { uuid: string; handler: FakeActionInstance; rulesAtRegistration: string[] | undefined }[];

  afterAll(() => cleanupTempBinDirs());

  beforeEach(() => {
    resetRecorder();
    registered = [];
    // Pass the handler through every wrapper, so the adapter receives the instance itself.
    implement("withSimState", (handler) => handler);
    implement("withHoldsEnded", (handler) => handler);
    implement("withPressSounds", (handler) => handler);
    implement("withWindowFocus", (handler) => handler);
    implement("withUsageCounting", (handler) => handler);

    const { core, adapter } = createFakeCore(createFakeExtension([EXTRA]));
    const register = adapter.registerAction;
    adapter.registerAction = (uuid: string, handler: IDeckActionHandler) => {
      const instance = handler as unknown as FakeActionInstance;
      registered.push({ uuid, handler: instance, rulesAtRegistration: ruleIds(instance.handedRules) });
      register(uuid, handler);
    };

    registerActions(core, { native: {} } as unknown as Input, { recorder: {} as never });
  });

  it("hands every instance its rules before the adapter registers it, the host's extras too", () => {
    expect(registered.map((entry) => entry.uuid)).toEqual([
      CAMERA_CONTROLS,
      CAMERA_CYCLE_LEGACY,
      REPLAY_TRANSPORT,
      REPLAY_CONTROL,
      EXTRA,
    ]);

    for (const entry of registered) {
      expect(entry.rulesAtRegistration, entry.uuid).toEqual(rulesFor(entry.uuid));
    }
  });

  it("gives each instance exactly the rules that name its UUID", () => {
    for (const { uuid, handler } of registered) {
      for (const rule of handler.handedRules ?? []) {
        expect(rule.actionUuids, `${rule.id} on ${uuid}`).toContain(uuid);
      }
    }

    expect(ruleIds(registered.find((entry) => entry.uuid === REPLAY_TRANSPORT)?.handler.handedRules)).not.toEqual([]);
  });

  it("tells the legacy Camera Cycle registration from Camera Controls, though both are one class", () => {
    const legacy = registered.find((entry) => entry.uuid === CAMERA_CYCLE_LEGACY)!.handler;
    const current = registered.find((entry) => entry.uuid === CAMERA_CONTROLS)!.handler;

    expect(legacy).not.toBe(current);
    // The legacy action is deprecated as a whole: a rule with no setting.
    expect(legacy.handedRules?.some((rule) => rule.setting === undefined)).toBe(true);
    // Camera Controls is not deprecated as a whole: it gets its own list (empty
    // until #1806's moved modes add Mode rules), never the legacy action's.
    expect(current.handedRules).toBeDefined();
    expect(current.handedRules?.every((rule) => rule.setting !== undefined)).toBe(true);
    expect(ruleIds(current.handedRules)).toEqual(rulesFor(CAMERA_CONTROLS));
    expect(rulesFor(CAMERA_CYCLE_LEGACY)).not.toEqual(rulesFor(CAMERA_CONTROLS));
  });

  it("gives an action no rule names an empty list", () => {
    const replayControl = registered.find((entry) => entry.uuid === REPLAY_CONTROL)!.handler;
    const extra = registered.find((entry) => entry.uuid === EXTRA)!.handler;

    expect(replayControl.handedRules).toEqual([]);
    expect(extra.handedRules).toEqual([]);
  });
});

describe("registerActions: usage counting (#1814)", () => {
  afterAll(() => cleanupTempBinDirs());

  it("registers every handler as the usage counting wrapper around the focus wrapper, keyed by usageKeyOf over its UUID", async () => {
    resetRecorder();
    const { usageKeyOf } = await vi.importActual<typeof import("@iracedeck/usage-data")>("@iracedeck/usage-data");
    const recorder = { name: "recorder" };
    const counted: { wraps: unknown; descriptor: Record<string, unknown>; recorder: unknown }[] = [];
    const focused: { focusWraps: unknown }[] = [];
    implement("withSimState", (handler) => ({ stateWraps: handler }));
    implement("withHoldsEnded", (handler) => ({ holdsWraps: handler }));
    implement("withPressSounds", (handler) => ({ soundWraps: handler }));
    implement("withWindowFocus", (handler) => {
      const wrapper = { focusWraps: handler };
      focused.push(wrapper);

      return wrapper;
    });
    implement("usageKeyOf", (uuid) => usageKeyOf(uuid as string));
    implement("withUsageCounting", (handler, descriptor, usageRecorder) => {
      const wrapper = { wraps: handler, descriptor: descriptor as Record<string, unknown>, recorder: usageRecorder };
      counted.push(wrapper);

      return wrapper;
    });
    const { core, adapter } = createFakeCore(createFakeExtension([EXTRA]));
    const handlers: [string, unknown][] = [];
    adapter.registerAction = (uuid: string, handler: IDeckActionHandler) => {
      handlers.push([uuid, handler]);
    };

    registerActions(core, { native: {} } as unknown as Input, { recorder: recorder as never });

    expect(handlers.map(([uuid]) => uuid)).toEqual([
      CAMERA_CONTROLS,
      CAMERA_CYCLE_LEGACY,
      REPLAY_TRANSPORT,
      REPLAY_CONTROL,
      EXTRA,
    ]);
    expect(counted).toHaveLength(handlers.length);
    handlers.forEach(([uuid, handler], i) => {
      expect(handler, uuid).toBe(counted[i]);
      expect(counted[i].wraps, uuid).toBe(focused[i]);
      expect(counted[i].recorder, uuid).toBe(recorder);
      expect(counted[i].descriptor, uuid).toEqual({ key: usageKeyOf(uuid), ...fakeUsageDescriptor(uuid) });
    });
    expect(counted.map((wrapper) => wrapper.descriptor.key)).toEqual([
      "camera-focus",
      "camera-cycle",
      "replay-transport",
      "replay-control",
      "switch-profile",
    ]);
  });
});
