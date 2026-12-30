import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import url from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The SimHub output mapping the website offers for import (#2193).
 *
 * Users bind the virtual buttons in iRacing by hand, so a role that moves to
 * another button presses the wrong control for everyone who has bound it, and
 * nothing tells them. The reference page's table records where each role is;
 * this holds the file to it. When it fails on a role that moved, put the role
 * back in the file rather than changing the table. A new role takes a free slot.
 */
const repoRoot = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..");
const website = path.join(repoRoot, "packages", "website");
const docs = path.join(website, "src", "content", "docs", "docs");

const DOWNLOAD_PATH = "/downloads/simhub/iRaceDeck-universal.shomapping";
const BUTTONS_PER_CONTROLLER = 128;
const CONTROLLERS = 3;

const mapping = JSON.parse(readFileSync(path.join(website, "public", DOWNLOAD_PATH), "utf8"));
const referencePage = readFileSync(path.join(docs, "reference", "simhub-mapping.md"), "utf8");
const keyBindingsPage = readFileSync(path.join(docs, "features", "key-bindings.md"), "utf8");

/** `ButtonId` counts from 0, SimHub's own list from 1. */
const mappedRoles = mapping.ControllerMapping.Buttons.filter((button) => button.TargetRole).map((button) => ({
  role: button.TargetRole,
  slot: button.ButtonId + 1,
}));

const tableRows = [...referencePage.matchAll(/^\| (.+?) \| (\d+) \| (\d+) \| (\d+) \| `(\w+)` \|$/gm)].map((match) => ({
  role: match[1],
  controller: Number(match[2]),
  button: Number(match[3]),
  slot: Number(match[4]),
}));

describe("the SimHub output mapping on the website", () => {
  it("has every role on the slot the reference table gives it", () => {
    const bySlot = (a, b) => a.slot - b.slot;

    expect(tableRows.map(({ role, slot }) => ({ role, slot })).sort(bySlot)).toEqual([...mappedRoles].sort(bySlot));
  });

  it("gives each role one slot, within three controllers", () => {
    expect(new Set(mappedRoles.map(({ role }) => role)).size).toBe(mappedRoles.length);
    expect(new Set(mappedRoles.map(({ slot }) => slot)).size).toBe(mappedRoles.length);
    expect(Math.max(...mappedRoles.map(({ slot }) => slot))).toBeLessThanOrEqual(CONTROLLERS * BUTTONS_PER_CONTROLLER);
  });

  it("names the controller and button each slot is on", () => {
    const wrong = tableRows.filter(
      ({ controller, button, slot }) =>
        controller !== Math.ceil(slot / BUTTONS_PER_CONTROLLER) ||
        button !== slot - (controller - 1) * BUTTONS_PER_CONTROLLER,
    );

    expect(wrong).toEqual([]);
  });

  it.each([
    ["key-bindings.md", keyBindingsPage],
    ["simhub-mapping.md", referencePage],
  ])("is offered for download, with the right number of roles, on %s", (_name, page) => {
    expect(existsSync(path.join(website, "public", DOWNLOAD_PATH))).toBe(true);
    expect(page).toContain(`href="${DOWNLOAD_PATH}"`);
    expect(page).toContain(`${mappedRoles.length} iRacing controls`);
  });
});
