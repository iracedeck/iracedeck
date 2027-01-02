/**
 * The replay commands of iRacing's table (#714). What each one does is the
 * replay engine's; here an intent is paired with it, and what came of the
 * press put in the contract's words.
 */
import type { IntentSenders } from "@iracedeck/deck-core";
import {
  type CarIncidentCommand,
  type LapPressResult,
  pressAddMarker,
  pressDeleteMarker,
  pressJumpToFastestLap,
  pressJumpToRaceStart,
  pressMarkerStep,
  pressReplay,
  pressReplaySpeed,
  type ReplayKeyCommand,
  type ReplayKeyPress,
  type ReplayPressResult,
} from "@iracedeck/replay-engine";
import type { SendOptions, SendOutcome } from "@iracedeck/sim-contract";

import { reportFailedPress } from "./command-progress.js";
import type { IRACING_ROUTES } from "./intent-routes.js";

type Senders = IntentSenders<typeof IRACING_ROUTES>;

/** What came of a press, in the contract's words. */
export function outcomeOf(result: ReplayPressResult | LapPressResult): SendOutcome {
  switch (result.kind) {
    case "sent":
      return result.ok ? "sent" : "not-sent";
    case "started":
      return "sent";
    case "held":
      return "waiting";
    // Its jump back has gone out, and the command itself follows the landing.
    case "taking-over":
      return result.ok ? "waiting" : "not-sent";
    case "ignored":
    case "not-sent":
    case "refused":
      return "not-sent";
  }
}

function pressBy({ origin, steps }: SendOptions): ReplayKeyPress {
  return { origin: origin.contextId, repeat: origin.isRepeat, isDial: origin.isDial, steps };
}

const key =
  (command: ReplayKeyCommand) =>
  async (options: SendOptions): Promise<SendOutcome> =>
    outcomeOf(await pressReplay(command, pressBy(options)));

/**
 * What came of a press that jumps to a lap. One turned away behind another
 * never gets under way, so the gate has nothing to tell about it.
 */
function lapOutcome(result: LapPressResult, { origin }: SendOptions): SendOutcome {
  if (result.kind === "ignored") reportFailedPress(origin.contextId);

  return outcomeOf(result);
}

const fastestLap =
  (target: "viewed-car" | "always-my-car") =>
  (options: SendOptions): SendOutcome =>
    lapOutcome(pressJumpToFastestLap({ origin: options.origin.contextId, target }), options);

/**
 * A step to one car's incident. Nothing searches for one the record doesn't
 * hold, so that press never gets under way either, and its key shows so. A dial
 * turned past the last one just stays there, as it does at the last marker.
 */
const carIncident =
  (command: CarIncidentCommand) =>
  async (options: SendOptions): Promise<SendOutcome> => {
    const result = await pressReplay(command, pressBy(options));

    if (result.kind === "not-sent" && options.origin.isDial !== true) reportFailedPress(options.origin.contextId);

    return outcomeOf(result);
  };

const marker =
  (direction: "next" | "previous") =>
  async (options: SendOptions): Promise<SendOutcome> =>
    outcomeOf(await pressMarkerStep(direction, pressBy(options)));

export const REPLAY_SENDERS = {
  "replay.playPause": key("play-pause"),
  "replay.playBackward": key("play-backward"),
  "replay.stop": key("stop"),
  "replay.fastForward": key("fast-forward"),
  "replay.rewind": key("rewind"),
  "replay.slowMotion": key("slow-motion"),
  "replay.slowMotionRewind": key("slow-motion-rewind"),
  "replay.frameForward": key("frame-forward"),
  "replay.frameBackward": key("frame-backward"),
  "replay.speedUp": key("speed-increase"),
  "replay.speedDown": key("speed-decrease"),
  "replay.setSpeed": (options) =>
    Number.isFinite(options.value) ? outcomeOf(pressReplaySpeed(options.value, pressBy(options))) : "not-sent",
  "replay.reverse": key("reverse"),
  "replay.nextSession": key("next-session"),
  "replay.previousSession": key("prev-session"),
  "replay.nextLap": key("next-lap"),
  "replay.previousLap": key("prev-lap"),
  "replay.nextIncident": key("next-incident"),
  "replay.previousIncident": key("prev-incident"),
  "replay.viewedCar.incident.next": carIncident("next-viewed-car-incident"),
  "replay.viewedCar.incident.previous": carIncident("prev-viewed-car-incident"),
  "replay.myCar.incident.next": carIncident("next-my-incident"),
  "replay.myCar.incident.previous": carIncident("prev-my-incident"),
  "replay.jumpToBeginning": key("jump-to-beginning"),
  "replay.jumpToLive": key("jump-to-live"),
  "replay.jumpToViewedCarsFastestLap": fastestLap("viewed-car"),
  "replay.jumpToMyFastestLap": fastestLap("always-my-car"),
  "replay.jumpToRaceStart": (options) =>
    lapOutcome(pressJumpToRaceStart({ origin: options.origin.contextId }), options),
  "replay.nextMarker": marker("next"),
  "replay.previousMarker": marker("previous"),
  "replay.addMarker": ({ value }) => outcomeOf(pressAddMarker(value)),
  "replay.deleteMarker": ({ value }) => outcomeOf(pressDeleteMarker(value)),
} satisfies Pick<Senders, Extract<keyof Senders, `replay.${string}`>>;
