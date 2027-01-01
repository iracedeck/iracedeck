import { type SimState, STATE_FIELDS, type StateFieldPath } from "@iracedeck/sim-contract";
import { createFakeStateSource, simState } from "@iracedeck/sim-contract/testing";
import { resolveTemplate } from "@iracedeck/template-engine";
import { afterEach, describe, expect, it } from "vitest";

import { _resetSimConnection } from "./sim-connection.js";
import { _resetSimState, initializeSimState } from "./sim-state.js";
import { getTemplateContext } from "./template-context.js";

const source = createFakeStateSource();

/** `text` as a title, a chat message or a race admin message gets it. */
function resolve(text: string, state: SimState | null): string {
  source.set(state);

  return resolveTemplate(text, getTemplateContext());
}

/** A state in which every single value of the catalog has one, `unitSystem` as given. */
function fullState(unitSystem: "metric" | "imperial"): SimState {
  const groups: Record<string, Record<string, unknown>> = {};

  for (const [path, field] of Object.entries(STATE_FIELDS)) {
    const [group, name] = path.split(".") as [string, string];

    (groups[group] ??= {})[name] = field.kind === "flag" ? true : field.kind === "choice" ? field.choices[0] : 2;
  }

  groups.display = { ...groups.display, unitSystem };

  return simState(groups as never);
}

describe("the ird template variables", () => {
  initializeSimState(source);

  afterEach(() => _resetSimConnection());

  it.each(["metric", "imperial"] as const)("has a text and a value for every field of the catalog, %s", (units) => {
    for (const path of Object.keys(STATE_FIELDS) as StateFieldPath[]) {
      expect(resolve(`{{ird.${path}}}`, fullState(units)), path).not.toBe("");
      expect(resolve(`{{= empty(ird.${path}) ? "empty" : "there" }}`, fullState(units)), path).toBe("there");
    }
  });

  it("writes every choice of the catalog as words, and compares it as the catalog writes it", () => {
    const shown: Record<string, string[]> = {};

    for (const [path, field] of Object.entries(STATE_FIELDS)) {
      if (field.kind !== "choice") continue;

      const [group, name] = path.split(".") as [string, string];

      shown[path] = field.choices.map((choice) => {
        const state = simState({ [group]: { [name]: choice } } as never);

        expect(resolve(`{{= ird.${path} == "${choice}" }}`, state), `${path} ${choice}`).toBe("Yes");

        return resolve(`{{ird.${path}}}`, state);
      });
    }

    expect(shown).toMatchInlineSnapshot(`
      {
        "car.drs": [
          "Unavailable",
          "Next zone",
          "Ready",
          "Active",
        ],
        "car.engine": [
          "Stopped",
          "Cranking",
          "Running",
        ],
        "display.unitSystem": [
          "Metric",
          "Imperial",
        ],
        "pit.tireChangeGranularity": [
          "Corner",
          "Side",
          "All",
        ],
        "session.endsOn": [
          "Laps",
          "Time",
        ],
        "session.flag": [
          "Red",
          "Black",
          "Repair",
          "Yellow",
          "Blue",
          "White",
          "Checkered",
          "Green",
        ],
        "session.kind": [
          "Test",
          "Practice",
          "Qualifying",
          "Warmup",
          "Race",
        ],
        "session.trackWetness": [
          "Dry",
          "Mostly dry",
          "Very lightly wet",
          "Lightly wet",
          "Moderately wet",
          "Very wet",
          "Extremely wet",
        ],
      }
    `);
  });

  it("matches a name in any case, in a placeholder and in an expression", () => {
    const state = simState({ race: { positionClass: 3 } });

    expect(resolve("{{IRD.Race.positionclass}} {{= Ird.RACE.PositionClass + 1 }}", state)).toBe("3 4");
  });

  it("shows a placeholder in the driver's units and gives an expression the fixed ones", () => {
    const text = "{{ird.car.speed}} {{= round(ird.car.speed, 0) }}";

    expect(resolve(text, simState({ car: { speed: 50 }, display: { unitSystem: "metric" } }))).toBe("180 50");
    expect(resolve(text, simState({ car: { speed: 50 }, display: { unitSystem: "imperial" } }))).toBe("112 50");
    expect(resolve(text, simState({ car: { speed: 50 } }))).toBe("180 50");
  });

  it("is blank for a value that is not available, and with no sim", () => {
    const text = '[{{ird.fuel.level}}] {{= empty(ird.fuel.level) ? "none" : "some" }}';

    expect(resolve(text, simState())).toBe("[] none");
    expect(resolve(text, null)).toBe("[] none");
  });

  it("has no name for a list, an object, a group or anything the catalog lacks", () => {
    const state = fullState("metric");

    for (const path of ["fuel.laps", "race.gapAhead", "race", "race.", "constructor.name", "race.nope"]) {
      expect(resolve(`[{{ird.${path}}}]`, state), path).toBe("[]");
    }
  });

  it("goes with the state", () => {
    _resetSimState();

    expect(resolve("[{{ird.race.positionClass}}]", simState({ race: { positionClass: 3 } }))).toBe("[]");
  });
});
