/**
 * A shared file's format (#2111): one JSON object with a `version`, a head
 * that names what the file is about, a section per kind of record, and every
 * key this build does not know, which each write carries through.
 *
 * `version` covers the head only. Each section versions its own contents, and
 * one a newer build wrote is put back untouched while the others are read and
 * written as usual.
 */
import type { SectionReader } from "./section.js";

/**
 * Why a file must not be merged with the entry.
 *
 * - `foreign` — it is about something else, whatever its name says: never read
 *   as data and never written over.
 * - `renamed` — it is about the same thing under names it no longer has: not
 *   read as data; the next save sets it aside and starts the file afresh.
 */
export type FileMismatch = { kind: "foreign" | "renamed"; reason: string };

/** The head of a file: the keys beside `version` that name what the file is about. */
export interface FileHeadSpec<Identity, Head extends object> {
  /** Every key of the head, so that none of them is also carried as an unknown one. */
  keys: { readonly [K in keyof Head]-?: true };
  /** The head of a parsed file, or why it is not one, which makes the file corrupt. */
  read(raw: Readonly<Record<string, unknown>>): { head: Head } | { error: string };
  /** The head to write, its keys in the order they are written. */
  build(identity: Identity): Head;
  /** Why the file must not be merged with the entry, or `null` when it may. */
  compare(head: Head, identity: Identity): FileMismatch | null;
}

/** A file as read or as written; a section nothing is stored in is missing. */
export type SharedFile<Head extends object, Sections extends object> = {
  [key: string]: unknown;
  version: number;
} & Head &
  Partial<Sections>;

/** The sections of a file that a newer build wrote, as they were read. */
export type NewerFileSections<Sections extends object> = Partial<
  Record<keyof Sections, { version: number; raw: unknown }>
>;

/**
 * What a read of a file found.
 *
 * - `absent` — no file.
 * - `unreadable` — the file exists but could not be read (a lock, a
 *   permission): never write over it, try again later.
 * - `corrupt` — not JSON, or not a file of this format: preserve it aside,
 *   never overwrite or delete it.
 * - `newerVersion` — a newer build's file: never write.
 * - `ok` — a file this build reads. A section a newer build wrote is in
 *   `newer` and not in `file`, so one section never blocks another.
 */
export type SharedFileRead<Head extends object, Sections extends object> =
  | { kind: "absent" }
  | { kind: "unreadable"; error: unknown }
  | { kind: "corrupt"; error: unknown }
  | { kind: "newerVersion"; version: number }
  | { kind: "ok"; file: SharedFile<Head, Sections>; newer: NewerFileSections<Sections> };

export interface FileFormatSpec<Identity, Head extends object, Sections extends object> {
  /** The version this build writes; a file with a higher one is never read or written. */
  version: number;
  head: FileHeadSpec<Identity, Head>;
  sections: { readonly [K in keyof Sections]-?: SectionReader<Sections[K]> };
}

export interface FileFormat<Identity, Head extends object, Sections extends object> {
  /** Classify a file's text. A leading BOM is tolerated. */
  parse(text: string): Exclude<SharedFileRead<Head, Sections>, { kind: "absent" } | { kind: "unreadable" }>;
  /** Read and classify the file at `path`; an `ENOENT` is `absent`, any other error `unreadable`. */
  read(path: string, readText: (path: string) => string): SharedFileRead<Head, Sections>;
  /** The file to write: the head from the identity, the sections, then the keys of `base` this build does not know. */
  build(
    base: SharedFile<Head, Sections> | undefined,
    identity: Identity,
    sections: Partial<Sections>,
  ): SharedFile<Head, Sections>;
  /** Compact JSON, with the sections a newer build wrote put back whatever `file` holds under their names. */
  serialize(file: SharedFile<Head, Sections>, newer?: NewerFileSections<Sections>): string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorCode(error: unknown): unknown {
  return typeof error === "object" && error !== null ? (error as NodeJS.ErrnoException).code : undefined;
}

/** The section names of a table, in its order. */
export function sectionNames<Sections extends object>(table: { readonly [K in keyof Sections]-?: unknown }) {
  return Object.keys(table) as (keyof Sections & string)[];
}

export function createFileFormat<Identity, Head extends object, Sections extends object>(
  spec: FileFormatSpec<Identity, Head, Sections>,
): FileFormat<Identity, Head, Sections> {
  const names = sectionNames<Sections>(spec.sections);
  const known: ReadonlySet<string> = new Set(["version", ...Object.keys(spec.head.keys), ...names]);
  const corrupt = (message: string) => ({ kind: "corrupt" as const, error: new Error(message) });

  const format: FileFormat<Identity, Head, Sections> = {
    parse(text) {
      const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
      let raw: unknown;

      try {
        raw = JSON.parse(body);
      } catch (error: unknown) {
        return { kind: "corrupt", error };
      }

      if (!isPlainObject(raw)) return corrupt("not a JSON object");

      const { version } = raw;

      if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
        return corrupt("no envelope version");
      }

      if (version > spec.version) return { kind: "newerVersion", version };

      const result = spec.head.read(raw);

      if ("error" in result) return corrupt(result.error);

      const sections: Partial<Sections> = {};
      const newer: NewerFileSections<Sections> = {};

      for (const name of names) {
        const stored = raw[name];

        if (stored === undefined) continue;

        const reader = spec.sections[name];

        if (reader.isNewer(stored)) {
          newer[name] = { version: (stored as { version: number }).version, raw: stored };
          continue;
        }

        const section = reader.normalize(stored);

        // The whole file is preserved aside and started afresh.
        if (section === null) return corrupt(`malformed ${name} section`);

        sections[name] = section;
      }

      const rest = Object.fromEntries(Object.entries(raw).filter(([key]) => !known.has(key)));

      return { kind: "ok", file: { ...rest, version, ...result.head, ...sections }, newer };
    },

    read(path, readText) {
      let text: string;

      try {
        text = readText(path);
      } catch (error: unknown) {
        return errorCode(error) === "ENOENT" ? { kind: "absent" } : { kind: "unreadable", error };
      }

      return format.parse(text);
    },

    build(base, identity, sections) {
      const carried = Object.entries(base ?? {}).filter(([key]) => !known.has(key));

      return {
        version: spec.version,
        ...spec.head.build(identity),
        ...sections,
        ...Object.fromEntries(carried),
      };
    },

    serialize(file, newer = {}) {
      const carried = names.flatMap((name) => {
        const section = newer[name];

        return section === undefined ? [] : [[name, section.raw] as const];
      });

      return JSON.stringify({ ...file, ...Object.fromEntries(carried) }) + "\n";
    },
  };

  return format;
}
