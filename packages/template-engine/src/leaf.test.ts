import { describe, expect, it, vi } from "vitest";

import { formatScalarLeaf, walkingNamespace } from "./leaf.js";

describe("formatScalarLeaf", () => {
  it.each([
    [true, "Yes"],
    [false, "No"],
    [4, "4"],
    [0, "0"],
    [61.23456, "61.23"],
    ["165 kPa", "165 kPa"],
    ["", ""],
  ])("shows %j as %j and keeps the raw value", (value, display) => {
    expect(formatScalarLeaf(value)).toEqual({ display, raw: { found: true, value } });
  });

  it.each([[null], [undefined], [{ a: 1 }], [[1, 2]]])("has no leaf for %j", (value) => {
    expect(formatScalarLeaf(value)).toBeUndefined();
  });

  it("shows a bigint, which no expression can use", () => {
    expect(formatScalarLeaf(BigInt(5))).toEqual({ display: "5", raw: { found: false } });
  });
});

describe("walkingNamespace", () => {
  const root = { Speed: 61.23456, On: 1, Nested: { Deep: { Value: "x" }, List: [1], None: null }, List: [{ A: 1 }] };

  it("walks to a leaf at any depth", () => {
    const context = walkingNamespace(root);

    expect(context.display("Speed")).toBe("61.23");
    expect(context.raw("Speed")).toEqual({ found: true, value: 61.23456 });
    expect(context.display("Nested.Deep.Value")).toBe("x");
  });

  it.each([
    "Nope",
    "Nested",
    "Nested.Deep",
    "Nested.List",
    "List.0.A",
    "Nested.None",
    "Speed.x",
    "constructor",
    "__proto__",
    "",
  ])("has nothing at %j", (path) => {
    expect(walkingNamespace(root).display(path)).toBeUndefined();
    expect(walkingNamespace(root).raw(path)).toEqual({ found: false });
  });

  it("has nothing at all without a root", () => {
    expect(walkingNamespace(null).display("Speed")).toBeUndefined();
    expect(walkingNamespace(null).raw("Speed")).toEqual({ found: false });
  });

  it("has nothing over an array, as a path through one does", () => {
    expect(walkingNamespace([{ Speed: 1 }]).display("0.Speed")).toBeUndefined();
    expect(walkingNamespace([{ Speed: 1 }]).raw("0.Speed")).toEqual({ found: false });
  });

  it("hands its own leaf rule the leaf's key", () => {
    const formatLeaf = vi.fn((key: string, value: unknown) => ({
      display: `${key}=${String(value)}`,
      raw: { found: true, value: 1 },
    }));

    expect(walkingNamespace(root, { formatLeaf }).display("Nested.Deep.Value")).toBe("Value=x");
    expect(formatLeaf).toHaveBeenCalledExactlyOnceWith("Value", "x");
  });

  it("skips a key at the first segment and deeper", () => {
    const context = walkingNamespace(
      { CarIdxLap: 1, Lap: 2, Inner: { CarIdxLap: 3, Lap: 4 }, CarIdxAll: { Lap: 5 } },
      { skipKey: (key) => key.startsWith("CarIdx") },
    );

    expect(context.display("CarIdxLap")).toBeUndefined();
    expect(context.display("Inner.CarIdxLap")).toBeUndefined();
    expect(context.display("CarIdxAll.Lap")).toBeUndefined();
    expect(context.display("Lap")).toBe("2");
    expect(context.display("Inner.Lap")).toBe("4");
  });
});
