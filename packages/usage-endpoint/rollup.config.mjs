/**
 * The deploy bundle (spec §2): `src/index.ts` into `dist/index.js`, with
 * `@iracedeck/usage-report` and `zod` inlined (Cloud Build installs from npm
 * and cannot resolve a workspace package) and the Google packages left
 * external, listed with their exact versions in the generated
 * `dist/package.json`. `firebase deploy` uploads `dist/` as it is.
 *
 * `noEmitOnError`: without it @rollup/plugin-typescript reports type errors as
 * warnings and emits anyway (#987). The log policy is the plugins' own
 * (`scripts/lib/rollup-logs.mjs`): zod's known noise is dropped and a cycle
 * among our own sources fails the build.
 */
import { nodeResolve } from "@rollup/plugin-node-resolve";
import typescript from "@rollup/plugin-typescript";
import { readFileSync, rmSync } from "node:fs";

import { pluginBuildOnLog } from "../../scripts/lib/rollup-logs.mjs";
import { ENTRY_FILE, isExternal, runtimeManifestPlugin } from "./src/build/runtime-manifest.mjs";

const manifest = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const outDir = new URL("./dist/", import.meta.url);

export default {
  input: "src/index.ts",
  external: isExternal,
  onLog: pluginBuildOnLog,
  output: {
    dir: "dist",
    format: "esm",
    entryFileNames: ENTRY_FILE,
    sourcemap: false,
  },
  plugins: [
    {
      // A stale file in dist/ would be uploaded with the function.
      name: "clean-dist",
      buildStart() {
        rmSync(outDir, { recursive: true, force: true });
      },
    },
    typescript({
      tsconfig: "./tsconfig.json",
      noEmitOnError: true,
      declaration: false,
      declarationMap: false,
      exclude: ["src/**/*.test.ts", "src/test-fixtures.ts", "src/dev-*.ts"],
    }),
    nodeResolve({ preferBuiltins: true, exportConditions: ["node"] }),
    runtimeManifestPlugin({ manifest }),
  ],
};
