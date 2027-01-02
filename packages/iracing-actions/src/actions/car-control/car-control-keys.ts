/** What the key of each of Car Control's modes shows, and how it is drawn. */
import { getGlobalTitleSettings, type KeyLook, resolveTitleSettings, type SimKeyView } from "@iracedeck/deck-core";
import escapeIcon from "@iracedeck/icons/car-control/escape.svg";
import handbrakeIcon from "@iracedeck/icons/car-control/handbrake.svg";
import headlightFlashIcon from "@iracedeck/icons/car-control/headlight-flash.svg";
import pauseSimIcon from "@iracedeck/icons/car-control/pause-sim.svg";
import secondClutchIcon from "@iracedeck/icons/car-control/second-clutch.svg";
import secondDownShiftIcon from "@iracedeck/icons/car-control/second-down-shift.svg";
import secondUpShiftIcon from "@iracedeck/icons/car-control/second-up-shift.svg";
import tearOffVisorIcon from "@iracedeck/icons/car-control/tear-off-visor.svg";
import { one } from "@iracedeck/sim-contract";

import drsTemplate from "../../../icons/car-control-drs.svg";
import ignitionTemplate from "../../../icons/car-control-ignition.svg";
import pitLimiterTemplate from "../../../icons/car-control-pit-limiter.svg";
import pushToPassTemplate from "../../../icons/car-control-push-to-pass.svg";
import starterTemplate from "../../../icons/car-control-starter.svg";
import { generateToggleStateSvg, type ToggleState, toggleStateOf } from "../../icons/status-bar.js";
import { drawKeyFace, type KeyFace } from "../../shared/static-key.js";
import { ignitionArtwork, pitLimiterSpeedGraphic, starterArtwork } from "./car-control-artwork.js";
import { CAR_CONTROL_COMMANDS } from "./car-control-commands.js";
import type { CarControlSettings, CarControlType } from "./car-control-settings.js";
import { enterExitTowFace, enterExitTowLook } from "./enter-exit-tow.js";
import { displayedPitSpeedLimit } from "./pit-speed-display.js";
import { resolveWipersAndVisorCar, wipersAndVisorFace, wipersAndVisorNeeded } from "./wipers-and-visor.js";

/** Whether a flash has the Starter's badge lit now, or `null` while nothing flashes. */
export type StarterBadgeLit = boolean | null;

type ControlKeyView<Shown = unknown> = Pick<
  SimKeyView<CarControlSettings, Shown, StarterBadgeLit>,
  "needs" | "view" | "draw"
>;

/** Only lets each view below name what it shows. */
const keyOf = <Shown>(view: ControlKeyView<Shown>): ControlKeyView => view;

const still = (face: KeyFace): ControlKeyView =>
  keyOf<null>({ view: () => null, draw: (_shown, _settings, look) => drawKeyFace(face, look) });

/** A key with the bar that says on, off or N/A, which stays when the artwork is hidden. */
function drawToggle(
  template: string,
  state: ToggleState,
  look: KeyLook,
  artwork?: (hasTitle: boolean) => string,
): string {
  const { showTitle, showGraphics } = resolveTitleSettings(template, getGlobalTitleSettings(), look.titleOverrides);

  return generateToggleStateSvg({
    ...look,
    template,
    state,
    artwork: showGraphics ? artwork?.(showTitle) : undefined,
  });
}

export const CAR_CONTROL_KEYS: Readonly<Record<CarControlType, ControlKeyView>> = {
  "pit-speed-limiter": keyOf<{ toggle: ToggleState; speed: number }>({
    view: (ird, { pitSpeedUnit }) => ({
      // N/A says the car has none, which nobody knows without the sim.
      toggle: ird ? toggleStateOf(ird.car.pitLimiterOn) : "off",
      speed: displayedPitSpeedLimit(ird?.pit.speedLimit ?? null, pitSpeedUnit, ird?.display.unitSystem),
    }),
    draw: ({ toggle, speed }, _settings, look) =>
      drawToggle(pitLimiterTemplate, toggle, look, (hasTitle) => pitLimiterSpeedGraphic(speed, toggle, hasTitle)),
  }),
  "push-to-pass": keyOf<ToggleState>({
    view: (ird) => toggleStateOf(ird && ird.car.pushToPassOn === true),
    draw: (toggle, _settings, look) => drawToggle(pushToPassTemplate, toggle, look),
  }),
  drs: keyOf<ToggleState>({
    view: (ird) => toggleStateOf(ird && ird.car.drs !== null && ird.car.drs !== "unavailable"),
    draw: (toggle, _settings, look) => drawToggle(drsTemplate, toggle, look),
  }),
  ignition: keyOf<ToggleState>({
    view: (ird) => toggleStateOf(ird?.car.ignitionOn),
    draw: (toggle, _settings, look) =>
      drawToggle(ignitionTemplate, toggle, look, (hasTitle) => ignitionArtwork(toggle, hasTitle)),
  }),
  starter: keyOf<{ toggle: ToggleState; isLit: boolean }>({
    view: (ird, _settings, badgeLit) => {
      const engine = ird?.car.engine ?? null;
      const toggle = toggleStateOf(engine && engine !== "stopped");

      return { toggle, isLit: badgeLit ?? toggle === "on" };
    },
    draw: ({ toggle, isLit }, _settings, look) =>
      drawToggle(starterTemplate, toggle, look, (hasTitle) => starterArtwork(toggle, hasTitle, isLit)),
  }),
  "enter-exit-tow": keyOf({
    view: enterExitTowLook,
    draw: (shown, _settings, look) => {
      const { background, ...face } = enterExitTowFace(shown);

      return drawKeyFace(
        face,
        background ? { ...look, colorOverrides: { ...look.colorOverrides, backgroundColor: background } } : look,
      );
    },
  }),
  "wipers-and-visor": keyOf({
    needs: ({ wipersOnTap }, car) => {
      const intent = wipersAndVisorNeeded(car, wipersOnTap);

      return intent && one(intent);
    },
    view: resolveWipersAndVisorCar,
    draw: (car, { wipersOnTap }, look) => drawKeyFace(wipersAndVisorFace(car, wipersOnTap), look),
  }),
  "headlight-flash": still({ iconSvg: headlightFlashIcon, title: "FLASH\nHEADLIGHT" }),
  "tear-off-visor": still({ iconSvg: tearOffVisorIcon, title: "VISOR\nTEAR OFF" }),
  escape: still({ iconSvg: escapeIcon, title: "ESCAPE" }),
  "pause-sim": still({ iconSvg: pauseSimIcon, title: "SIM\nPAUSE" }),
  handbrake: still({ iconSvg: handbrakeIcon, title: "HANDBRAKE" }),
  "second-clutch": still({ iconSvg: secondClutchIcon, title: "CLUTCH" }),
  "second-up-shift": still({ iconSvg: secondUpShiftIcon, title: "SHIFT UP" }),
  "second-down-shift": still({ iconSvg: secondDownShiftIcon, title: "SHIFT DOWN" }),
};

export const carControlKeyView = {
  needs: (settings, shown) =>
    (CAR_CONTROL_KEYS[settings.control].needs ?? (() => CAR_CONTROL_COMMANDS[settings.control]))(settings, shown),
  view: (ird, settings, badgeLit) => CAR_CONTROL_KEYS[settings.control].view(ird, settings, badgeLit),
  draw: (shown, settings, look, texts) => CAR_CONTROL_KEYS[settings.control].draw(shown, settings, look, texts),
} satisfies ControlKeyView;
