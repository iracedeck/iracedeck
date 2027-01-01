// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";

import { CalloutTestModeNote } from "./callout-test-mode-note.js";

type Box = HTMLElement & { value?: unknown };

/** What sdpi does when a checkbox's value changes: set it, then dispatch `valuechange` on the box. */
function setValue(box: Box, value: unknown): void {
  box.value = value;
  box.dispatchEvent(new Event("valuechange"));
}

describe("ird-callout-test-mode-note (#2200)", () => {
  beforeEach(() => {
    while (document.body.firstChild) document.body.removeChild(document.body.firstChild);
  });

  function mount(): { box: Box; note: HTMLElement } {
    document.body.innerHTML =
      '<sdpi-checkbox setting="raceEngineerCalloutTestMode" global></sdpi-checkbox>' +
      "<ird-callout-test-mode-note hidden>note</ird-callout-test-mode-note>" +
      '<sdpi-checkbox setting="calloutEnabledFlagGreen" global default="true"></sdpi-checkbox>';

    return {
      box: document.querySelector('[setting="raceEngineerCalloutTestMode"]')!,
      note: document.querySelector("ird-callout-test-mode-note")!,
    };
  }

  it("is registered", () => {
    expect(customElements.get("ird-callout-test-mode-note")).toBe(CalloutTestModeNote);
  });

  it("appears and goes with the checkbox, as a click, another window or the initial load changes it", () => {
    const { box, note } = mount();

    expect(note.hidden).toBe(true);

    setValue(box, true);
    expect(note.hidden).toBe(false);

    setValue(box, false);
    expect(note.hidden).toBe(true);
  });

  it("stays hidden on a page without the checkbox", () => {
    document.body.innerHTML = "<ird-callout-test-mode-note>note</ird-callout-test-mode-note>";

    expect(document.querySelector<HTMLElement>("ird-callout-test-mode-note")!.hidden).toBe(true);
  });

  it("stops following the checkbox once disconnected", () => {
    const { box, note } = mount();

    note.remove();
    setValue(box, true);

    expect(note.hidden).toBe(true);
  });
});
