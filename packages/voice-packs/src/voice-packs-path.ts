import { nonBlank, resolveLocalAppData } from "@iracedeck/persisted-file";
import { join } from "node:path";

export interface ResolveVoicePacksPathOptions {
  env: Record<string, string | undefined>;
}

/**
 * `%LOCALAPPDATA%\iRaceDeck\Race Engineer\Voices`, or the full path in
 * `IRACEDECK_VOICE_PACKS_PATH` (development / fresh-install testing).
 *
 * Deliberately NOT per-ecosystem, unlike {@link resolveSettingsStorePath}: a
 * voice pack is content, not user state, so a user running two plugins holds
 * and downloads one copy rather than two.
 *
 * `%LOCALAPPDATA%` comes from `@iracedeck/persisted-file`'s resolver, the one
 * every plugin-owned folder uses (#1741): a set-but-blank variable counts as
 * unset and the last resort is `homedir()`, so the path is always absolute.
 */
export function resolveVoicePacksPath({ env }: ResolveVoicePacksPathOptions): string {
  const override = nonBlank(env.IRACEDECK_VOICE_PACKS_PATH);

  if (override !== undefined) return override;

  return join(resolveLocalAppData(env), "iRaceDeck", "Race Engineer", "Voices");
}
