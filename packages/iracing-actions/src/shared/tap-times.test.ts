import { describe, expect, it, vi } from "vitest";

import { tapTimes } from "./tap-times.js";

describe("tapTimes", () => {
  it("asks for every tap in the call, so a press right after it comes behind them all (#1911)", async () => {
    const asked: string[] = [];

    const turn = tapTimes(3, async () => asked.push("turn") > 0);
    asked.push("push");
    await turn;

    expect(asked).toEqual(["turn", "turn", "turn", "push"]);
  });

  it("resolves when the last tap has finished", async () => {
    const land: ((went: boolean) => void)[] = [];
    const isDone = vi.fn();

    void tapTimes(2, () => new Promise<boolean>((resolve) => land.push(resolve))).then(isDone);
    land[0](true);
    await new Promise((resolve) => setImmediate(resolve));
    expect(isDone).not.toHaveBeenCalled();

    land[1](true);
    await vi.waitFor(() => expect(isDone).toHaveBeenCalled());
  });

  it.each([
    [[false, true], true],
    [[false, false], false],
  ])("answers whether any of %j went out: %s", async (results, went) => {
    await expect(tapTimes(results.length, async () => results.shift() === true)).resolves.toBe(went);
  });
});
