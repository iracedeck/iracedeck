import { isUtf8 } from "node:buffer";

/**
 * What Windows-1252 puts at 0x80–0x9F, where Latin-1 has control characters.
 * The five bytes it leaves undefined keep their Latin-1 value.
 */
const WINDOWS_1252_HIGH =
  "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f" +
  "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";

/**
 * Decode iRacing's session string by its bytes (#1916).
 *
 * iRacing writes UTF-8 with `irsdkUTF8SessionStr=1` in its `app.ini` and
 * Windows-1252 with the default `0`. Bytes that are valid UTF-8 are read as
 * UTF-8, anything else as Windows-1252. The table and `isUtf8` rather than
 * `TextDecoder`, whose legacy encodings and `fatal` mode both depend on the
 * ICU data the deck host's own Node was built with.
 */
export function decodeSessionInfoBytes(bytes: Uint8Array): string {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (isUtf8(buffer)) return buffer.toString("utf8");

  return buffer.toString("latin1").replace(/[\x80-\x9f]/g, (char) => WINDOWS_1252_HIGH[char.charCodeAt(0) - 0x80]);
}
