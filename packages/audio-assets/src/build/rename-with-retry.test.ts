import { describe, expect, it, vi } from "vitest";

import { RENAME_RETRY_DELAYS_MS, renameWithRetry } from "./rename-with-retry.mjs";

const failure = (code: string) => Object.assign(new Error(code), { code });

describe("renameWithRetry (#2088)", () => {
  it.each(["EPERM", "EACCES", "EBUSY"])("tries again after %s, and stops once it works", async (code) => {
    const wait = vi.fn<(ms: number) => Promise<void>>(async () => {});
    const rename = vi.fn<(from: string, to: string) => void>();
    rename.mockImplementationOnce(() => {
      throw failure(code);
    });

    await renameWithRetry("a.tmp", "a.mp3", { rename, wait });

    expect(rename.mock.calls).toEqual([
      ["a.tmp", "a.mp3"],
      ["a.tmp", "a.mp3"],
    ]);
    expect(wait.mock.calls).toEqual([[RENAME_RETRY_DELAYS_MS[0]]]);
  });

  it("throws the last error when the file stays busy", async () => {
    const rename = vi.fn<(from: string, to: string) => void>(() => {
      throw failure("EPERM");
    });

    await expect(renameWithRetry("a", "b", { rename, wait: async () => {} })).rejects.toThrow("EPERM");
    expect(rename).toHaveBeenCalledTimes(RENAME_RETRY_DELAYS_MS.length + 1);
  });

  it("does not repeat any other failure", async () => {
    const rename = vi.fn<(from: string, to: string) => void>(() => {
      throw failure("ENOENT");
    });

    await expect(renameWithRetry("a", "b", { rename, wait: async () => {} })).rejects.toThrow("ENOENT");
    expect(rename).toHaveBeenCalledTimes(1);
  });
});
