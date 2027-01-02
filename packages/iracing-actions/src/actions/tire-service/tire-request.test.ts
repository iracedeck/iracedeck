import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it } from "vitest";

import {
  areAllTiresOn,
  areLeftTiresOn,
  areRightTiresOn,
  buildTireToggleMacro,
  coerceTireRequest,
  doCurrentTiresMatch,
  requestedTires,
} from "./tire-request.js";
import { TireServiceSettings } from "./tire-service-settings.js";

describe("areAllTiresOn", () => {
  it("should return true when all four tires are selected", () => {
    expect(areAllTiresOn({ tires: ["lf", "rf", "lr", "rr"] })).toBe(true);
  });

  it("should return false when any tire is missing", () => {
    expect(areAllTiresOn({ tires: ["lf", "rf", "lr"] })).toBe(false);
    expect(areAllTiresOn({ tires: ["rf", "lr", "rr"] })).toBe(false);
  });

  it("should return false when no tires are selected", () => {
    expect(areAllTiresOn({ tires: [] })).toBe(false);
  });

  it("should return false for duplicate entries that reach length 4", () => {
    expect(areAllTiresOn({ tires: ["lf", "lf", "lf", "lf"] as any })).toBe(false);
  });
});

describe("areLeftTiresOn", () => {
  it("should return true when exactly LF and LR are selected", () => {
    expect(areLeftTiresOn({ tires: ["lf", "lr"] })).toBe(true);
  });

  it("should return false when right-side tires are also selected", () => {
    expect(areLeftTiresOn({ tires: ["lf", "rf", "lr"] })).toBe(false);
    expect(areLeftTiresOn({ tires: ["lf", "lr", "rr"] })).toBe(false);
  });

  it("should return false when all tires are selected", () => {
    expect(areLeftTiresOn({ tires: ["lf", "rf", "lr", "rr"] })).toBe(false);
  });

  it("should return false when only one left tire is selected", () => {
    expect(areLeftTiresOn({ tires: ["lf"] })).toBe(false);
    expect(areLeftTiresOn({ tires: ["lr"] })).toBe(false);
  });

  it("should return false for duplicate entries", () => {
    expect(areLeftTiresOn({ tires: ["lf", "lf"] as any })).toBe(false);
    expect(areLeftTiresOn({ tires: ["lr", "lr"] as any })).toBe(false);
  });
});

describe("areRightTiresOn", () => {
  it("should return true when exactly RF and RR are selected", () => {
    expect(areRightTiresOn({ tires: ["rf", "rr"] })).toBe(true);
  });

  it("should return false when left-side tires are also selected", () => {
    expect(areRightTiresOn({ tires: ["lf", "rf", "rr"] })).toBe(false);
    expect(areRightTiresOn({ tires: ["rf", "lr", "rr"] })).toBe(false);
  });

  it("should return false when all tires are selected", () => {
    expect(areRightTiresOn({ tires: ["lf", "rf", "lr", "rr"] })).toBe(false);
  });

  it("should return false when only one right tire is selected", () => {
    expect(areRightTiresOn({ tires: ["rf"] })).toBe(false);
    expect(areRightTiresOn({ tires: ["rr"] })).toBe(false);
  });

  it("should return false for duplicate entries", () => {
    expect(areRightTiresOn({ tires: ["rf", "rf"] as any })).toBe(false);
    expect(areRightTiresOn({ tires: ["rr", "rr"] as any })).toBe(false);
  });
});

describe("buildTireToggleMacro", () => {
  it("should use shorthand #!t for all tires", () => {
    expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lf", "rf", "lr", "rr"] } as any)).toBe("#!t");
  });

  it("should use shorthand #!l for left side only", () => {
    expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lf", "lr"] } as any)).toBe("#!l");
  });

  it("should use shorthand #!r for right side only", () => {
    expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["rf", "rr"] } as any)).toBe("#!r");
  });

  it("should use per-tire macro for front tires only", () => {
    expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lf", "rf"] } as any)).toBe("#!lf !rf");
  });

  it("should use per-tire macro for rear tires only", () => {
    expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lr", "rr"] } as any)).toBe("#!lr !rr");
  });

  it("should use per-tire macro for diagonal tires", () => {
    expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["lf", "rr"] } as any)).toBe("#!lf !rr");
  });

  it("should build macro for single tire", () => {
    expect(buildTireToggleMacro({ mode: "toggle-tires", tires: ["rr"] } as any)).toBe("#!rr");
  });

  it("should return null when no tires configured", () => {
    expect(buildTireToggleMacro({ mode: "toggle-tires", tires: [] } as any)).toBeNull();
  });
});

describe("coerceTireRequest", () => {
  const ALL = ["lf", "rf", "lr", "rr"] as const;
  const singles = [["lf"], ["rf"], ["lr"], ["rr"]] as const;

  it.each([null, "corner"] as const)("leaves every set unchanged at %s granularity", (g) => {
    for (const set of [[], ["lf"], ["rr"], ["lf", "rf"], ["lf", "rr"], ["lf", "rf", "lr"], [...ALL]] as const) {
      expect(coerceTireRequest([...set], g)).toEqual([...set]);
    }
  });

  it("keeps the requested order at corner granularity", () => {
    expect(coerceTireRequest(["rr", "lf"], "corner")).toEqual(["rr", "lf"]);
  });

  it("expands a single corner to its side pair on per-side cars", () => {
    expect(coerceTireRequest(["lf"], "side")).toEqual(["lf", "lr"]);
    expect(coerceTireRequest(["lr"], "side")).toEqual(["lf", "lr"]);
    expect(coerceTireRequest(["rf"], "side")).toEqual(["rf", "rr"]);
    expect(coerceTireRequest(["rr"], "side")).toEqual(["rf", "rr"]);
  });

  it("expands corners on both sides to all four on per-side cars", () => {
    expect(coerceTireRequest(["lf", "rf"], "side")).toEqual([...ALL]);
    expect(coerceTireRequest(["lf", "rr"], "side")).toEqual([...ALL]);
    expect(coerceTireRequest(["lr", "rr"], "side")).toEqual([...ALL]);
  });

  it("keeps an already-whole side on per-side cars", () => {
    expect(coerceTireRequest(["lf", "lr"], "side")).toEqual(["lf", "lr"]);
    expect(coerceTireRequest(["rr", "rf"], "side")).toEqual(["rf", "rr"]);
  });

  it("expands any non-empty set to all four on all-four cars", () => {
    for (const set of [...singles, ["lf", "lr"], ["rf", "rr"], ["lf", "rr"], ["lf", "rf", "lr"], [...ALL]] as const) {
      expect(coerceTireRequest([...set], "all")).toEqual([...ALL]);
    }
  });

  it("keeps an empty set empty at every granularity", () => {
    for (const g of [null, "corner", "side", "all"] as const) {
      expect(coerceTireRequest([], g)).toEqual([]);
    }
  });

  it("only ever yields shorthand macros on coarse cars", () => {
    for (const g of ["side", "all"] as const) {
      for (const set of [...singles, ["lf", "rf"], ["lf", "rr"], ["lr", "rr"], ["lf", "rf", "lr"]] as const) {
        const tires = coerceTireRequest([...set], g);
        expect(["#!t", "#!l", "#!r"]).toContain(
          buildTireToggleMacro(TireServiceSettings.parse({ mode: "toggle-tires", tires })),
        );
      }
    }
  });
});

describe("doCurrentTiresMatch", () => {
  it("should return true when all tires configured and all on", () => {
    expect(doCurrentTiresMatch({ tires: ["lf", "rf", "lr", "rr"] }, { lf: true, rf: true, lr: true, rr: true })).toBe(
      true,
    );
  });

  it("should return true when right side configured and right side on", () => {
    expect(doCurrentTiresMatch({ tires: ["rf", "rr"] }, { lf: false, rf: true, lr: false, rr: true })).toBe(true);
  });

  it("should return true when left side configured and left side on", () => {
    expect(doCurrentTiresMatch({ tires: ["lf", "lr"] }, { lf: true, rf: false, lr: true, rr: false })).toBe(true);
  });

  it("should return false when all tires on but only right side configured", () => {
    expect(doCurrentTiresMatch({ tires: ["rf", "rr"] }, { lf: true, rf: true, lr: true, rr: true })).toBe(false);
  });

  it("should return false when no tires on but tires configured", () => {
    expect(
      doCurrentTiresMatch({ tires: ["lf", "rf", "lr", "rr"] }, { lf: false, rf: false, lr: false, rr: false }),
    ).toBe(false);
  });

  it("should return true when no tires configured and no tires on", () => {
    expect(doCurrentTiresMatch({ tires: [] }, { lf: false, rf: false, lr: false, rr: false })).toBe(true);
  });

  it("should return false when left side on but right side configured", () => {
    expect(doCurrentTiresMatch({ tires: ["rf", "rr"] }, { lf: true, rf: false, lr: true, rr: false })).toBe(false);
  });

  it("matches a coerced all-four set against all four checked (all-of reading)", () => {
    const tires = coerceTireRequest(["lf"], "all");
    expect(doCurrentTiresMatch({ tires }, { lf: true, rf: true, lr: true, rr: true })).toBe(true);
    expect(doCurrentTiresMatch({ tires }, { lf: true, rf: true, lr: true, rr: false })).toBe(false);
  });

  it("matches a coerced side set against that side checked", () => {
    const tires = coerceTireRequest(["rr"], "side");
    expect(doCurrentTiresMatch({ tires }, { lf: false, rf: true, lr: false, rr: true })).toBe(true);
  });
});

describe("requestedTires", () => {
  it("reads one the sim doesn't say as not asked for", () => {
    const { pit } = simState({ pit: { leftFrontTireRequested: true, rightRearTireRequested: false } });

    expect(requestedTires(pit)).toEqual({ lf: true, rf: false, lr: false, rr: false });
    expect(requestedTires(undefined)).toEqual({ lf: false, rf: false, lr: false, rr: false });
  });
});
