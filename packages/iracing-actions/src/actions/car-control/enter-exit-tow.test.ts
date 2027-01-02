import type { SimState } from "@iracedeck/sim-contract";
import { simState } from "@iracedeck/sim-contract/testing";
import { describe, expect, it } from "vitest";

import { enterExitTowFace, enterExitTowLook, enterExitTowState } from "./enter-exit-tow.js";

const inCar = (isInPitStall: boolean, kind: SimState["session"]["kind"]): SimState =>
  simState({ car: { isDriverIn: true, isInPitStall }, session: { kind } });
const outOfCar = (session: Partial<SimState["session"]>): SimState => simState({ car: { isDriverIn: false }, session });

describe("what the key does", () => {
  it("gets into the car while the driver is out of it, or the sim says nothing", () => {
    expect(enterExitTowState(null)).toBe("enter-car");
    expect(enterExitTowState(simState())).toBe("enter-car");
    expect(enterExitTowState(outOfCar({ kind: "race" }))).toBe("enter-car");
  });

  it("gets out in the pit stall, whatever the session", () => {
    expect(enterExitTowState(inCar(true, "race"))).toBe("exit-car");
    expect(enterExitTowState(inCar(true, "practice"))).toBe("exit-car");
  });

  it("calls a tow in a race, and resets to the pits in any other session", () => {
    expect(enterExitTowState(inCar(false, "race"))).toBe("tow");

    for (const kind of ["test", "practice", "qualifying", "warmup", null] as const) {
      expect(enterExitTowState(inCar(false, kind))).toBe("reset-to-pits");
    }
  });
});

describe("what the key looks like (#632)", () => {
  it.each([
    [{ kind: "test" }, "TEST", "#0fa30f"],
    [{ kind: "practice" }, "PRACTICE", "#1f5fd6"],
    [{ kind: "qualifying" }, "QUALIFY", "#9013f5"],
    [{ kind: "race", hasStarted: false }, "GRID", "#0fa30f"],
    [{ kind: "race", hasStarted: null }, "GRID", "#0fa30f"],
    [{ kind: "race", hasStarted: true }, "RACE", "#0fa30f"],
    [{ kind: "warmup", hasStarted: true }, "RACE", "#0fa30f"],
    [{ kind: null }, "DRIVE", null],
  ] as const)("out of the car it shows the session %o as %s", (session, title, background) => {
    expect(enterExitTowFace(enterExitTowLook(outOfCar(session)))).toMatchObject({ title, background });
  });

  it("shows the plain wheel without a sim", () => {
    expect(enterExitTowFace(enterExitTowLook(null))).toMatchObject({ title: "DRIVE", background: null });
  });

  it("shows what a press does on red in the car", () => {
    expect(enterExitTowFace(enterExitTowLook(inCar(true, "race")))).toMatchObject({
      title: "EXIT",
      background: "#ff0000",
    });
    expect(enterExitTowFace(enterExitTowLook(inCar(false, "race")))).toMatchObject({
      title: "TOW",
      background: "#ff0000",
    });
    expect(enterExitTowFace(enterExitTowLook(inCar(false, "test")))).toMatchObject({
      title: "RESET",
      background: "#ff0000",
    });
  });
});
