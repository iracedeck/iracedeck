/**
 * The commands of iRacing's table that act on the program and not on the car,
 * the replay or the camera (#714): its own screen, recordings and textures.
 */
import { getKeyboard, type IntentSenders, type StartedHold } from "@iracedeck/deck-core";
import { CameraState, hasFlag } from "@iracedeck/iracing-sdk";
import type { SendOptions, SendOutcome } from "@iracedeck/sim-contract";

import type { IRACING_ROUTES } from "./intent-routes.js";
import { getCommands, getController } from "./sdk-singleton.js";

type Senders = IntentSenders<typeof IRACING_ROUTES>;

const outcomeOf = (isSent: boolean): SendOutcome => (isSent ? "sent" : "not-sent");

const send = (command: () => boolean) => (): SendOutcome => outcomeOf(command());

/** iRacing takes every camera flag at once, so the others go out as they are; with no telemetry nobody knows them. */
function toggleReplayControls(): SendOutcome {
  const state = getController().getCurrentTelemetry()?.CamCameraState;

  if (state === undefined) return "not-sent";

  const { camera } = getCommands();

  return outcomeOf(hasFlag(state, CameraState.UIHidden) ? camera.showUI(state) : camera.hideUI(state));
}

/** iRacing's own key, which its options can't change. */
const ESCAPE = { key: "escape", code: "Escape" } as const;

async function pressEscape({ press }: SendOptions): Promise<SendOutcome | StartedHold> {
  const keyboard = getKeyboard();

  if (press !== "hold") return outcomeOf(await keyboard.sendKeyCombination(ESCAPE));

  if (!(await keyboard.pressKeyCombination(ESCAPE))) return "not-sent";

  return { release: async () => void (await keyboard.releaseKeyCombination(ESCAPE)) };
}

export const SIM_APP_SENDERS = {
  "interface.toggleReplayControls": toggleReplayControls,
  "interface.escape": pressEscape,
  "media.toggleVideo": send(() => getCommands().videoCapture.toggle()),
  "media.toggleVideoTimer": send(() => getCommands().videoCapture.showTimer()),
  "media.takeScreenshot": send(() => getCommands().videoCapture.screenshot()),
  "media.reloadAllTextures": send(() => getCommands().texture.reloadAll()),
  "media.reloadCarTextures": send(() => getCommands().texture.reloadCar(0)),
  "telemetry.startRecording": send(() => getCommands().telem.start()),
  "telemetry.stopRecording": send(() => getCommands().telem.stop()),
  "telemetry.restartRecording": send(() => getCommands().telem.restart()),
} satisfies Pick<Senders, Extract<keyof Senders, `${"interface" | "media" | "telemetry"}.${string}`>>;
