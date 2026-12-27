// @vitest-environment jsdom
import { partialsDir, piTemplatePlugin } from "@iracedeck/pi-components/build";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/** The slice of the DOM these tests use; the package's tsconfig has no DOM lib. */
interface PiElement {
  value?: string;
  textContent: string | null;
  classList: { contains(name: string): boolean };
  dispatchEvent(event: unknown): boolean;
  querySelector(selector: string): PiElement | null;
}

const dom = globalThis as unknown as {
  window: Record<string, unknown>;
  document: { body: { innerHTML: string }; getElementById(id: string): PiElement | null };
  customElements: { get(name: string): unknown; define(name: string, ctor: unknown): void };
  HTMLElement: new () => object;
  Event: new (type: string) => unknown;
};

/** Compiles the action templates the way the plugin build does and returns this action's page. */
async function compile(): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), "pit-quick-actions-pi-"));

  try {
    const plugin = piTemplatePlugin({
      templatesDir: join(import.meta.dirname, ".."),
      outputDir: dir,
      partialsDir,
      version: "0.0.0-test",
    });
    const context = {
      addWatchFile: vi.fn(),
      warn: vi.fn(),
      info: vi.fn(),
      error: (message: string) => {
        throw new Error(message);
      },
    };

    await (plugin.generateBundle as (this: unknown) => unknown).call(context);

    return readFileSync(join(dir, "pit-quick-actions.html"), "utf-8");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("Pit Quick Actions Property Inspector (#1970)", () => {
  let body: string;
  let script: string;
  let polls: (() => void)[];

  beforeAll(async () => {
    const html = await compile();

    body = html.slice(html.indexOf("<body>") + "<body>".length, html.indexOf("</body>"));

    const own = [...body.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);

    script = own.find((source) => source.includes("KEYBOARD_MODES")) ?? "";

    if (!script) throw new Error("the page has no mode visibility script");

    // The script waits for sdpi-select before it wires anything.
    if (!dom.customElements.get("sdpi-select")) {
      dom.customElements.define("sdpi-select", class extends dom.HTMLElement {});
    }
  }, 60_000);

  beforeEach(() => {
    polls = [];
    dom.window.irdPoll = (callback: () => void) => polls.push(callback);
    dom.document.body.innerHTML = body;
  });

  function element(id: string): PiElement {
    const found = dom.document.getElementById(id);

    if (!found) throw new Error(`#${id} not rendered`);

    return found;
  }

  const bindingsShown = (): boolean => !element("key-bindings-section").classList.contains("hidden");

  /** Runs the page's script over a stored Mode ("" for a fresh key). */
  async function open(mode: string): Promise<void> {
    element("mode-select").value = mode;
    new Function(script)();
    await vi.waitFor(() => expect(polls).toHaveLength(1));
  }

  it("carries the Pit Summary binding row, hidden until a mode needs it", () => {
    expect(bindingsShown()).toBe(false);
    expect(
      element("key-bindings-section").querySelector('ird-key-binding[setting="pitQuickActionsPitSummary"]'),
    ).not.toBeNull();
  });

  it.each([
    ["", false],
    ["clear-all-checkboxes", false],
    ["windshield-tearoff", false],
    ["request-fast-repair", false],
    ["pit-summary", true],
  ])("opened on mode %j, shows the key bindings: %s", async (mode, shown) => {
    await open(mode);

    expect(bindingsShown()).toBe(shown);
  });

  it("follows the Mode, by its events and by the poll", async () => {
    await open("clear-all-checkboxes");

    element("mode-select").value = "pit-summary";
    element("mode-select").dispatchEvent(new dom.Event("change"));
    expect(bindingsShown()).toBe(true);

    element("mode-select").value = "windshield-tearoff";
    polls[0]();
    expect(bindingsShown()).toBe(false);
  });
});
