/**
 * Every template a user can have written keeps what it shows (#1736).
 *
 * `corpus.json` holds every variable and example the website documents, plus
 * the resolver's edge cases, and `expected.json` what each one rendered before
 * the template engine left `@iracedeck/iracing-sdk`. The titles go the way a
 * user's title goes: deck-core's `resolveTitleTemplate`, over a real
 * `SimIRacingConnection` on a fake controller.
 *
 * `expected.json` is never regenerated, and this test has no mode that would:
 * a difference is a template that changed on a user's key.
 */
import { _resetSimConnection, initializeSimConnection, resolveTitleTemplate } from "@iracedeck/deck-core";
import {
  buildTemplateContextFromData,
  type SDKController,
  type SessionInfo,
  type TelemetryData,
} from "@iracedeck/iracing-sdk";
import { resolveTemplate, type TemplateContext } from "@iracedeck/template-engine";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { SimIRacingConnection } from "./sim-iracing-connection.js";

interface GoldenFixture {
  name: string;
  telemetry: TelemetryData | null;
  sessionInfo: SessionInfo | null;
  livePositions: number[] | null;
}

interface GoldenColumns {
  /** deck-core's `resolveTitleTemplate`, one entry per fixture, connected. */
  title: string[];
  /** The same with the controller holding no context. */
  disconnected: string;
  /** `resolveTemplate` over the iRacing context on its own, one entry per fixture. */
  raw: string[];
}

function readGolden<T>(file: string): T {
  return JSON.parse(readFileSync(join(import.meta.dirname, "__fixtures__", "template-golden", file), "utf8")) as T;
}

const fixtures = readGolden<GoldenFixture[]>("fixtures.json");
const corpus = readGolden<string[]>("corpus.json");
const expected = readGolden<Record<string, GoldenColumns>>("expected.json");

/** Corpus paths that reach an array or an object, which no template can show. */
const NOT_A_SINGLE_VALUE = new Set([
  "{{telemetry.CarIdxPosition}}",
  "{{sessionInfo.DriverInfo}}",
  "{{sessionInfo.DriverInfo.Drivers}}",
]);

/** The context as `SDKController` builds it: the live order comes from a provider. */
function contextOf(fixture: GoldenFixture): TemplateContext {
  return buildTemplateContextFromData(fixture.telemetry, fixture.sessionInfo, () => fixture.livePositions);
}

/** Every corpus template through the title path, with `context` as the controller's. */
function titlesOver(context: TemplateContext | null): string[] {
  const controller = {
    getConnectionStatus: () => context !== null,
    subscribe: () => {},
    unsubscribe: () => {},
    getCurrentTemplateContext: () => context,
  } as unknown as SDKController;

  _resetSimConnection();
  initializeSimConnection(new SimIRacingConnection(controller));

  return corpus.map((template) => resolveTitleTemplate(template));
}

describe("templates render what they did before the engine moved (#1736)", () => {
  afterEach(() => _resetSimConnection());

  it.each(fixtures.map((fixture, index) => [fixture.name, fixture, index] as const))(
    "%s: a title",
    (_name, fixture, index) => {
      expect(titlesOver(contextOf(fixture))).toEqual(corpus.map((template) => expected[template].title[index]));
    },
  );

  it.each(fixtures.map((fixture, index) => [fixture.name, fixture, index] as const))(
    "%s: the iRacing context on its own",
    (_name, fixture, index) => {
      const context = contextOf(fixture);

      expect(corpus.map((template) => resolveTemplate(template, context))).toEqual(
        corpus.map((template) => expected[template].raw[index]),
      );
    },
  );

  it("a title while iRacing is not connected", () => {
    expect(titlesOver(null)).toEqual(corpus.map((template) => expected[template].disconnected));
  });

  describe("the golden file compares something", () => {
    it("holds one entry per corpus template and one output per fixture", () => {
      expect(new Set(corpus).size).toBe(corpus.length);
      expect(Object.keys(expected).sort()).toEqual([...corpus].sort());

      for (const columns of Object.values(expected)) {
        expect(columns.title).toHaveLength(fixtures.length);
        expect(columns.raw).toHaveLength(fixtures.length);
      }
    });

    it("has outputs in every column", () => {
      const templated = corpus.filter((template) => template.includes("{{")).map((template) => expected[template]);

      for (const index of fixtures.keys()) {
        expect(templated.some((columns) => columns.title[index] !== "")).toBe(true);
        expect(templated.some((columns) => columns.raw[index] !== "")).toBe(true);
      }

      expect(templated.some((columns) => columns.disconnected !== "")).toBe(true);
    });

    it("gives every documented variable a value in some fixture", () => {
      const blank = corpus.filter(
        (template) =>
          /^\{\{(telemetry|sessionInfo)\.[A-Za-z0-9_.]+\}\}$/.test(template) &&
          !NOT_A_SINGLE_VALUE.has(template) &&
          expected[template].title.every((output) => output === ""),
      );

      expect(blank).toEqual([]);
    });

    it("keeps a parse error as typed, and renders an unknown variable empty", () => {
      const parseError = "{{= self.position + }}";

      expect(expected[parseError].title.every((output) => output === parseError)).toBe(true);
      expect(expected[parseError].disconnected).toBe(parseError);
      expect(expected["{{self.nope}}"].title.every((output) => output === "")).toBe(true);
    });
  });
});
