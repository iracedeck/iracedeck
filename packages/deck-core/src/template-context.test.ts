import { resolveTemplate, type TemplateContext, templateContextFromMaps } from "@iracedeck/template-engine";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createFakeSimConnection, type FakeSimConnection } from "./fake-sim-connection.test-support.js";
import { _resetSimConnection, initializeSimConnection } from "./sim-connection.js";
import { getTemplateContext, resolveDisplayTemplate } from "./template-context.js";
import { _resetTemplateNamespaces, registerTemplateNamespace } from "./template-namespace-registry.js";

const boom = () => {
  throw new Error("boom");
};
const THROWING: TemplateContext = { display: boom, raw: boom };

let sim: FakeSimConnection;
let logger: { trace: unknown; debug: unknown; info: unknown; warn: unknown; error: ReturnType<typeof vi.fn> };

function resolve(text: string): string {
  return resolveTemplate(text, getTemplateContext());
}

beforeEach(() => {
  sim = createFakeSimConnection();
  logger = { trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
});

afterEach(() => {
  _resetSimConnection();
  _resetTemplateNamespaces();
});

function install(): void {
  initializeSimConnection(sim.connection, { logger: logger as never });
}

describe("getTemplateContext", () => {
  it("before a sim exists, renders the sim's variables empty and the deck's own resolved", () => {
    registerTemplateNamespace("clock", { context: templateContextFromMaps({ now: "12:00" }) });

    expect(resolve("[{{self.name}}] {{clock.now}}")).toBe("[] 12:00");
  });

  it("answers the sim's namespaces and the deck's in one template", () => {
    install();
    sim.setVariables({ "self.position": 3 });
    registerTemplateNamespace("clock", { context: templateContextFromMaps({ now: "12:00" }, { now: 12 }) });

    expect(resolve("P{{self.position}} {{clock.now}} {{= self.position + clock.now }}")).toBe("P3 12:00 15");
  });

  it("keeps the deck's own while the sim has no context", () => {
    install();
    registerTemplateNamespace("clock", { context: templateContextFromMaps({ now: "12:00" }) });

    expect(resolve("[{{self.name}}] {{clock.now}}")).toBe("[] 12:00");
  });

  it("answers nothing the sim's context holds outside the names it claimed", () => {
    install();
    sim.setVariables({ "self.name": "Player", "other.name": "Stray" });

    expect(resolve("{{self.name}}[{{other.name}}]")).toBe("Player[]");
  });

  it("asks the sim for its context once, and only when a path of the sim's is read", () => {
    install();
    registerTemplateNamespace("clock", { context: templateContextFromMaps({ now: "12:00" }) });
    const templateContext = vi.spyOn(sim.connection, "templateContext");

    resolve("{{clock.now}} {{nope.x}}");
    expect(templateContext).not.toHaveBeenCalled();

    resolve("{{self.name}} {{self.position}} {{telemetry.Speed}}");
    expect(templateContext).toHaveBeenCalledOnce();
  });

  it("matches a name registered for any case however it is typed, and hands on the path as typed", () => {
    install();
    const context = { display: (path: string) => path, raw: (path: string) => ({ found: true, value: path }) };
    registerTemplateNamespace("ird", { context, anyCase: true });
    registerTemplateNamespace("clock", { context });

    expect(resolve("{{ird.Race.x}} {{IRD.race.X}} {{= Ird.a.B }} [{{Clock.x}}]")).toBe("Race.x race.X a.B []");
  });

  it("resolves the sim's part against a context the caller built, beside the deck's own", () => {
    install();
    sim.setVariables({ "self.name": "At the tick" });
    registerTemplateNamespace("clock", { context: templateContextFromMaps({ now: "12:00" }) });
    const templateContext = vi.spyOn(sim.connection, "templateContext");
    const atThePress = templateContextFromMaps({ "self.name": "At the press" });

    expect(resolveTemplate("{{self.name}} {{clock.now}}", getTemplateContext(atThePress))).toBe("At the press 12:00");
    expect(templateContext).not.toHaveBeenCalled();
  });

  describe("a throw", () => {
    it("from the sim's templateContext() renders its variables empty", () => {
      sim.connection.templateContext = boom;
      install();

      expect(resolve("v={{telemetry.Speed}} {{= self.x + }}")).toBe("v= {{= self.x + }}");
      expect(logger.error).toHaveBeenCalledOnce();
    });

    it("from one lookup leaves the rest of the template resolved", () => {
      install();
      const values = templateContextFromMaps({ "telemetry.Speed": "61" });
      sim.state.context = {
        display: (path) => (path.startsWith("self.") ? boom() : values.display(path)),
        raw: boom,
      };
      registerTemplateNamespace("clock", { context: templateContextFromMaps({ now: "12:00" }) });
      registerTemplateNamespace("broken", { context: THROWING });

      expect(resolve("[{{self.name}}{{broken.x}}{{= broken.x }}] {{telemetry.Speed}} {{clock.now}}")).toBe(
        "[] 61 12:00",
      );
    });

    it("on every lookup is reported once, under the namespace as registered", () => {
      install();
      registerTemplateNamespace("broken", { context: THROWING, anyCase: true });

      for (let i = 0; i < 50; i++) resolve("{{broken.a}} {{BROKEN.b}} {{= broken.c }}");

      expect(logger.error).toHaveBeenCalledOnce();
      expect(String(logger.error.mock.calls[0][0])).toContain("templateNamespace:broken");
    });

    it("before the sim connection exists is still reported once it does", () => {
      registerTemplateNamespace("broken", { context: THROWING });
      expect(resolve("[{{broken.a}}]")).toBe("[]");

      install();
      resolve("{{broken.a}}");
      expect(logger.error).toHaveBeenCalledOnce();
    });
  });
});

describe("resolveDisplayTemplate", () => {
  it("has a source while the sim has a context, whatever the text reads", () => {
    install();
    sim.setVariables({ "telemetry.Speed": 61 });

    expect(resolveDisplayTemplate("Speed: {{telemetry.Speed}}")).toEqual({ text: "Speed: 61", hasSource: true });
    expect(resolveDisplayTemplate("plain")).toEqual({ text: "plain", hasSource: true });
  });

  it("has none without the sim's context", () => {
    install();

    expect(resolveDisplayTemplate("Speed: {{telemetry.Speed}}")).toEqual({ text: "Speed: ", hasSource: false });
    expect(resolveDisplayTemplate("{{nope.x}}").hasSource).toBe(false);
  });

  it("has one without the sim when a lookup reaches a namespace that lives without it", () => {
    install();
    registerTemplateNamespace("clock", { context: templateContextFromMaps({ now: "12:00" }) });

    expect(resolveDisplayTemplate("{{clock.now}}")).toEqual({ text: "12:00", hasSource: true });
    expect(resolveDisplayTemplate("{{= empty(clock.nope) ? 'x' : 'y' }}")).toEqual({ text: "x", hasSource: true });
    expect(resolveDisplayTemplate("{{self.name}}").hasSource).toBe(false);
  });

  it("a namespace the sim feeds is no source of its own", () => {
    install();
    registerTemplateNamespace("ird", { context: templateContextFromMaps({ x: "1" }), fedBySim: true });

    expect(resolveDisplayTemplate("{{ird.x}}").hasSource).toBe(false);

    sim.setVariables({});
    expect(resolveDisplayTemplate("{{ird.x}}")).toEqual({ text: "1", hasSource: true });
  });

  it("asks the sim for its context once", () => {
    install();
    const templateContext = vi.spyOn(sim.connection, "templateContext");

    resolveDisplayTemplate("{{self.name}} {{telemetry.Speed}}");
    expect(templateContext).toHaveBeenCalledOnce();
  });
});
