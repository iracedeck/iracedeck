import { type TemplateContext, templateContextFromMaps } from "@iracedeck/template-engine";

import type { OverlayFlag, SimConnection } from "./sim-connection.js";

/**
 * @internal A scriptable {@link SimConnection} for tests. Another package's
 * tests import it from `@iracedeck/deck-core/testing`, deck-core's own by
 * relative path; the main barrel does not carry it.
 */
export interface FakeSimConnection {
  connection: SimConnection;
  state: { connected: boolean; flags: OverlayFlag[]; context: TemplateContext | null };
  subscribers: Map<string, (isConnected: boolean) => void>;
  /** Delivers one tick to every subscriber. */
  tick(): void;
  /**
   * Makes the sim's template context answer these full paths and no other, in
   * placeholders and expressions alike.
   */
  setVariables(values: Record<string, string | number>): void;
}

export interface FakeSimConnectionOptions {
  /** Defaults to true. */
  connected?: boolean;
  /** The template namespaces the fake sim answers. Defaults to some of iRacing's. */
  templateNamespaces?: readonly string[];
}

export function createFakeSimConnection(options: FakeSimConnectionOptions = {}): FakeSimConnection {
  const { connected = true, templateNamespaces = ["self", "track_ahead", "telemetry"] } = options;
  const subscribers = new Map<string, (isConnected: boolean) => void>();
  const state: FakeSimConnection["state"] = { connected, flags: [], context: null };
  const connection: SimConnection = {
    isConnected: () => state.connected,
    subscribe: (id, onTick) => {
      subscribers.set(id, onTick);
    },
    unsubscribe: (id) => {
      subscribers.delete(id);
    },
    activeFlags: () => state.flags,
    templateNamespaces,
    templateContext: () => state.context,
  };

  return {
    connection,
    state,
    subscribers,
    tick: () => {
      for (const onTick of [...subscribers.values()]) onTick(state.connected);
    },
    setVariables: (values) => {
      const display = Object.fromEntries(Object.entries(values).map(([path, value]) => [path, String(value)]));

      state.context = templateContextFromMaps(display, values);
    },
  };
}
