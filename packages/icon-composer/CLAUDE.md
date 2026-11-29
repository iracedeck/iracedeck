# @iracedeck/icon-composer

Standalone SVG icon assembly and composition library for Stream Deck plugins. Contains all pure icon assembly functions with **zero runtime dependencies**.

## Package Contents

### SVG Utilities (`svg-utils.ts`)

- `svgToDataUri()` / `dataUriToSvg()` — SVG string to/from base64 data URI
- `isDataUri()` / `isRawSvg()` — Format detection helpers

Note: the base64 conversion uses Node's `Buffer`, so the package is Node-only despite having zero dependencies.

### Binding-Missing Warning Overlay (`binding-warning.ts`, issue #612)

- `BINDING_WARNING_GLYPH` / `bindingWarningSvg(canvas?)` — Centered warning-triangle snippet, authored for the 144×144 key canvas; pass `canvas` to recenter/rescale for other targets (e.g. the 200×100 dial touch strip)
- `dimForBindingWarning()` / `BINDING_WARNING_DIM_OPACITY` — Wraps existing artwork in a dim `<g opacity>` group beneath the triangle
- `applyBindingWarning()` — Composes the full overlay (dimmed content + triangle); shared by `assembleIcon()` and dynamic-template actions so both produce an identical overlay

Design constraint: the glyph uses only `polygon`, `rect` (with `rx`), and `circle` (plus the opacity group) so it renders on QT5 / SVG Tiny 1.2 (Mirabox) — no filters, masks, clipPath, or CSS. Keep it that way (see `.claude/rules/svg-platform-compatibility.md`).

### One-Pass Overlays (`overlays.ts`, issue #1813)

- `applyOverlays(svg, builders)` — The one place a decoration is drawn over a finished key or dial image. Each `OverlayBuilder` is `(box, raw) => string | undefined`: it gets the root canvas and the whole decoded image, and returns markup or declines. The helper decodes a data URI once, reads the root canvas once (the `viewBox`, else `width` / `height`), inserts every overlay in the builders' order just before the root's last `</svg>` (nested `<svg>`s are left alone), and encodes once, a data URI coming back base64. A PNG or malformed data URI, a non-SVG string, an SVG with no usable size, no builders, or builders that all decline: the input comes back unchanged, in its own encoding.
- `CornerBadgeOptions` (`{ badgeScale? }` or `{ scale? }`, never both) — What every corner badge takes: a badge is authored for 144×144 and, by default, scaled by the canvas's shorter side / 144 (the fit). `badgeScale` multiplies the fit; `scale` is the badge's TOTAL scale relative to the 144 canvas, used INSTEAD of the fit, so a measured size lands exactly whatever the canvas — what a dial screen passes, from deck-core's `CORNER_BADGE_SCALE` (#1813). The type refuses both at once; passed both anyway (through an `any`), `scale` wins. The placement (`placeCornerBadge`, module-internal) keeps the authored inset from the top-left or top-right corner, in proportion.

### Disconnected Look (`disconnected-look.ts`, issue #1599)

- `applyDisconnectedLook(svg)` — Draws the disconnected look over a finished key image: one full-canvas black `rect` at `DISCONNECTED_DIM_OPACITY` (0.55), then the badge (`DISCONNECTED_BADGE`: a white plug struck through by a white slash on a red rounded plate, 40 of 144 units, inset 8, chosen on the #1599 badge review) in the top-left corner. It is `applyOverlays(svg, [disconnectedOverlay()])`, so it takes and returns what that helper does; its output is pinned byte for byte to the pre-#1813 implementation by `disconnected-look-baseline.test.ts` over the inputs in `disconnected-look-baseline.fixture-cases.ts` (the outputs in `__fixtures__/disconnected-look-baseline.json`). It is the one-look convenience wrapper: `BaseAction` in deck-core does not call it, since its key funnel passes the `disconnectedOverlay()` builder to `applyOverlays` beside any other look, so a change to how the key funnel draws the disconnected look starts at that builder.
- `disconnectedOverlay(options?)` / `disconnectedOverlaySvg(box, options?)` — The same look as an `applyOverlays` builder and as markup for a canvas; without options exactly what `applyDisconnectedLook` draws, with a total `scale` for a dial (#1671).

Design constraints: the badge keeps clear of the bottom title band, the centre (the #612 ⚠) and the top-right corner (the "A" badge and the deprecation badge), and takes well under a third of the key's width. It is built only from `rect`, `circle`, `polygon` and `path` with plain fills, strokes, opacity and simple transforms — no filter, mask, clipPath, gradient, text or CSS — because it carries essential information and must read with `pngRasterization` off; the tests pin that. Anything the action drew (the binding ⚠, the unavailable grey) is dimmed with the rest. See `.claude/rules/svg-platform-compatibility.md`.

### Deprecation Badge (`deprecation-badge.ts`, `auto-badge.ts`, issue #1813)

- `deprecationOverlay(options?)` / `deprecationOverlaySvg(box, options?)` — The badge a key or dial of a deprecated action or mode shows, as an `applyOverlays` builder and as markup for a canvas: a 40×40 rounded plate (rx 9) inset 8 from the top and the right of the 144 key (x 96–136, y 8–48), mirroring the disconnected plate, with a white glyph; scaled like the disconnected badge, `badgeScale` and `scale` included; `BaseAction`'s dial funnel passes the canvas's total `scale` (#1813). Not dimmed and drawn after the disconnected look, so both corners read at full strength. `DEPRECATION_BADGE` is the 144 snippet.
- **Yields to the "A" badge:** the builder returns nothing when the decoded image carries `AUTO_BADGE_ATTRIBUTE` (`data-ird-auto-badge`) on an element's tag; the same words in text content (a user's title) do not count. Every "A" badge carries it on the `<g>` around its plate and letter, written `AUTO_BADGE_MARKUP` (`data-ird-auto-badge="1"`): the key icons in `@iracedeck/icons` that draw one and the Camera Controls dial's Auto Group marker. `auto-badge.test.ts` scans `packages/icons` for an "A" drawn outside such a group (with a planted positive control), and assembles each marked icon to show the attribute survives `extractGraphicContent`.
- **The look** (picked by Niklas on the #1813 review page, 2026-11-28): a white hourglass, partly run through, on a slate-purple plate (`#5b4b8a`), at the full key size. The plate is kept apart from the disconnected red, the ⚠ yellow and the "A" amber.

Design constraints: the same shape set as the disconnected badge, for the same reason (it must read with `pngRasterization` off); the tests pin it, with the glyph's geometry held inside its plate.

### Colour Helpers (`color-utils.ts`)

- `hexToGrayscale(hex)` — A hex colour's luminance grey (moved from deck-core in #1599; this is its one import path, deck-core does not re-export it). Its production caller is `iracing-actions`' `unavailable-look.ts`.

### Busy Marks (`busy-mark.ts`, issue #1437)

- `busyMarkSvg(mark, area, color)` — The look a pressed key shows while its press is carried out (the replay keys are the first users), centred in a `GraphicArea`: `working` (eight dots in a ring, the newest one unit larger and fully opaque with a fading tail behind it, stepped by `step`), `waiting` (three still dots in a row) and `not-done` (a round-capped red cross). Called by `assembleIcon()`'s `busy` option, and directly by actions that assemble their icon by hand (Replay Control's Set Speed)
- `BusyMark` — `{ kind: "working"; step }`, `{ kind: "waiting" }` or `{ kind: "not-done" }`
- `BUSY_MARK_FRAMES` (8) — `step` is taken modulo it, negative steps included, so step n and step n + 8 are the same text and the rasterizer's cache serves as the frame cache; coordinates are rounded to two decimals for the same reason
- `BUSY_NOT_DONE_COLOR` (`#e74c3c`) — the not-done cross is always this red; the dots take the colour passed

The marks are laid out in a square of the area's smaller side, capped at `BUSY_MARK_MAX_SIDE` (84, the area a default two-line title leaves), so a key with no title or a hidden title shows the mark no larger than a titled key does, centred where the artwork sits (#1437, from the maintainer's hands-on test). They keep their authored sizes (ring dot 7, waiting dot 9, cross stroke 12) while that side is at least 72 units; below that every length shrinks by `side / 72`, so a key whose title leaves little room shows the same mark smaller and inside the area, and an area with no room draws nothing. Like the binding-missing glyph, the marks use only `circle`, `line` and opacity — no filters, masks, clipPath, or CSS. Keep it that way.

### Icon Base Template (`icon-base.ts`)

- `ICON_BASE_TEMPLATE` — Base 144x144 SVG template with background, border, graphic, and title slots
- `extractGraphicContent()` — Strips outer SVG wrapper, `<desc>`, background rect, and label text from a graphic snippet SVG, leaving only artwork
- `generateBorderParts()` — Generates border SVG `defs` and `rects` from resolved border settings

### Icon Template Rendering (`icon-template.ts`)

- `renderIconTemplate()` — Replaces `{{placeholder}}` Mustache-style markers in SVG strings
- `escapeXml()` — Escapes special XML characters for safe SVG text insertion
- `generateIconText()` — Generates SVG `<text>` elements for multi-line icon labels
- `validateIconTemplate()` — Validates SVG template structure (viewBox, namespace, filter group)

**Metadata Parsers** (all read from `<desc>` JSON in SVG):
- `parseDescMetadata()` — Raw JSON parser for `<desc>` element
- `parseIconDefaults()` — Color slot defaults (`colors` field)
- `parseIconTitleDefaults()` — Title defaults (`title` field), including `showTitle` and `locked` array for protecting fields from global overrides
- `parseIconBorderDefaults()` — Border defaults (`border` field), including a `locked` array for protecting border fields from global overrides (#755) — same semantics as the title `locked` array
- `parseIconLocked()` — Locked color slot names (`locked` field)
- `resolveIconColors()` — Merges per-action overrides, global defaults, and icon defaults

**SVG Root Parser:**
- `parseSvgViewBox()` — Reads the root `<svg viewBox>` attribute. For trimmed icons the viewBox dimensions ARE the artwork extent, so this replaces the older `artworkBounds` `<desc>` field that used to declare the bounding box separately.

### Title, Border, Graphic Settings & Assembly (`title-settings.ts`)

- `resolveTitleSettings()` — Merges per-action, global, icon default, and hardcoded title settings; respects `locked` title fields from `<desc>` metadata (skips global for locked fields)
- `resolveBorderSettings()` — Merges per-action, global, icon default, and hardcoded border settings
- `resolveGraphicSettings()` — Merges per-action graphic overrides and global graphic settings
- `generateTitleText()` — Generates positioned SVG title text elements
- `calculateYPositions()` — Computes Y positions for title text lines by placement mode
- `computeGraphicArea()` — Computes available rectangle for graphic based on title placement. Uses `ResolvedTitleSettings.layoutText` (when set) instead of `titleText` to size the area — deck-core's template-resolving `resolveTitleSettings` wrapper (#899) sets it to the raw user template so live-resolved titles can't make the artwork jump size between empty and non-empty resolutions
- `applyGraphicTransform()` — Wraps content in a `<g transform>` to scale and center it within an available area. Static-icon callers pass `{x: 0, y: 0, width, height}` derived from the SVG's own viewBox; inline-assembled callers (car-control, pit-crew) pass bounds matching whatever coordinate space their content occupies.
- `assembleIcon()` — Full icon assembly: extracts artwork, applies colors, scales/positions the graphic into the title-aware available area using the SVG's viewBox dimensions, generates title, border, and wraps in base template. Accepts `bindingMissing?: boolean` — when true, applies the #612 warning overlay (dimmed artwork + centered triangle via `applyBindingWarning`) for static icons whose required binding is unset. Accepts `dimmed?: boolean` — when true, wraps the artwork and the title in a `<g opacity="DIMMED_OPACITY">` group over the untouched background and border, the "a press would do nothing right now" look (Replay Markers' Next / Previous, #1162); no filter, so it survives the `pngRasterization` kill-switch. Accepts `templateValues?: Record<string, string>` (#1352) — values for a graphic's non-colour placeholders (`{{value}}`, `{{valueFontSize}}`, `{{valueY}}` in Camera Controls' two switch icons), for a standalone icon that draws a setting in its artwork. They are merged under `colors` (`{ ...templateValues, ...colors }`), so a value can never recolour a slot; a `{` in a value is written as a character reference, so its text is never read as a placeholder by a later pass; and a caller that passes none gets the same output as before. Values are not XML-escaped: pass text through `escapeXml()`. Use this rather than putting text and coordinates in `colors`, or assembling by hand as Replay Control's `speed-display` / `set-speed` still do. Accepts `busy?: BusyMark` (#1437) — the artwork gives way to the replay busy mark, drawn by `busyMarkSvg()` in `computeGraphicArea(title)` whether or not `showGraphics` is on, in `graphic1Color`, falling back to `textColor` and then white; the title and border stay as they are. A busy key ignores `dimmed` and `bindingMissing`, because the press is what the user is looking at. With no `busy` the output is byte-identical to the icon before the option existed, which the tests pin

**Defaults:**
- `TITLE_DEFAULTS` — Hardcoded title fallbacks (showTitle, bold, fontSize, position)
- `BORDER_DEFAULTS` — Hardcoded border fallbacks (enabled, width, color, glow)
- `GRAPHIC_DEFAULTS` — Hardcoded graphic fallbacks (scale: 100)

## Build

```bash
pnpm build  # tsc → dist/
```

Pure TypeScript library, no Rollup needed. Outputs ESM with declarations.

## Dependencies

None. This package has zero runtime dependencies. All functions are pure and self-contained. Border glow (`generateBorderParts()`, and the glow resolution in `resolveBorderSettings()`) is unconditional as of issue #642 — it no longer reads any platform feature-flag constant, so it renders the same on every platform. (The `borderGlow` feature flag and its `__FEATURE_BORDER_GLOW__` ambient global were retired when icon rendering moved to in-plugin PNG rasterization via `@iracedeck/rasterizer`; see `.claude/rules/svg-platform-compatibility.md` and `.claude/rules/platform-feature-flags.md`.)

## Relationship to deck-core

The `@iracedeck/deck-core` package re-exports the `icon-composer` assembly and template symbols for backward compatibility (not `hexToGrayscale`, `applyOverlays`, the disconnected look or the deprecation badge and its "A"-badge marker, which are imported from here) and adds global settings readers (`getGlobalTitleSettings()`, `getGlobalBorderSettings()`, `getGlobalGraphicSettings()`) that depend on the global settings store.
