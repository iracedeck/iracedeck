import { describe, expect, it, vi } from "vitest";

import { tapTimes } from "./tap-times.js";

describe("tapTimes", () => {
  it("asks for every tap in the call, so a press right after it comes behind them all (#1911)", async () => {
    const asked: string[] = [];

    const turn = tapTimes(3, async () => void asked.push("turn"));
    asked.push("push");
    await turn;

    expect(asked).toEqual(["turn", "turn", "turn", "push"]);
  });

  it("resolves when the last tap has finished", async () => {
    const land: (() => void)[] = [];
    const isDone = vi.fn();

    void tapTimes(2, () => new Promise<void>((resolve) => land.push(resolve))).then(isDone);
    land[0]();
    await new Promise((resolve) => setImmediate(resolve));
    expect(isDone).not.toHaveBeenCalled();

    land[1]();
    await vi.waitFor(() => expect(isDone).toHaveBeenCalled());
  });
});
