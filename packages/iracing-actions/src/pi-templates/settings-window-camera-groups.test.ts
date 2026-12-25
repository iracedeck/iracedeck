import { CAMERA_CATALOG_KEY } from "@iracedeck/app-constants";
import { renderPartial } from "@iracedeck/pi-components/testing";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { SETTINGS_WINDOW_PAGE } from "./action-templates.test-support.js";

/**
 * Where the settings window shows the camera catalog (#1653): a Camera Groups
 * card on the Cameras tab (#1987), full width, since a broadcaster's catalog
 * runs to hundreds of names. The partial renders only
 * when the flag reaches ITS include, which the page evaluates in its own scope,
 * so the flag must be passed there (`camera-groups-partial.test.ts` in
 * pi-components holds the partial itself).
 */
const source = readFileSync(SETTINGS_WINDOW_PAGE, "utf-8");

const CARD =
  "<%- include('accordion', { title: 'Camera Groups', content: include('camera-groups', { settingsWindow: true }), settingsWindow: true }) %>";

describe("the Camera Groups card (#1653)", () => {
  const pane = (id: string): string => {
    const start = source.indexOf(`id="pane-${id}"`);

    return source.slice(start, source.indexOf("</section>", start));
  };

  it("is on the Cameras tab, passing settingsWindow into THIS include (#1987)", () => {
    expect(pane("cameras")).toContain(CARD);
    expect(pane("general")).not.toContain("camera-groups");
  });

  it("has its tab before Delays, which keeps the Replay card (#1987)", () => {
    const panes = Array.from(source.matchAll(/class="sw-nav-item[^"]*" data-pane="([a-z-]+)"/g), (m) => m[1]);

    expect(panes.indexOf("cameras")).toBe(panes.indexOf("delays") - 1);
    expect(pane("delays")).toContain("include('global-common-replay')");
  });

  it("appears exactly once on the page", () => {
    expect(source.split("include('camera-groups'").length - 1).toBe(1);
  });

  it("sits in a full-width grid", () => {
    const cameras = pane("cameras");

    expect(cameras.slice(0, cameras.indexOf(CARD))).toMatch(/<div class="sw-grid single">\s*$/);
  });

  it("renders the catalog list when included as the page includes it", () => {
    expect(renderPartial("camera-groups", { settingsWindow: true })).toContain(
      `<ird-camera-catalog-list catalog="${CAMERA_CATALOG_KEY}">`,
    );
  });
});
