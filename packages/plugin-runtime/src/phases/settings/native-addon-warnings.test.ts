import type { PiWarning } from "@iracedeck/app-constants";
import { silentLogger } from "@iracedeck/logger";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { NativeAddonStatuses, NativeLoadCauses } from "../../native-addons.js";
import type { NativeLoadDiagnosis } from "../../native-load-cause.js";
import { createFakeSim } from "../../test-support/fake-product.js";
import { callLog, implement, resetRecorder } from "../../test-support/recorder.js";
import { createNativeAddonWarnings } from "./native-addon-warnings.js";

vi.mock("@iracedeck/settings", async (io) => (await import("../../test-support/module-mocks.js")).recordedModule(io));

const SIM = createFakeSim().native;

const FAILED: NativeAddonStatuses = {
  sim: { kind: "load-failed", error: "An Application Control policy has blocked this file." },
  audio: { kind: "native" },
  rasterizer: { kind: "load-failed", error: "quarantined" },
};

/** A diagnosis the test settles by hand. */
function pendingDiagnosis(): { diagnosis: NativeLoadDiagnosis; settle: (causes: NativeLoadCauses) => Promise<void> } {
  let causes: NativeLoadCauses | undefined;
  let resolve: (value: NativeLoadCauses) => void = () => undefined;
  const settled = new Promise<NativeLoadCauses>((r) => {
    resolve = r;
  });

  return {
    diagnosis: {
      textCauses: {},
      get causes() {
        return causes;
      },
      settled,
    },
    settle: async (value) => {
      causes = value;
      resolve(value);
      // Past the settle and the handler chained on it.
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

describe("createNativeAddonWarnings (#1373, #1694)", () => {
  beforeEach(() => resetRecorder());

  it("has no banners while the diagnosis is out, then the cause-worded ones", async () => {
    const { diagnosis, settle } = pendingDiagnosis();
    const warnings = createNativeAddonWarnings({
      wording: { sim: SIM, hasRaceEngineer: true },
      statuses: FAILED,
      diagnosis,
      createLogger: () => silentLogger,
    });

    expect(warnings.current()).toEqual([]);

    await settle({ sim: "application-control", rasterizer: "other" });

    // The rasterizer's `other` cause raises none; the sim's is the application-control text.
    expect(warnings.current().map((w) => w.id)).toEqual(["native-addon-fakesim"]);
    expect(warnings.current()[0].message).toMatch(/^Windows blocked iRaceDeck's Fake Sim component/);
  });

  it("builds nothing and writes nothing when constructed", () => {
    createNativeAddonWarnings({
      wording: { sim: SIM, hasRaceEngineer: true },
      statuses: FAILED,
      diagnosis: pendingDiagnosis().diagnosis,
      createLogger: () => silentLogger,
    });

    expect(callLog).toEqual([]);
  });

  it("sets each banner once the diagnosis settles, not before", async () => {
    const banners: unknown[][] = [];
    const scopes: unknown[] = [];
    implement("reconcileWarnings", (scope, warnings) => {
      scopes.push(scope);

      for (const w of warnings as PiWarning[]) banners.push([w.id, w.level]);
    });
    const { diagnosis, settle } = pendingDiagnosis();

    createNativeAddonWarnings({
      wording: { sim: SIM, hasRaceEngineer: true },
      statuses: FAILED,
      diagnosis,
      createLogger: () => silentLogger,
    }).setOnSettle();
    await new Promise((r) => setTimeout(r, 0));
    expect(banners).toEqual([]);

    await settle({ sim: "application-control", rasterizer: "application-control" });

    expect(banners).toEqual([
      ["native-addon-fakesim", "error"],
      ["native-addon-rasterizer", "error"],
    ]);
    // One write for both, scoped to the ids raised: the audio id is not in it, so it is never cleared.
    expect(scopes).toEqual([["native-addon-fakesim", "native-addon-rasterizer"]]);
  });

  it("sets nothing on a healthy start", async () => {
    const { diagnosis, settle } = pendingDiagnosis();

    createNativeAddonWarnings({
      wording: { sim: SIM, hasRaceEngineer: true },
      statuses: { sim: { kind: "native" }, audio: { kind: "native" }, rasterizer: { kind: "disabled" } },
      diagnosis,
      createLogger: () => silentLogger,
    }).setOnSettle();
    await settle({});

    expect(callLog).not.toContain("reconcileWarnings");
  });

  it("logs a failed write instead of throwing it, and makes the logger only then", async () => {
    implement("reconcileWarnings", () => {
      throw new Error("store broke");
    });
    const errors: string[] = [];
    let loggers = 0;
    const { diagnosis, settle } = pendingDiagnosis();

    createNativeAddonWarnings({
      wording: { sim: SIM, hasRaceEngineer: true },
      statuses: FAILED,
      diagnosis,
      createLogger: () => {
        loggers += 1;

        return { ...silentLogger, error: (message: string) => errors.push(message) };
      },
    }).setOnSettle();
    expect(loggers).toBe(0);

    await settle({ sim: "other" });

    expect(loggers).toBe(1);
    expect(errors).toEqual(["Could not raise the native components' banners: Error: store broke"]);
  });
});
