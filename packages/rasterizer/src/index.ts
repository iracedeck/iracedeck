/**
 * SVG → PNG rasterizer for device-bound deck images.
 *
 * Wraps @resvg/resvg-js and owns the bundled Arimo fonts (fonts/ in this
 * package; copied into each plugin's assets/fonts at build time). Icons ask
 * for "Arial, sans-serif" — Arimo is metric-compatible with Arial and is
 * served through the sans-serif generic fallback, so no icon SVG changes.
 *
 * resvg is loaded lazily, on first need, never at module scope (#1694). Its
 * `js-binding.js` rethrows a failed `.node` load at its own module scope, so a
 * static import made a blocked binary (Windows Smart App Control, an
 * application control policy) throw while the plugin's import graph evaluated,
 * before the plugin could log or say anything. Loaded here through
 * `createRequire`, a failed load is a status the plugin reports and a
 * {@link ResvgLoadError} it catches, and keys fall back to SVG.
 *
 * Decision record: `docs/superpowers/specs/2026-11-22-issue-1694-application-control-blocked-addon.md`.
 */
import { existsSync } from "node:fs";
import { createRequire } from "node:module";

/** The `@resvg/resvg-js` module, as a type only: nothing here imports it as a value. */
export type ResvgModule = typeof import("@resvg/resvg-js");

export type SvgRasterizer = (svg: string, widthPx: number, heightPx?: number) => Promise<Buffer>;

export interface SvgRasterizerOptions {
  /** Directory containing the bundled Arimo font files. */
  fontsDir: string;
}

/**
 * How resvg loaded (#1694), attempted once and fixed for the run.
 *
 * - `native`: the binding loaded; rasterization can start.
 * - `load-failed`: requiring `@resvg/resvg-js` threw. `error` is the thrown
 *   message, which names the `.node` file and the OS reason, so it is for the
 *   log only — it holds a path under the user's profile.
 *
 * The same shape as the native packages' `NativeLoadStatus` (#1373), less the
 * mock: resvg has no mock, and every platform tries the real binding.
 */
export type ResvgLoadStatus = { readonly kind: "native" } | { readonly kind: "load-failed"; readonly error: string };

/** The outcome of {@link loadResvg}: the module, or `null` when the load failed. */
export type ResvgLoadResult =
  | { readonly resvg: ResvgModule; readonly status: { readonly kind: "native" } }
  | { readonly resvg: null; readonly status: { readonly kind: "load-failed"; readonly error: string } };

/** Thrown by {@link createSvgRasterizer} when resvg failed to load; the message is the load error's. */
export class ResvgLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ResvgLoadError";
  }
}

/**
 * The load decision, without the module's memo: the loader comes in, so a
 * failed load is testable without a broken binary, as `loadNativeAddon` is in
 * the native packages (#1373). Never throws.
 *
 * @internal Exported for testing
 */
export function loadResvg(load: () => ResvgModule): ResvgLoadResult {
  try {
    return { resvg: load(), status: { kind: "native" } };
  } catch (err) {
    return { resvg: null, status: { kind: "load-failed", error: err instanceof Error ? err.message : String(err) } };
  }
}

let memo: ResvgLoadResult | undefined;

/**
 * The module's own load, attempted on the first call and memoized for the run:
 * a load that failed does not clear without the user changing Windows, so it
 * is never retried. `createRequire` resolves from this file — inside a plugin,
 * the bundle in `bin/`, whose `node_modules` holds resvg as a plugin external.
 */
function moduleLoad(): ResvgLoadResult {
  memo ??= loadResvg(() => createRequire(import.meta.url)("@resvg/resvg-js") as ResvgModule);

  return memo;
}

/** How resvg loaded (#1694). Attempts the load on the first call, from any caller; fixed for the run after it. */
export function getResvgLoadStatus(): ResvgLoadStatus {
  return moduleLoad().status;
}

/**
 * A rasterizer over the bundled fonts in `options.fontsDir`.
 *
 * @param load - The resvg load to use; defaults to the module's own, memoized.
 *   `@internal` — only a test passes one, to drive a load outcome.
 * @throws {@link ResvgLoadError} when resvg failed to load.
 * @throws Error when `fontsDir` does not exist.
 */
export function createSvgRasterizer(
  options: SvgRasterizerOptions,
  load: () => ResvgLoadResult = moduleLoad,
): SvgRasterizer {
  const { fontsDir } = options;
  const loaded = load();

  if (loaded.resvg === null) throw new ResvgLoadError(loaded.status.error);

  const { renderAsync } = loaded.resvg;

  // With loadSystemFonts: false, resvg renders text-less WITHOUT erroring if
  // fontsDir is missing — silently stripping every icon title with nothing
  // in the logs. Fail loud instead, before the first render ever happens.
  if (!existsSync(fontsDir)) {
    throw new Error(
      `Rasterizer fonts directory not found: ${fontsDir} — icons would render without text. ` +
        `Ensure the plugin bundle contains assets/fonts.`,
    );
  }

  const font = {
    // Never loadSystemFonts: true — it rescans the system font dir on
    // EVERY render (~130 ms). fontFiles is silently broken; use fontDirs.
    loadSystemFonts: false,
    fontDirs: [fontsDir],
    defaultFontFamily: "Arimo",
    sansSerifFamily: "Arimo",
  };

  return async (svg: string, widthPx: number, heightPx?: number): Promise<Buffer> => {
    const byWidth = await renderAsync(svg, { fitTo: { mode: "width", value: widthPx }, font });

    // A non-square target (a Stream Dock knob's 176×112 screen, #1013): resvg
    // fits one axis, so a drawing too tall for the box at that width is
    // re-fitted by height. Every dial renderer draws at the profile's own
    // size, so this branch is a guard, not the path a knob frame takes.
    if (heightPx !== undefined && byWidth.height > heightPx) {
      const byHeight = await renderAsync(svg, { fitTo: { mode: "height", value: heightPx }, font });

      return byHeight.asPng();
    }

    return byWidth.asPng();
  };
}
