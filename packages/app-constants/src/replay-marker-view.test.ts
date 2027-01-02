import { describe, expect, it } from "vitest";

import { DEFAULT_REPLAY_MARKER_VIEW, parseReplayMarkerView, REPLAY_MARKER_VIEWS } from "./replay-marker-view.js";

describe("parseReplayMarkerView (issue #2023)", () => {
  it("passes the three views through", () => {
    for (const view of REPLAY_MARKER_VIEWS) expect(parseReplayMarkerView(view)).toBe(view);
  });

  it.each([undefined, null, "CAR", "camera", true, 1])("reads %s as the default, which keeps the camera", (value) => {
    expect(DEFAULT_REPLAY_MARKER_VIEW).toBe("keep");
    expect(parseReplayMarkerView(value)).toBe("keep");
  });
});
