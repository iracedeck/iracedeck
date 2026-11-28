/**
 * A pass-through stand-in for `BaseAction`'s dial-screen funnel (#1670), for
 * the dial surface tests.
 *
 * A surface draws through its host's `setDialImage` / `setDialNameCard`, which
 * the owning action wires to `BaseAction`'s members of the same names. In a
 * surface test the host is built by hand, and in an action test
 * `@iracedeck/deck-core` is mocked, so neither has the real funnel. These
 * members forward to the context exactly as the real funnel does today — the
 * frame unchanged to `setDialCanvas` where the context has a dial canvas, the
 * name card to `setImage` only where the canvas has one — so every assertion
 * on `action.setDialCanvas` and `action.setImage` holds as it did before the
 * funnel. The real funnel is tested in deck-core (`base-action.test.ts`).
 *
 * The functions use no `this`, so a member can be passed along or destructured.
 *
 * ## Using it
 *
 * In a host built by hand:
 *
 * ```typescript
 * import { passThroughDialFunnel } from "<path to shared>/dial-funnel.test-support.js";
 *
 * const host = { ...passThroughDialFunnel(), tapBinding: vi.fn(), … };
 * ```
 *
 * From inside a hoisted `vi.mock("@iracedeck/deck-core", …)` factory, import
 * it dynamically in the factory itself. A factory runs when the mocked module
 * is first imported, which can be before the test file's own static imports
 * are evaluated, so it must not reach for one of them:
 *
 * ```typescript
 * vi.mock("@iracedeck/deck-core", async () => {
 *   const { passThroughDialFunnel } = await import("<path to shared>/dial-funnel.test-support.js");
 *   const funnel = passThroughDialFunnel();
 *
 *   return {
 *     ConnectionStateAwareAction: class MockConnectionStateAwareAction {
 *       // …
 *       setDialImage = funnel.setDialImage;
 *       setDialNameCard = funnel.setDialNameCard;
 *     },
 *   };
 * });
 * ```
 *
 * A static import of this module from the same test file is safe too, in any
 * order, because it imports nothing at run time: its only import from
 * `@iracedeck/deck-core` is type-only and erased, so loading it never loads
 * the module being mocked and never reads a name the mock lacks. Its test
 * holds that on the source, so keep it that way.
 */
import type { DialCanvasId, IDeckActionContext } from "@iracedeck/deck-core";

/**
 * Which dial profiles have a name card. Mirrors deck-core's `DIAL_NAME_CARD`,
 * copied rather than imported because many action tests mock
 * `@iracedeck/deck-core` with a factory that defines no `DIAL_NAME_CARD`, and
 * importing the real module from inside such a factory would load the module
 * being mocked. The `Record<DialCanvasId, boolean>` type keeps it exhaustive
 * at compile time, and `dial-funnel.test-support.test.ts` holds it equal to
 * the real record, so the copy cannot drift.
 */
export const PASS_THROUGH_DIAL_NAME_CARD: Readonly<Record<DialCanvasId, boolean>> = Object.freeze({
  "sd-plus-strip": true,
  "stream-dock-knob": false,
});

/** The two members of `BaseAction`'s dial-screen funnel, as a dial surface's host carries them. */
export interface DialFunnel {
  setDialImage(action: IDeckActionContext, image: string): Promise<void>;
  setDialNameCard(action: IDeckActionContext, image: string): void;
}

/**
 * A fresh pass-through dial funnel: its members forward to the context as
 * `BaseAction.setDialImage` and `BaseAction.setDialNameCard` do. A name-card
 * rejection is swallowed, as the real funnel's debug log does.
 */
export function passThroughDialFunnel(): DialFunnel {
  return {
    setDialImage: async (action: IDeckActionContext, image: string): Promise<void> => {
      if (!action.dialCanvas()) return;

      await action.setDialCanvas(image);
    },
    setDialNameCard: (action: IDeckActionContext, image: string): void => {
      const canvas = action.dialCanvas();

      if (!canvas || !PASS_THROUGH_DIAL_NAME_CARD[canvas.id]) return;

      action.setImage(image).catch(() => {});
    },
  };
}
