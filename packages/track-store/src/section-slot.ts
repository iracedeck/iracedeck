/**
 * What the store does with one section of a track's file (issue #1081). The
 * store owns the file: reading it, classifying it, setting it aside, writing
 * it, when. A slot owns one section of it: this process's own records, the
 * section in memory, and how the two merge. Each slot works through its
 * model's fold in `@iracedeck/track-data` and never reimplements it.
 */
import type { PitLaneTrackIdentity } from "@iracedeck/track-data";

import type { TrackFileSections, TrackSectionName } from "./track-file.js";

/** What a write puts in a section's place. */
export interface SectionMerge<S> {
  /** The section to write; `undefined` when there is nothing to store. */
  section: S | undefined;
  /** How many of this process's own records the stored section did not hold. */
  missing: number;
  /**
   * Set when another process wrote the stored section at another track length
   * after this one had records of its own in it, and it is left as it is: the
   * length it holds.
   */
  heldLength?: string;
}

export interface SectionSlot<K extends TrackSectionName = TrackSectionName> {
  readonly name: K;
  /** A record not yet on disk. */
  dirty: boolean;
  /** The session's identity changed: drop the own records that no longer apply. */
  setIdentity(track: PitLaneTrackIdentity): void;
  /** The file was read or written: rebuild the section in memory from its section and the own records. */
  rebase(stored: TrackFileSections[K]): void;
  /** The own records merged into the file's section, for a write. Changes nothing in the slot. */
  merge(stored: TrackFileSections[K]): SectionMerge<Required<TrackFileSections>[K]>;
}
