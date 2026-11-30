/**
 * Where iRaceDeck's own files live (#1741, from the settings store, where
 * `ecosystemFolderName` was `settingsStoreFolderName`): `%LOCALAPPDATA%` and
 * the per-ecosystem folder name. Shared by every plugin-owned file under
 * `iRaceDeck\` (the settings store, the replay session store, the track store,
 * the voice packs).
 */
import { homedir } from "node:os";
import { join } from "node:path";

const FOLDER_NAMES: Record<string, string> = {
  "stream-deck": "Stream Deck",
  mirabox: "Mirabox",
  ulanzi: "Ulanzi",
};

/** Human-readable per-ecosystem folder; unknown ids pass through so ecosystems never share a file. */
export function ecosystemFolderName(platform: string): string {
  return FOLDER_NAMES[platform] ?? platform;
}

/**
 * `%LOCALAPPDATA%`, always absolute. A set-but-blank variable counts as unset:
 * `join("", "iRaceDeck", …)` would be a RELATIVE path resolved against the
 * deck host's working directory (Program Files, the plugin bundle, …). The
 * last resort is the OS's own answer for the home directory, so the path stays
 * absolute even with both variables missing.
 */
export function resolveLocalAppData(env: Record<string, string | undefined>): string {
  return nonBlank(env.LOCALAPPDATA) ?? join(nonBlank(env.USERPROFILE) ?? homedir(), "AppData", "Local");
}

/** The value when it is set and not whitespace-only; otherwise undefined. */
export function nonBlank(value: string | undefined): string | undefined {
  return value !== undefined && value.trim().length > 0 ? value : undefined;
}
