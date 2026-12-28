/**
 * A small store on the engine, for its tests: words and numbers noted about a
 * topic, two folders deep, a section each.
 */
import type { SectionHold, SectionMerge, SectionSlot } from "./section.js";
import type { SharedFileDescription } from "./shared-file-store.js";

export interface Topic {
  sim: string;
  owner: string;
  id: number;
  name: string;
}

export interface NotesHead {
  sim: string;
  id: number;
  name: string;
}

export interface NotesSection {
  version: number;
  values: string[];
  /** While set in the file, a store without {@link ListSlot.unlocked} leaves the section as it is. */
  lockedBy?: string;
}

export interface NotesSections {
  words: NotesSection;
  numbers: NotesSection;
}

export class ListSlot implements SectionSlot<Topic, NotesSection> {
  dirty = false;
  values: readonly string[] = [];
  private own: string[] = [];

  add(value: string): string | null {
    if (this.values.includes(value)) return "duplicate";

    this.own.push(value);
    this.values = [...this.values, value];

    return null;
  }

  /** The own records are about the old name. */
  setIdentity(): void {
    this.own = [];
    this.dirty = false;
  }

  rebase(stored: NotesSection | undefined): void {
    this.values = [...(stored?.values ?? []), ...this.missingFrom(stored)];
  }

  merge(stored: NotesSection | undefined): SectionMerge<NotesSection> {
    if (stored?.lockedBy !== undefined) return { held: this.hold(stored.lockedBy) };

    const missing = this.missingFrom(stored);

    if (missing.length === 0) return { section: stored, missing: 0 };

    return { section: { version: 1, values: [...(stored?.values ?? []), ...missing] }, missing: missing.length };
  }

  private hold(by: string): SectionHold {
    return { key: by, message: (file) => `${file} is locked by ${by}` };
  }

  private missingFrom(stored: NotesSection | undefined): string[] {
    return this.own.filter((value) => stored?.values.includes(value) !== true);
  }
}

export interface NotesSlots {
  words: ListSlot;
  numbers: ListSlot;
}

const section = (label: string) => ({
  label,
  isNewer: (raw: unknown) => (raw as NotesSection).version > 1,
  normalize: (raw: unknown) => (Array.isArray((raw as NotesSection).values) ? (raw as NotesSection) : null),
  createSlot: () => new ListSlot(),
});

export const NOTES: SharedFileDescription<Topic, NotesHead, NotesSections, NotesSlots> = {
  version: 1,
  head: {
    keys: { sim: true, id: true, name: true },
    read: ({ sim, id, name }) =>
      typeof sim === "string" && typeof id === "number" && typeof name === "string"
        ? { head: { sim, id, name } }
        : { error: "no topic" },
    build: ({ sim, id, name }) => ({ sim, id, name }),
    compare: (head, topic) => {
      if (head.id !== topic.id) return { kind: "foreign", reason: `id ${head.id} is not ${topic.id}` };

      return head.name === topic.name ? null : { kind: "renamed", reason: `"${head.name}" is not "${topic.name}"` };
    },
  },
  sections: { words: section("words"), numbers: section("numbers") },
  locate: ({ sim, owner, id }) => ({ folders: [sim, owner], fileName: `topic_${id}.json` }),
  names: {
    folders: [(name) => /^[a-z]+$/.test(name), (name) => /^owner_\d+$/.test(name)],
    file: (name) => /^topic_\d+\.json$/.test(name),
  },
  identityKey: (topic) => topic.name,
  texts: { data: "topic notes", subject: "topic", refusedFolder: (name) => `No notes under "${name}"` },
};
