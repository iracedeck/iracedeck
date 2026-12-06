import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { FUNCTION_ID, FUNCTION_OPTIONS, INTAKE_PARAM, intakeOf } from "./function-options.js";

describe("the function's options (spec §8)", () => {
  it("runs in europe-west1 with at most two instances, none kept warm, 256 MiB and a 10 s timeout", () => {
    expect(FUNCTION_OPTIONS).toMatchObject({
      region: "europe-west1",
      maxInstances: 2,
      minInstances: 0,
      memory: "256MiB",
      timeoutSeconds: 10,
    });
  });

  it("is deployed as `usage`, under the USAGE_INTAKE parameter defaulting to open", () => {
    expect(FUNCTION_ID).toBe("usage");
    expect(INTAKE_PARAM).toEqual({ name: "USAGE_INTAKE", default: "open" });
  });

  it("is exported under its id and built from these options", () => {
    const index = readFileSync(join(import.meta.dirname, "index.ts"), "utf8");
    const fn = readFileSync(join(import.meta.dirname, "function.ts"), "utf8");

    expect(index).toMatch(new RegExp(`export \\{ ${FUNCTION_ID} \\} from "\\./function\\.js"`));
    expect(fn).toMatch(new RegExp(`export const ${FUNCTION_ID} = onRequest\\(\\{ \\.\\.\\.FUNCTION_OPTIONS \\}`));
    expect(fn).toMatch(/defineString\(INTAKE_PARAM\.name/);
  });
});

describe("intakeOf", () => {
  it("reads open as open and anything else as stop (fails closed)", () => {
    expect(intakeOf("open")).toBe("open");
    expect(intakeOf(" open\n")).toBe("open");
    expect(intakeOf("stop")).toBe("stop");
    expect(intakeOf("opne")).toBe("stop");
    expect(intakeOf("")).toBe("stop");
  });
});
