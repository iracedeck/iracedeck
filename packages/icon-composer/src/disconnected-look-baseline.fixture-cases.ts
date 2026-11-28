/**
 * The inputs `applyDisconnectedLook` was pinned on when it became a one-builder
 * call of `applyOverlays` (#1813). `__fixtures__/disconnected-look-baseline.json`
 * holds the output the pre-#1813 implementation gave for each, byte for byte,
 * and `disconnected-look-baseline.test.ts` holds today's output to it.
 *
 * Plain strings only (no imports), so the baseline can be regenerated from a
 * build of an older revision by importing this file next to its `dist/`.
 */

const KEY_144 =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><rect width="144" height="144" fill="#2a3a5c"/><circle cx="72" cy="72" r="30" fill="#ff0000"/></svg>';
const KEY_72 =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 72 72"><circle cx="36" cy="36" r="30" fill="#ff0000"/></svg>';
const SIZE_ONLY =
  '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><circle cx="36" cy="36" r="30" fill="#ff0000"/></svg>';

/** `svgToDataUri`'s form, written out so this file stays import-free. */
const base64Uri = (svg: string): string => `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;

export const DISCONNECTED_LOOK_BASELINE_CASES: Readonly<Record<string, string>> = {
  "raw / 144 viewBox": KEY_144,
  "raw / 72 viewBox": KEY_72,
  "raw / width and height only": SIZE_ONLY,
  "raw / px size": '<svg xmlns="http://www.w3.org/2000/svg" width="144px" height="144px"><g/></svg>',
  "raw / 200x100 strip": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100"><g/></svg>',
  "raw / 176x112 knob":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 176 112" width="176" height="112"><g/></svg>',
  "raw / non-zero viewBox origin": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-10 20 144 144"><g/></svg>',
  "raw / nested svg":
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><svg viewBox="0 0 10 10" width="20" height="20"><rect width="10" height="10"/></svg></svg>',
  "raw / XML declaration": `<?xml version="1.0" encoding="UTF-8"?>\n${KEY_144}`,
  "raw / multi-line with trailing newline": `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">\n  <g/>\n</svg>\n`,
  "data URI / base64": base64Uri(KEY_144),
  "data URI / base64 nested svg": base64Uri(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg></svg>',
  ),
  "data URI / plain text": `data:image/svg+xml,${encodeURIComponent(KEY_72)}`,
  "data URI / utf8 parameter (unsupported, unchanged)": `data:image/svg+xml;utf8,${KEY_72}`,
  "data URI / PNG (unchanged)":
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "data URI / malformed (unchanged)": "data:image/svg+xml;utf8;base64",
  "data URI / unplaceable (unchanged)": base64Uri('<svg xmlns="http://www.w3.org/2000/svg"><g/></svg>'),
  "unplaceable / no size (unchanged)": '<svg xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="5"/></svg>',
  "unplaceable / percentage size (unchanged)":
    '<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%"><g/></svg>',
  "unplaceable / no closing tag (unchanged)": '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144"><g/>',
  "not SVG (unchanged)": "not an image",
  "empty (unchanged)": "",
};
