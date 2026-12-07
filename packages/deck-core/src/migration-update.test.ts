import { describe, expect, it, vi } from "vitest";

import { ContextSettings } from "./context-settings.js";
import { migrationUpdate, type SettingsMigration } from "./migration-update.js";
import type { IDeckActionContext, IDeckEvent } from "./types.js";

/** Renames a legacy `action` key to `mode`, as the action-to-mode migrations do. */
const actionToMode: SettingsMigration = (raw) => {
  const settings = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>) : {};

  if (settings.action === undefined) return { migrated: { ...settings }, changed: false };

  const { action, ...rest } = settings;

  return { migrated: { ...rest, mode: settings.mode ?? action }, changed: true };
};

describe("migrationUpdate (#1794)", () => {
  it("is null when the delivered payload is not eligible, even if the record is", () => {
    const migrate = vi.fn(actionToMode);
    const update = migrationUpdate({ mode: "a" }, migrate);

    expect(update).toBeNull();
    // Decided on the payload alone: the record is never consulted.
    expect(migrate).toHaveBeenCalledExactlyOnceWith({ mode: "a" });
  });

  it.each([
    ["an empty payload", {}],
    ["undefined", undefined],
  ])("is null for %s (a fresh key)", (_case, delivered) => {
    expect(migrationUpdate(delivered, actionToMode)).toBeNull();
  });

  it("applies the migration to the record it runs on, not to the payload", () => {
    const update = migrationUpdate({ action: "stale" }, actionToMode)!;

    expect(update({ action: "newer", car: 2 })).toEqual({ mode: "newer", car: 2 });
  });

  it("returns undefined once the record no longer needs it", () => {
    const update = migrationUpdate({ action: "a" }, actionToMode)!;

    expect(update({ mode: "a", car: 2 })).toBeUndefined();
  });

  it("through the real record: a PI change that already moved on writes nothing, and one that did not is migrated", async () => {
    const setSettings = vi.fn(async (_settings: Record<string, unknown>) => undefined);
    const action = { id: "ctx", setSettings } as unknown as IDeckActionContext;
    const event = (settings: Record<string, unknown>): IDeckEvent<Record<string, unknown>> => ({
      action,
      payload: { settings },
    });
    const record = new ContextSettings();
    const delivered = { action: "a" };
    const update = migrationUpdate(delivered, actionToMode)!;

    record.appear(event({ mode: "b" }));
    await expect(record.update(event(delivered), update)).resolves.toBe(false);
    expect(setSettings).not.toHaveBeenCalled();

    await record.receive(event({ action: "c", car: 1 }));
    await expect(record.update(event(delivered), update)).resolves.toBe(true);
    expect(setSettings).toHaveBeenCalledExactlyOnceWith({ mode: "c", car: 1 });
  });
});
