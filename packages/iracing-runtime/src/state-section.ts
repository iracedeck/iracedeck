import type { SimModule } from "@iracedeck/plugin-runtime";

/** A Telemetry Snapshot section whose headline reads the state its own reader returned. */
export function stateSection<T>(
  read: () => T,
  headline: (state: T) => readonly (readonly [string, string])[],
): SimModule["stateSection"] {
  return { read, headline: (state) => headline(state as T) };
}
