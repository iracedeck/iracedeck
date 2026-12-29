/**
 * Tests for user-entered title template resolution (issue #899).
 *
 * What the combined context answers is `template-context.test.ts`'s; that
 * iRacing's own templates render what they always did is pinned by
 * `@iracedeck/deck-iracing`'s template-golden.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeSimConnection, type FakeSimConnection } from "./fake-sim-connection.test-support.js";
import { _resetSimConnection, initializeSimConnection } from "./sim-connection.js";
import { resolveTitleTemplate, titleHasTemplate } from "./title-template.js";

describe("titleHasTemplate", () => {
  it("returns false for undefined", () => {
    expect(titleHasTemplate(undefined)).toBe(false);
  });

  it("returns false for plain text", () => {
    expect(titleHasTemplate("NEXT CAR")).toBe(false);
  });

  it("returns true for text containing a placeholder", () => {
    expect(titleHasTemplate("CAR {{track_ahead.car_number}}")).toBe(true);
  });
});

describe("resolveTitleTemplate", () => {
  let sim: FakeSimConnection;

  beforeEach(() => {
    sim = createFakeSimConnection();
    initializeSimConnection(sim.connection);
  });

  afterEach(() => _resetSimConnection());

  it("does not consult the connection for text without {{", () => {
    const templateContext = vi.spyOn(sim.connection, "templateContext");

    expect(resolveTitleTemplate("Plain")).toBe("Plain");
    expect(templateContext).not.toHaveBeenCalled();
  });

  it("resolves placeholders and expressions against the sim's variables", () => {
    sim.setVariables({ "track_ahead.car_number": 34 });

    expect(resolveTitleTemplate("CAR {{track_ahead.car_number}}")).toBe("CAR 34");
    expect(resolveTitleTemplate("{{= track_ahead.car_number + 1 }}")).toBe("35");
  });

  it("renders variables empty and keeps a syntax error as typed when the sim has no context", () => {
    expect(resolveTitleTemplate("v={{telemetry.Speed}}")).toBe("v=");
    expect(resolveTitleTemplate("{{= self.position + }}")).toBe("{{= self.position + }}");
  });

  it("renders variables empty before any sim connection exists", () => {
    _resetSimConnection();

    expect(resolveTitleTemplate("v={{telemetry.Speed}}")).toBe("v=");
  });
});
