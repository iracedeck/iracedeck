import { dataUriToSvg, type KeyLook } from "@iracedeck/deck-core";
import { one } from "@iracedeck/sim-contract";
import { simState } from "@iracedeck/sim-contract/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { textsOf } from "./deck-events.test-support.js";
import { NeutralDeck } from "./neutral-deck.test-support.js";
import { drawKeyFace, staticKeyView } from "./static-key.js";

const ICON = `<svg viewBox="0 0 144 144"><desc>{"colors":{"backgroundColor":"#111111"},"title":{"text":"ITS OWN"}}</desc><rect fill="{{backgroundColor}}"/></svg>`;
const FACE = { iconSvg: ICON, title: "TWO\nLINES" };
const LOOK: KeyLook = { bindingMissing: false };

let deck: NeutralDeck;

beforeEach(async () => {
  deck = await NeutralDeck.start();
});

afterEach(() => deck.stop());

const drawnAs = (look: KeyLook): string => dataUriToSvg(drawKeyFace(FACE, look));

describe("drawKeyFace", () => {
  it("draws the title of the mode until the user writes another", () => {
    expect(textsOf(drawnAs(LOOK))).toEqual(["TWO", "LINES"]);
    expect(textsOf(drawnAs({ ...LOOK, titleOverrides: { titleText: "MINE" } as never }))).toEqual(["MINE"]);
  });

  it("follows the key's colours, and warns when a binding is missing (#612)", () => {
    const drawn = drawnAs({ colorOverrides: { backgroundColor: "#123456" }, bindingMissing: true });

    expect(drawn).toContain("#123456");
    expect(drawn).toContain("<polygon");
    expect(drawnAs(LOOK)).not.toContain("<polygon");
  });
});

describe("staticKeyView", () => {
  const view = staticKeyView<{ mode: string }>({
    readSettings: () => ({ mode: "left" }),
    needs: () => one("view.lookLeft"),
    face: () => FACE,
  });

  it("shows the same whatever the sim says, so that no update of the sim draws it", () => {
    expect(
      [null, simState({}), simState({ car: { fuelLevel: 3 } as never })].map((ird) => view.view(ird, {}, null)),
    ).toEqual([null, null, null]);
  });
});
