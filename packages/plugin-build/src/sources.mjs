// @ts-check
// The repo-anchored files and folders the plugin build reads, in a module of
// their own so a plain-Node script can name the same paths without loading the
// factory (#1815). `plugin-rollup.mjs` imports the Rollup plugins and the
// workspace packages `@iracedeck/app-constants`, `@iracedeck/audio-assets` and
// `@iracedeck/pi-components`, whose `dist/` may not exist yet when a root turbo
// task runs; this module imports only Node built-ins and one `scripts/lib`
// helper, so `scripts/lib/license-data.mjs` can read `licensePath` and
// `thirdPartyLicensesPath` from here before anything is built. The factory
// re-exports `SOURCES`, so every importer of `plugin-rollup.mjs` is unchanged.
import path from "node:path";
import url from "node:url";

import { DEV_LOCAL_FILE } from "../../../scripts/lib/dev-local.mjs";

// The factory runs from packages/plugin-build/src, not from the plugin, so every
// path that used to be relative to a plugin's own config is anchored on the repo
// root, three levels above this file.
const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../..");

/**
 * The repo-anchored sources the factory reads from.
 *
 * @internal Exported for testing
 */
export const SOURCES = Object.freeze({
  repoRoot,
  actionTemplatesDir: path.join(repoRoot, "packages", "iracing-actions", "src", "actions"),
  iconsPackageDir: path.join(repoRoot, "packages", "icons"),
  rasterizerFontsDir: path.join(repoRoot, "packages", "rasterizer", "fonts"),
  // Plugin-level icons (category icon, marketplace art) for Mirabox and Ulanzi are
  // still sourced from the Elgato plugin until the branding assets get their own package.
  elgatoPluginImgsDir: path.join(
    repoRoot,
    "packages",
    "iracing-plugin-stream-deck",
    "com.iracedeck.sd.core.sdPlugin",
    "imgs",
    "plugin",
  ),
  rootPackageJson: path.join(repoRoot, "package.json"),
  localFeaturesPath: path.join(repoRoot, "feature-flags.local.json"),
  devLocalPath: path.join(repoRoot, DEV_LOCAL_FILE),
  // Shipped at the plugin root (#905), and rendered by the settings window's
  // License pane (#1815, `scripts/lib/license-data.mjs`). Named here rather than
  // joined inline so scripts/turbo-inputs.test.mjs can hold turbo.json to
  // hashing every source.
  licensePath: path.join(repoRoot, "LICENSE"),
  thirdPartyLicensesPath: path.join(repoRoot, "THIRD-PARTY-LICENSES.md"),
});
