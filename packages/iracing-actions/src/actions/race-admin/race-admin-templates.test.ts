/** What a Race Admin message says, over the real deck-core and a state the test sets (#2147). */
import { _resetSimConnection } from "@iracedeck/deck-core";
import { createFakeSimConnection, initializeSimConnection } from "@iracedeck/deck-core/testing";
import type { SDKController } from "@iracedeck/iracing-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { NeutralDeck } from "../../shared/neutral-deck.test-support.js";
import { buildAdminCommand } from "./race-admin-commands.js";

let deck: NeutralDeck;

/** No telemetry of the sim's own: the names under test don't need any. */
const controller = {
  getCurrentTelemetry: () => null,
  getSessionInfo: () => null,
  getCurrentTemplateContext: () => null,
} as unknown as SDKController;

const say = (message: string): string | null =>
  buildAdminCommand("message-all", { message } as Parameters<typeof buildAdminCommand>[1], null, controller);

beforeEach(async () => {
  initializeSimConnection(createFakeSimConnection().connection);
  deck = await NeutralDeck.start();
});

afterEach(() => {
  deck.stop();
  _resetSimConnection();
});

describe("a Race Admin message", () => {
  it("fills in the neutral values as they are at the press", () => {
    deck.state({ session: { timeRemaining: 125 } });
    const first = say("Start in {{ird.session.timeRemaining}}");

    deck.state({ session: { timeRemaining: 60 } });

    expect(first).toContain("Start in 2:05");
    expect(say("Start in {{= ird.session.timeRemaining }} s")).toContain("Start in 60 s");
  });
});
