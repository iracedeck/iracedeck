import { describe, expect, it } from "vitest";

import { CAR_CYCLE_BINDING_KEY_LIST, CAR_CYCLE_BINDING_KEYS, carCycleBindingKey } from "./car-cycle-bindings.js";

describe("car-cycle-bindings (#1277)", () => {
  it("keeps the persisted global setting keys", () => {
    // Stored user settings: renaming either would silently drop a user's binding.
    expect(CAR_CYCLE_BINDING_KEYS.next).toBe("replayControlNextCar");
    expect(CAR_CYCLE_BINDING_KEYS.previous).toBe("replayControlPrevCar");
    expect(CAR_CYCLE_BINDING_KEY_LIST).toEqual(["replayControlNextCar", "replayControlPrevCar"]);
  });

  it("maps next to Next Car and previous to Previous Car", () => {
    expect(carCycleBindingKey("next")).toBe("replayControlNextCar");
    expect(carCycleBindingKey("previous")).toBe("replayControlPrevCar");
  });
});
