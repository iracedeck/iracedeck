// @iracedeck/shared-file-store (#2111): the engine for JSON files several
// plugin processes share. A store describes its file; the engine reads and
// judges it, sets a bad one aside, merges on every write and checks that no
// other process dropped the write. Design record:
// docs/superpowers/specs/2026-12-28-issue-2111-shared-folder-store.md.
export {
  createFileFormat,
  type FileFormat,
  type FileFormatSpec,
  type FileHeadSpec,
  type FileMismatch,
  type NewerFileSections,
  type SharedFile,
  type SharedFileRead,
} from "./file-format.js";
export type {
  SectionDefinition,
  SectionHold,
  SectionMerge,
  SectionReader,
  SectionSlot,
  SectionSlots,
  SectionTable,
} from "./section.js";
export {
  createSharedFileStore,
  type OpenSharedFile,
  SHARED_FILE_STALE_TEMP_MS,
  SHARED_FILE_WRITE_DEBOUNCE_MS,
  SHARED_FILE_WRITE_MAX_WAIT_MS,
  type SharedFileDescription,
  type SharedFileLocation,
  type SharedFileNames,
  type SharedFileStore,
  type SharedFileStoreOptions,
  type SharedFileTexts,
} from "./shared-file-store.js";
