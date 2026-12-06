import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  INLINED_DEPENDENCIES,
  isExternal,
  packageOf,
  RUNTIME_DEPENDENCIES,
  runtimeManifest,
  runtimeManifestPlugin,
} from "./runtime-manifest.mjs";

const PACKAGE_DIR = join(import.meta.dirname, "..", "..");
const ownManifest = JSON.parse(readFileSync(join(PACKAGE_DIR, "package.json"), "utf8")) as {
  dependencies: Record<string, string>;
};

describe("the deploy package.json", () => {
  it("lists exactly the runtime dependencies, at the versions this package declares", () => {
    const manifest = runtimeManifest(ownManifest);

    expect(manifest).toEqual({
      name: "iracedeck-usage-function",
      private: true,
      type: "module",
      main: "index.js",
      engines: { node: "24" },
      dependencies: Object.fromEntries(RUNTIME_DEPENDENCIES.map((name) => [name, ownManifest.dependencies[name]])),
    });
    expect(Object.keys(manifest.dependencies)).toEqual([
      "@google-cloud/bigquery-storage",
      "firebase-admin",
      "firebase-functions",
    ]);
  });

  it("accounts for every dependency of the package: inlined or listed", () => {
    expect(Object.keys(ownManifest.dependencies).sort()).toEqual(
      [...RUNTIME_DEPENDENCIES, ...INLINED_DEPENDENCIES].sort(),
    );
  });

  it("refuses a runtime dependency the package does not declare", () => {
    const { "firebase-admin": _, ...rest } = ownManifest.dependencies;

    expect(() => runtimeManifest({ dependencies: rest })).toThrow(/firebase-admin is not in/);
  });

  it("refuses a range", () => {
    expect(() =>
      runtimeManifest({ dependencies: { ...ownManifest.dependencies, "firebase-functions": "^7.4.0" } }),
    ).toThrow(/not an exact version/);
  });

  it("refuses a dependency that is neither inlined nor listed", () => {
    expect(() => runtimeManifest({ dependencies: { ...ownManifest.dependencies, express: "5.0.0" } })).toThrow(
      /express is neither inlined nor a runtime dependency/,
    );
  });
});

describe("isExternal", () => {
  it.each([
    "firebase-functions/v2/https",
    "firebase-functions/params",
    "firebase-functions",
    "@google-cloud/bigquery-storage",
    "node:crypto",
    "http",
  ])("leaves %s out of the bundle", (id) => {
    expect(isExternal(id)).toBe(true);
  });

  it.each(["zod", "zod/v4/core", "@iracedeck/usage-report", "firebase-functions-extra", "./handler.js"])(
    "bundles %s",
    (id) => {
      expect(isExternal(id)).toBe(false);
    },
  );
});

describe("packageOf", () => {
  it("drops the subpath", () => {
    expect(packageOf("firebase-functions/v2/https")).toBe("firebase-functions");
    expect(packageOf("@google-cloud/bigquery-storage/build/x")).toBe("@google-cloud/bigquery-storage");
  });
});

describe("runtimeManifestPlugin", () => {
  type Bundle = Record<string, { type: "chunk"; imports: string[] } | { type: "asset" }>;

  function run(bundle: Bundle) {
    const emitted: Array<{ fileName: string; source: string }> = [];
    const errors: string[] = [];
    const plugin = runtimeManifestPlugin({ manifest: ownManifest });
    const context = {
      emitFile: (file: { fileName: string; source: string }) => emitted.push(file),
      error: (message: string) => {
        errors.push(message);
        throw new Error(message);
      },
    };
    const generateBundle = plugin.generateBundle as unknown as (
      this: typeof context,
      options: unknown,
      bundle: Bundle,
    ) => void;

    try {
      generateBundle.call(context, {}, bundle);
    } catch {
      // recorded in errors
    }

    return { emitted, errors };
  }

  it("emits package.json beside a bundle that imports only listed packages and built-ins", () => {
    const { emitted, errors } = run({
      "index.js": { type: "chunk", imports: ["firebase-functions/v2/https", "node:crypto", "firebase-admin/app"] },
    });

    expect(errors).toEqual([]);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].fileName).toBe("package.json");
    expect(JSON.parse(emitted[0].source)).toEqual(runtimeManifest(ownManifest));
  });

  it("refuses a bundle that imports an unlisted package", () => {
    const { emitted, errors } = run({ "index.js": { type: "chunk", imports: ["express"] } });

    expect(errors).toEqual([expect.stringContaining("imports express")]);
    expect(emitted).toEqual([]);
  });
});
