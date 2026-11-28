/**
 * The marker every "A" automatic-mode badge carries (issue #1813).
 *
 * The "A" badge (`icons.md`) sits in the top-right corner, where the
 * deprecation badge also goes; the deprecation badge yields to it. So that the
 * yield needs no pixel or position guessing, every element group that draws an
 * "A" badge carries this attribute: the key icons in `@iracedeck/icons` that
 * draw one, and the Camera Controls dial's Auto Group marker. The deprecation
 * builder looks for it in the image's text; it survives icon assembly
 * (`extractGraphicContent` keeps the artwork's groups as they are).
 *
 * Write it as `data-ird-auto-badge="1"` on the `<g>` that wraps the badge's
 * plate and letter. `auto-badge.test.ts` fails on an icon in `@iracedeck/icons`
 * that draws an "A" outside such a group.
 */
export const AUTO_BADGE_ATTRIBUTE = "data-ird-auto-badge";

/** The attribute as it is written on a badge's group: `data-ird-auto-badge="1"`. */
export const AUTO_BADGE_MARKUP = `${AUTO_BADGE_ATTRIBUTE}="1"`;
