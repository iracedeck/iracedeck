/**
 * What a store says about one section of its file (#2111). The engine owns the
 * file: reading it, judging it, setting it aside, writing it, when. A section
 * owns its records: how they are read from the file, which of them are this
 * process's own, and how the two merge.
 */

/** Why a section is left out of a write, for the log. */
export interface SectionHold {
  /** What the hold depends on: a warning is given once per key and file. */
  key: string;
  /** The log line; `file` is the file's name in the log. */
  message(file: string): string;
}

/**
 * What a write puts in a section's place: the merged section, or `held` when
 * the section in the file must stay as it is (another build of the thing it
 * describes, say). A held section never keeps the others from being written.
 * Its records stay in memory, and the next write or the shutdown flush offers
 * them again.
 */
export type SectionMerge<S> =
  | {
      /** The section to write; `undefined` when there is nothing to store. */
      section: S | undefined;
      /** How many of this process's own records the stored section did not hold. */
      missing: number;
      held?: undefined;
    }
  | { held: SectionHold };

/** One section of one file: its records in memory and this process's own among them. */
export interface SectionSlot<Identity, S> {
  /** A record not yet on disk. The engine sets and clears it; a slot clears it when it drops the record. */
  dirty: boolean;
  /** The entry's identity changed: drop the own records that no longer apply. */
  setIdentity(identity: Identity): void;
  /** The file was read or written: rebuild the section in memory from its section and the own records. */
  rebase(stored: S | undefined): void;
  /**
   * The own records merged into the file's section, for a write. Changes
   * nothing in the slot. It must be safe to repeat: a record the section
   * already holds changes nothing and is not `missing`.
   */
  merge(stored: S | undefined): SectionMerge<S>;
}

/** How a section is told from a newer build's and read. */
export interface SectionReader<S> {
  /** Whether a newer build wrote it (its own `version` is higher): it is put back untouched by every write. */
  isNewer(raw: unknown): boolean;
  /** The section, or `null` for a malformed one, which sets the whole file aside. */
  normalize(raw: unknown): S | null;
}

export interface SectionDefinition<Identity, S, Slot> extends SectionReader<S> {
  /** What the section is called in a log line. */
  label: string;
  createSlot(identity: Identity, now: () => Date): Slot;
}

/** The slot type of each section. */
export type SectionSlots<Identity, Sections> = { [K in keyof Sections]: SectionSlot<Identity, Sections[K]> };

/**
 * Every section of a store's file, by its key there and in the order they are
 * written. The engine loops over this table, so a section missing from it
 * would be erased by the next write: give `Sections` explicitly, and a missing
 * one does not compile.
 */
export type SectionTable<Identity, Sections extends object, Slots extends SectionSlots<Identity, Sections>> = {
  readonly [K in keyof Sections]-?: SectionDefinition<Identity, Sections[K], Slots[K]>;
};
