import deleteIncidentSvg from "@iracedeck/icons/replay-markers/delete-incident.svg";
import deleteManualSvg from "@iracedeck/icons/replay-markers/delete-manual.svg";
import nextIncidentSvg from "@iracedeck/icons/replay-markers/next-incident.svg";
import nextManualSvg from "@iracedeck/icons/replay-markers/next-manual.svg";
import previousIncidentSvg from "@iracedeck/icons/replay-markers/previous-incident.svg";
import previousManualSvg from "@iracedeck/icons/replay-markers/previous-manual.svg";
import type { MarkerOrigin } from "@iracedeck/sim-contract";
import { describe, expect, it } from "vitest";

import { markerOriginCaption, originBadgeTemplateValues } from "./marker-origin.js";

const incident: MarkerOrigin = { kind: "incident", count: 2 };
const manual: MarkerOrigin = { kind: "manual" };

describe("marker-origin (#1854)", () => {
  it("captions both kinds", () => {
    expect(markerOriginCaption({ kind: "manual" })).toBe("MANUAL");
    expect(markerOriginCaption({ kind: "incident", count: 2 })).toBe("INCIDENT 2x");
    expect(markerOriginCaption({ kind: "incident", count: null })).toBe("INCIDENT");
  });

  it("fits the count into the band, shrinking a longer one", () => {
    const valuesFor = (count: number | null) => originBadgeTemplateValues({ kind: "incident", count }, "#e74c3c");

    expect(valuesFor(2)).toEqual({ value: "2x", valueFontSize: "23", valueY: "30.78", bandTextColor: "#ffffff" });
    expect(valuesFor(17)).toMatchObject({ value: "17x", valueFontSize: "17" });
    expect(valuesFor(null).value).toBe("INC");
  });

  it.each([
    ["#e74c3c", "#ffffff"], // the incident default
    ["#3498db", "#ffffff"], // the manual default
    ["#000000", "#ffffff"],
    ["#ffffff", "#1a1a1a"],
    ["#f6d34c", "#1a1a1a"],
    ["#ff0", "#1a1a1a"],
    ["tomato", "#ffffff"],
    [undefined, "#ffffff"],
  ])("on a band of %s the ink is %s", (band, ink) => {
    expect(originBadgeTemplateValues({ kind: "manual" }, band)).toEqual({ bandTextColor: ink });
  });

  // The real icons: every value placeholder in them is one the function fills.
  it.each([
    ["delete-incident", deleteIncidentSvg, incident],
    ["next-incident", nextIncidentSvg, incident],
    ["previous-incident", previousIncidentSvg, incident],
    ["delete-manual", deleteManualSvg, manual],
    ["next-manual", nextManualSvg, manual],
    ["previous-manual", previousManualSvg, manual],
  ])("%s draws exactly the values given, on a Graphic 2 band", (_name, svg, origin) => {
    const tokens = new Set([...svg.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]!));
    const values = [...tokens].filter((t) => t !== "graphic1Color" && t !== "graphic2Color");

    expect(tokens).toContain("graphic2Color");
    expect(values.sort()).toEqual(Object.keys(originBadgeTemplateValues(origin, "#e74c3c")).sort());
  });
});
