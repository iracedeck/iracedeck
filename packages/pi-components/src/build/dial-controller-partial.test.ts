import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

/**
 * `dial-controller.ejs`, the view switch every dial Property Inspector shares
 * (#1329), run as a PI loads it — the controller resolution it once carried is
 * installed by the bundle since #1813 and tested in `components/sdpi-client.test.ts`;
 * and the partials themselves, none of which may carry a dial view (#1013). How the action
 * templates use them — which include the partial, and what a knob-shaped PI
 * compiles to — is held by `iracing-actions`' `src/pi-templates/dial-pi-knob-gating.test.ts`,
 * beside the templates (#1375).
 */
const partialsDir = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../partials");

describe("dial partials (#1013)", () => {
  it("finds no dial view inside a partial, which iracing-actions' template scan cannot see", () => {
    const withDialView = readdirSync(partialsDir)
      .filter((file) => file.endsWith(".ejs"))
      .filter((file) => readFileSync(path.join(partialsDir, file), "utf-8").includes('id="dial-settings"'));

    expect(withDialView).toEqual([]);
  });

  describe("the shared view switch behaves as each local copy did (#1329)", () => {
    type ControllerWindow = {
      irdResolveController?: () => Promise<"Encoder" | "Keypad" | null>;
      irdApplyDialView?: () => void;
    };

    type StubDocument = {
      getElementById: (id: string) => unknown;
      querySelectorAll: (selector: string) => { classList: { add: (c: string) => void } }[];
      hidden: Map<string, boolean>;
    };

    /** The three sections the view switch toggles, each with a `hidden` flag the stub classList writes. */
    function stubDocument(): StubDocument {
      const hidden = new Map([
        ["keypad-settings", false],
        ["keypad-appearance", false],
        ["dial-settings", true],
        ["keypad-only-item", false],
      ]);

      return {
        hidden,
        querySelectorAll: (selector: string) =>
          selector === "[data-keypad-only]"
            ? [{ classList: { add: (c: string) => c === "hidden" && hidden.set("keypad-only-item", true) } }]
            : [],
        getElementById: (id: string) =>
          hidden.has(id)
            ? {
                classList: {
                  add: (c: string) => c === "hidden" && hidden.set(id, true),
                  remove: (c: string) => c === "hidden" && hidden.set(id, false),
                },
              }
            : null,
      };
    }

    /** The partial without its EJS comment, whose prose names `<script>` and the resolver itself. */
    function partialMarkup(): string {
      return readFileSync(path.join(partialsDir, "dial-controller.ejs"), "utf-8").replace(/<%#[\s\S]*?%>/g, "");
    }

    /** Runs the partial's own `<script>` against a stub page, the way a PI loads it. */
    function loadPartial(win: ControllerWindow, doc: StubDocument = stubDocument()): ControllerWindow {
      const script = /<script>([\s\S]*?)<\/script>/.exec(partialMarkup())?.[1];

      expect(script).toBeDefined();
      new Function("window", "document", script ?? "")(win, doc);

      return win;
    }

    it("no longer defines irdResolveController, which pi-components.js installs on load since #1813", () => {
      // The resolver's behaviour is held beside it, in `components/sdpi-client.test.ts`.
      expect(partialMarkup()).not.toMatch(/irdResolveController/);
      expect(loadPartial({}).irdResolveController).toBeUndefined();
    });

    it("leaves a resolver the bundle installed in place", () => {
      const installed = async (): Promise<"Encoder"> => "Encoder";

      expect(loadPartial({ irdResolveController: installed }).irdResolveController).toBe(installed);
    });

    it("applies the dial view: hides both keypad sections and every keypad-only item, and shows the dial's", () => {
      const doc = stubDocument();

      loadPartial({}, doc).irdApplyDialView?.();

      expect(Object.fromEntries(doc.hidden)).toEqual({
        "keypad-settings": true,
        "keypad-appearance": true,
        "dial-settings": false,
        "keypad-only-item": true,
      });
    });
  });
});
