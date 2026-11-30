import { describe, expect, it } from "vitest";

import { createClientKeyHasher, createRateLimiter, RATE_LIMITS } from "./rate-limiter.js";
import { FakeClock, INSTALL_ID, REMOTE_ADDRESS } from "./test-fixtures.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;

describe("createRateLimiter", () => {
  it("states the limits of spec §8", () => {
    expect(RATE_LIMITS).toMatchObject({ perClientPerHour: 20, reportsPerInstallPerDay: 4, globalPerSecond: 50 });
  });

  it("starts a client's hour at its first request", () => {
    const clock = new FakeClock(Date.parse("2026-12-02T12:30:00Z"));
    const limiter = createRateLimiter({ clock, limits: { perClientPerHour: 2 } });

    expect(limiter.admitRequest("a")).toBe(true);
    clock.advance(40 * MINUTE);
    expect(limiter.admitRequest("a")).toBe(true);
    // 13:10: a clock-aligned hour would have reset at 13:00.
    expect(limiter.admitRequest("a")).toBe(false);
    clock.advance(20 * MINUTE);
    expect(limiter.admitRequest("a")).toBe(true);
  });

  it("aligns an install's day on the UTC day", () => {
    const clock = new FakeClock(Date.parse("2026-12-02T23:59:00Z"));
    const limiter = createRateLimiter({ clock, limits: { reportsPerInstallPerDay: 1 } });

    expect(limiter.admitInstallReport(INSTALL_ID)).toBe(true);
    expect(limiter.admitInstallReport(INSTALL_ID)).toBe(false);
    clock.advance(MINUTE);
    expect(limiter.admitInstallReport(INSTALL_ID)).toBe(true);
  });

  it("does not spend a client's allowance on a request the global limit refused", () => {
    const clock = new FakeClock();
    const limiter = createRateLimiter({ clock, limits: { globalPerSecond: 1, perClientPerHour: 1 } });

    expect(limiter.admitRequest("a")).toBe(true);
    expect(limiter.admitRequest("b")).toBe(false);
    clock.advance(1000);
    expect(limiter.admitRequest("b")).toBe(true);
  });

  it("forgets expired windows, so a key is held no longer than its hour", () => {
    const clock = new FakeClock();
    const limiter = createRateLimiter({ clock, limits: { globalPerSecond: 1000 } });

    for (let i = 0; i < 100; i += 1) limiter.admitRequest(`key-${i}`);

    limiter.admitInstallReport(INSTALL_ID);
    expect(limiter.tracked()).toEqual({ clients: 100, installs: 1 });

    clock.advance(25 * HOUR);
    limiter.admitRequest("fresh");
    limiter.admitInstallReport("another-install");

    expect(limiter.tracked()).toEqual({ clients: 1, installs: 1 });
  });

  it("refuses a new key when the map is full of live windows (fails closed), and admits once they expire", () => {
    const clock = new FakeClock();
    const limiter = createRateLimiter({ clock, limits: { maxTrackedKeys: 3, globalPerSecond: 1000 } });

    for (const key of ["a", "b", "c"]) expect(limiter.admitRequest(key)).toBe(true);

    expect(limiter.admitRequest("d")).toBe(false);
    // A key already held is still counted.
    expect(limiter.admitRequest("a")).toBe(true);

    clock.advance(HOUR);

    expect(limiter.admitRequest("d")).toBe(true);
    expect(limiter.tracked().clients).toBe(1);
  });
});

describe("createClientKeyHasher", () => {
  it("is stable within an instance and never contains the address", () => {
    const hash = createClientKeyHasher();

    expect(hash(REMOTE_ADDRESS)).toBe(hash(REMOTE_ADDRESS));
    expect(hash(REMOTE_ADDRESS)).toMatch(/^[0-9a-f]{64}$/);
    expect(hash(REMOTE_ADDRESS)).not.toContain(REMOTE_ADDRESS);
    expect(hash(REMOTE_ADDRESS)).not.toBe(hash("198.51.100.9"));
  });

  it("differs between instances, whose salts are random", () => {
    expect(createClientKeyHasher()(REMOTE_ADDRESS)).not.toBe(createClientKeyHasher()(REMOTE_ADDRESS));
  });

  it("is not the unsalted hash of the address", async () => {
    const { createHash } = await import("node:crypto");
    const unsalted = createHash("sha256").update(REMOTE_ADDRESS).digest("hex");

    expect(createClientKeyHasher()(REMOTE_ADDRESS)).not.toBe(unsalted);
    // Positive control: with an empty salt it is exactly that hash.
    expect(createClientKeyHasher(new Uint8Array(0))(REMOTE_ADDRESS)).toBe(unsalted);
  });

  it("keeps its own copy of the salt", () => {
    const salt = new Uint8Array(32).fill(1);
    const hash = createClientKeyHasher(salt);
    const before = hash(REMOTE_ADDRESS);

    salt.fill(2);

    expect(hash(REMOTE_ADDRESS)).toBe(before);
  });
});
