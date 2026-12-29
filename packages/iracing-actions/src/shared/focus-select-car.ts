/**
 * The Focus Select Car press (#790, #1806), shared by Camera Controls and
 * Replay Control. Apart from the car picks (`@iracedeck/deck-iracing/car-picks`)
 * because it switches the deck's profile and sends the sim nothing.
 */
import { CAR_SELECTOR_PROFILE, requestProfileSwitch, resolveProfileNameForDevice } from "@iracedeck/deck-core";
import type { ILogger } from "@iracedeck/logger";

import { dropPendingSelectIntent, setSelectIntent } from "./car-select-intent.js";
import { availableProfilesForDevice, isSelectorGridProfile } from "./profile-entries.js";

/** The device a Focus Select Car press came from: whose focus intent to arm, and whose profiles to open. */
export interface FocusSelectCarDevice {
  readonly deviceId?: string;
  readonly deviceType?: number;
}

/**
 * A Focus Select Car press (#790), from Camera Controls' and Replay Control's
 * keys alike (#1806): arm the device's focus intent and open the Car Selector
 * profile, where each car press focuses the camera on that car and the grid
 * stays up; its Back key returns to the profile the press came from. The
 * profile is the key's stored `focusSelectorProfile`, resolved for this
 * device, or the bundled Car Selector when that is blank, has no variant on
 * this device, or is not a selector grid ({@link isSelectorGridProfile},
 * #1840): before #1840 the dropdown offered every bundled profile, and one
 * with no select-car key would arm an intent nothing could use. The stored
 * value is only read, never rewritten, so it stays until the user picks. The intent
 * is set only once a profile resolves for the device, so a device without
 * bundled profiles never carries a dangling one. It switches profiles rather
 * than the camera, so it is no send: it needs no camera-switch waiter.
 *
 * The intent is armed before the switch is asked for, so the grid's first
 * press finds it. A switch that is not sent (no device id, no switcher) or
 * fails to send drops the intent again — only this press's arming, and only
 * while it is still pending, since another press may have re-armed the device
 * or the grid may have confirmed it while the send was awaited (#1840). A sent
 * switch leaves it pending until a select-car key appears or its window ends.
 *
 * @param device - The pressed key's device
 * @param focusSelectorProfile - The key's stored profile name, possibly blank
 * @param logger - The calling action's logger
 */
export async function pressFocusSelectCar(
  device: FocusSelectCarDevice,
  focusSelectorProfile: string,
  logger: ILogger,
): Promise<void> {
  const stored = focusSelectorProfile.trim() || CAR_SELECTOR_PROFILE;
  const available = availableProfilesForDevice(device.deviceType);
  const own = resolveProfileNameForDevice(stored, device.deviceType, available);
  const ownGrid = own !== undefined && isSelectorGridProfile(own) ? own : undefined;

  if (own !== undefined && ownGrid === undefined) {
    logger.info(`Focus car selector: "${stored}" is not a selector grid; opening the Car Selector`);
  }

  const profile = ownGrid ?? resolveProfileNameForDevice(CAR_SELECTOR_PROFILE, device.deviceType, available);

  if (!profile) {
    logger.warn(`No car-selector profile available for device ${device.deviceId ?? "(unknown)"}; ignoring press`);

    return;
  }

  const armed = setSelectIntent(device.deviceId, { action: "focus-camera" }, logger);
  logger.debug(`Switching device ${device.deviceId ?? "(unknown)"} to profile "${profile}"`);

  let sent: boolean;

  try {
    // Page 0: named switches always open a profile on its first page (#754).
    sent = await requestProfileSwitch(device.deviceId, profile, 0);
  } catch (error) {
    dropPendingSelectIntent(device.deviceId, armed);
    throw error;
  }

  if (!sent) {
    dropPendingSelectIntent(device.deviceId, armed);
    logger.warn(`Focus car selector not opened: no profile switch for device ${device.deviceId ?? "(unknown)"}`);

    return;
  }

  logger.info("Focus car selector opened");
}
