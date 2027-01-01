import { isMap, isScalar, isSeq, parseDocument, type YAMLMap, YAMLParseError } from "yaml";

import type { SessionInfo } from "./types.js";

/**
 * The free-text fields iRacing quotes with `irsdkUTF8SessionStr=1` and writes
 * bare in its default, legacy mode (#1916), taken from a dump of each mode.
 */
const FREE_TEXT_KEYS: ReadonlySet<string> = new Set([
  "UserName",
  "AbbrevName",
  "Initials",
  "TeamName",
  "DivisionName",
  "CarScreenName",
  "CarScreenNameShort",
  "CarClassShortName",
  "CarCfgName",
  "CarPath",
  "CarNumber",
  "TireCompoundType",
  "TrackName",
  "TrackDisplayName",
  "TrackDisplayShortName",
  "TrackConfigName",
  "TrackCity",
  "TrackCountry",
  "TrackState",
  "SessionName",
  "CameraName",
  "GroupName",
  "FrequencyName",
  "TelemetryDiskFile",
  "RaceFarm",
]);

/** How many keys outside {@link FREE_TEXT_KEYS} may be repaired before a failure is let through. */
const MAX_REPAIRED_UNLISTED_KEYS = 20;

/** `<indent>[- ]<Key>: <value>`; the value is trimmed, as YAML trims a bare one. */
const KEY_VALUE_LINE = /^( *(?:- +)?)([^\s:#"'-][^:]*):(?:[ \t]+([^\r]*?))?[ \t]*(\r?)$/;

/** A value that is plainly text to YAML too, which spares nearly every name the parse in {@link readBare}. */
const PLAIN_TEXT = /^\p{L}[\p{L}\p{M}\p{N} .,'()/_-]*$/u;
const YAML_WORD = /^(?:null|true|false)$/i;

const QUOTED = /^"(?:[^"\\]|\\.)*"$/;

export interface ParsedSessionYaml {
  info: SessionInfo | null;
  /** Dotted paths of the map keys that appeared more than once, e.g. `CarSetup.Tires` */
  repeatedKeys: string[];
  /** Dotted paths of the keys whose bare value YAML would have refused or misread, e.g. `DriverInfo.Drivers[].AbbrevName` */
  repairedKeys: string[];
}

/**
 * Parse iRacing's session-info YAML, tolerating the two ways it is not valid.
 *
 * - A map key that appears twice: the Euro NASCAR car's setup has two
 *   `CarSetup.Tires` sections, the first holding only `TireType` and the second
 *   the per-corner data (#1461). A repeated key whose values are both maps is
 *   merged, so neither section is lost; for any other repeat the later value wins.
 * - Free text that iRacing's legacy mode leaves unquoted (#1916), such as
 *   `AbbrevName:  , N`. The known text fields are quoted before the parse; a key
 *   outside that list is quoted once its value has failed the parse.
 *
 * Finding each such key costs a parse of the whole document, tens of
 * milliseconds, so a caller that parses every update passes one `unlistedKeys`
 * for the connection: a key found once is quoted before the next first parse.
 *
 * @param unlistedKeys - The keys found so far, which this adds to
 * @throws the first parse error that no quoting removes
 */
export function parseSessionInfoYaml(text: string, unlistedKeys = new Set<string>()): ParsedSessionYaml {
  for (;;) {
    const quoted = quoteBareText(text, unlistedKeys);

    try {
      return { ...parseDocumentText(quoted.text), repairedKeys: quoted.repairedKeys };
    } catch (error) {
      const key = findUnparseableKey(quoted.text, error);

      if (key === null || unlistedKeys.has(key) || unlistedKeys.size >= MAX_REPAIRED_UNLISTED_KEYS) throw error;

      unlistedKeys.add(key);
    }
  }
}

function parseDocumentText(text: string): Omit<ParsedSessionYaml, "repairedKeys"> {
  const doc = parseDocument(text, { uniqueKeys: false });

  if (doc.errors.length > 0) {
    throw doc.errors[0];
  }

  const repeatedKeys: string[] = [];

  if (isMap(doc.contents)) {
    mergeRepeatedKeys(doc.contents, "", repeatedKeys);
  }

  return { info: doc.toJS() as SessionInfo | null, repeatedKeys: [...new Set(repeatedKeys)] };
}

/**
 * Whether iRacing wrote the string in its legacy mode, which its UTF-8 mode is
 * told from by quoting every text field.
 */
export function isLegacySessionString(text: string): boolean {
  return text.split("\n").some((line) => {
    const match = KEY_VALUE_LINE.exec(line);

    return !!match?.[3] && FREE_TEXT_KEYS.has(match[2]) && !match[3].startsWith('"');
  });
}

/**
 * Quote each bare value YAML would not read as the text it is. A listed text
 * field is quoted when the bare value fails, is cut short (`Team #7`) or reads
 * as something other than text (`0`); an unlisted key only when its value fails,
 * since a number there may be meant as one. An empty value is left as it is.
 */
function quoteBareText(text: string, unlistedKeys: ReadonlySet<string>): { text: string; repairedKeys: string[] } {
  const repairedKeys = new Set<string>();
  /** The keys enclosing the current line, by the column each starts at */
  const parents: { column: number; key: string; isList: boolean }[] = [];

  const lines = text.split("\n").map((line) => {
    const match = KEY_VALUE_LINE.exec(line);

    if (!match) return line;

    const [, prefix, key, value = "", lineEnd] = match;

    while (parents.length > 0 && parents[parents.length - 1].column >= prefix.length) parents.pop();

    const parent = parents.at(-1);

    if (parent && prefix.includes("-")) parent.isList = true;

    parents.push({ column: prefix.length, key, isList: false });

    if (value === "" || !needsQuoting(key, value, unlistedKeys)) return line;

    repairedKeys.add(parents.map((entry) => (entry.isList ? `${entry.key}[]` : entry.key)).join("."));

    return `${prefix}${key}: ${quote(value)}${lineEnd}`;
  });

  return { text: repairedKeys.size > 0 ? lines.join("\n") : text, repairedKeys: [...repairedKeys] };
}

function needsQuoting(key: string, value: string, unlistedKeys: ReadonlySet<string>): boolean {
  const isListed = FREE_TEXT_KEYS.has(key) && !QUOTED.test(value);

  if (!isListed && !unlistedKeys.has(key)) return false;

  const reading = readBare(value);

  return reading === "fails" || (isListed && reading === "other");
}

/** How YAML reads a value standing alone: as exactly that text, as something else, or not at all. */
function readBare(value: string): "text" | "other" | "fails" {
  if (PLAIN_TEXT.test(value) && !YAML_WORD.test(value)) return "text";

  try {
    const doc = parseDocument(`value: ${value}`, { uniqueKeys: false });

    if (doc.errors.length > 0) return "fails";

    return (doc.toJS() as { value: unknown }).value === value ? "text" : "other";
  } catch {
    // An unresolved alias (`*name`) fails only when the document is read out
    return "fails";
  }
}

/** The value as a double-quoted scalar; JSON's string escapes are all YAML's too. */
function quote(value: string): string {
  // Quotes iRacing put around text it did not escape are not part of the text
  const text = value.length > 1 && value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;

  return JSON.stringify(text);
}

/**
 * The key to blame for a failed parse: the nearest line, at or before the one
 * the error names, whose value fails on its own. An unclosed `[` is reported
 * further down than where it stands, and an unresolved alias names no line.
 */
function findUnparseableKey(text: string, error: unknown): string | null {
  const lines = text.split("\n");
  const errorLine = error instanceof YAMLParseError ? error.linePos?.[0].line : undefined;

  for (let i = Math.min(errorLine ?? lines.length, lines.length) - 1; i >= 0; i--) {
    const match = KEY_VALUE_LINE.exec(lines[i]);

    if (match?.[3] && readBare(match[3]) === "fails") return match[2];
  }

  return null;
}

function mergeRepeatedKeys(map: YAMLMap, path: string, repeatedKeys: string[]): void {
  const byKey = new Map<unknown, (typeof map.items)[number]>();
  const kept: typeof map.items = [];

  for (const pair of map.items) {
    const key = isScalar(pair.key) ? pair.key.value : pair.key;
    const earlier = byKey.get(key);

    if (!earlier) {
      byKey.set(key, pair);
      kept.push(pair);
      continue;
    }

    repeatedKeys.push(path ? `${path}.${String(key)}` : String(key));

    if (isMap(earlier.value) && isMap(pair.value)) {
      earlier.value.items.push(...pair.value.items);
    } else {
      earlier.value = pair.value;
    }
  }

  map.items = kept;

  for (const pair of kept) {
    const key = isScalar(pair.key) ? pair.key.value : pair.key;
    const childPath = path ? `${path}.${String(key)}` : String(key);

    if (isMap(pair.value)) {
      mergeRepeatedKeys(pair.value, childPath, repeatedKeys);
    } else if (isSeq(pair.value)) {
      // Each item of a sequence that is a map is walked on its own
      for (const item of pair.value.items) {
        if (isMap(item)) mergeRepeatedKeys(item, `${childPath}[]`, repeatedKeys);
      }
    }
  }
}
