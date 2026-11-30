/**
 * The deploy bundle's `package.json` (spec §2): `dist/` is what `firebase
 * deploy` uploads, and Cloud Build runs `npm install` against this file. npm
 * cannot resolve a workspace package, so `@iracedeck/usage-report` and `zod`
 * are inlined into the bundle; the Google packages stay external and are
 * listed here at the exact versions this package declares, the plugins'
 * runtime `bin/package.json` pattern (`scripts/lib/runtime-deps.mjs`), kept
 * inside the package so its build reads nothing outside it.
 *
 * Every case that would ship a guess THROWS: a runtime dependency the package
 * does not declare or declares as a range, a third-party dependency that is
 * neither inlined nor listed, and (in the Rollup plugin) a bundle importing a
 * package outside the list.
 */
import { builtinModules } from "node:module";

/**
 * What Cloud Build installs: the two packages the code imports and
 * `firebase-admin`, a required peer of `firebase-functions` that it loads at
 * start; listed so npm installs the tested version rather than the newest the
 * peer range allows.
 */
export const RUNTIME_DEPENDENCIES = Object.freeze([
  "@google-cloud/bigquery-storage",
  "firebase-admin",
  "firebase-functions",
]);

/** What the bundle inlines: the wire contract and its one dependency. */
export const INLINED_DEPENDENCIES = Object.freeze(["@iracedeck/usage-report", "zod"]);

/** The Cloud Run functions runtime, read by `firebase deploy` from `engines.node` (`nodejs24`). */
export const NODE_ENGINE = "24";

/** The bundle's entry, relative to `dist/`. */
export const ENTRY_FILE = "index.js";

const EXACT_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const BUILTINS = new Set(builtinModules);

/** Whether `id` is a Node built-in (`node:crypto`, `http`). */
export function isBuiltin(id) {
  return id.startsWith("node:") || BUILTINS.has(id);
}

/** Whether `id` is a runtime dependency or one of its subpaths (`firebase-functions/v2/https`). */
export function isRuntimeDependency(id) {
  return RUNTIME_DEPENDENCIES.some((name) => id === name || id.startsWith(`${name}/`));
}

/** Rollup's `external`: Node built-ins and the runtime dependencies; everything else is bundled. */
export function isExternal(id) {
  return isBuiltin(id) || isRuntimeDependency(id);
}

/**
 * The deploy `package.json`, from this package's own manifest.
 *
 * @param {{ dependencies?: Record<string, string> }} manifest This package's `package.json`.
 * @returns {{ name: string, private: true, type: "module", main: string, engines: { node: string }, dependencies: Record<string, string> }}
 */
export function runtimeManifest(manifest) {
  const declared = manifest.dependencies ?? {};
  const dependencies = {};

  for (const name of RUNTIME_DEPENDENCIES) {
    const version = declared[name];

    if (version === undefined) {
      throw new Error(`usage-endpoint: runtime dependency ${name} is not in the package's dependencies`);
    }

    if (!EXACT_VERSION.test(version)) {
      throw new Error(`usage-endpoint: runtime dependency ${name} is declared as "${version}", not an exact version`);
    }

    dependencies[name] = version;
  }

  for (const name of Object.keys(declared)) {
    if (!RUNTIME_DEPENDENCIES.includes(name) && !INLINED_DEPENDENCIES.includes(name)) {
      throw new Error(
        `usage-endpoint: dependency ${name} is neither inlined nor a runtime dependency; ` +
          "add it to INLINED_DEPENDENCIES or RUNTIME_DEPENDENCIES in src/build/runtime-manifest.mjs",
      );
    }
  }

  return {
    name: "iracedeck-usage-function",
    private: true,
    type: "module",
    main: ENTRY_FILE,
    engines: { node: NODE_ENGINE },
    dependencies,
  };
}

/**
 * The external package a bundle import names: `@scope/name` or `name`, without a subpath.
 *
 * @param {string} id
 */
export function packageOf(id) {
  const parts = id.split("/");

  return id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/**
 * The Rollup plugin that writes `package.json` beside the bundle, and refuses
 * a bundle importing a package the manifest does not list.
 *
 * @param {{ manifest: { dependencies?: Record<string, string> } }} options
 * @returns {import("rollup").Plugin}
 */
export function runtimeManifestPlugin({ manifest }) {
  return {
    name: "usage-endpoint-runtime-manifest",
    generateBundle(_, bundle) {
      const runtime = runtimeManifest(manifest);

      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== "chunk") continue;

        for (const id of chunk.imports) {
          if (isBuiltin(id)) continue;

          if (!(packageOf(id) in runtime.dependencies)) {
            this.error(`usage-endpoint: the bundle imports ${id}, which the deploy package.json does not list`);
          }
        }
      }

      this.emitFile({ type: "asset", fileName: "package.json", source: `${JSON.stringify(runtime, null, 2)}\n` });
    },
  };
}
