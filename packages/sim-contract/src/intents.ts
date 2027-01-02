/**
 * What a driver can ask for (#714): one closed list of names. A name says what
 * is wanted, never how a sim does it.
 */

/**
 * Every intent there is. Once one is added here, no sim's table compiles until it answers for it.
 *
 * `replay.reverse` turns a playing replay round at the same speed; a paused one
 * stays paused and plays the other way when it is resumed.
 *
 * A marker is a moment of the recording to jump back to. iRaceDeck keeps them
 * itself, so adding and deleting one works in the car too and sends the sim
 * nothing.
 *
 * The `pit` ones are about the next stop. `pit.requestRefuel` asks for the
 * amount already set, and `pit.cancelRefuel` keeps it; `pit.setRefuelAmount`
 * asks for it too, but for 0, which leaves none asked for. What is set after a
 * 0 is the least the sim can hold, 1 litre in iRacing, and a
 * `pit.requestRefuel` that follows asks for that.
 *
 * `session.enterOrLeaveCar` is the sim's one control for getting in, getting
 * out, going back to the pits and calling a tow: which of them it does follows
 * from where the car is.
 *
 * A camera group is a set of cameras of one kind, such as TV1 or Cockpit, and a
 * sub-camera is one of its cameras. All of these stay on the car on camera.
 *
 * `interface.escape` is the way out of a menu, and into one from the car.
 *
 * The `telemetry` ones are about the sim's own recording of the car's data, on
 * disk; `telemetry.restartRecording` goes on in a new file.
 */
export const SIM_INTENTS = [
  "tractionControl.toggle",
  "tractionControl.slot1.increase",
  "tractionControl.slot1.decrease",
  "tractionControl.slot2.increase",
  "tractionControl.slot2.decrease",
  "tractionControl.slot3.increase",
  "tractionControl.slot3.decrease",
  "tractionControl.slot4.increase",
  "tractionControl.slot4.decrease",
  "brakes.bias.increase",
  "brakes.bias.decrease",
  "brakes.fineBias.increase",
  "brakes.fineBias.decrease",
  "brakes.peakBias.increase",
  "brakes.peakBias.decrease",
  "brakes.misc.increase",
  "brakes.misc.decrease",
  "abs.level.increase",
  "abs.level.decrease",
  "abs.toggle",
  "engine.braking.increase",
  "engine.braking.decrease",
  "engine.power.increase",
  "engine.power.decrease",
  "engine.throttleShape.increase",
  "engine.throttleShape.decrease",
  "engine.boostLevel.increase",
  "engine.boostLevel.decrease",
  "engine.launchRpm.increase",
  "engine.launchRpm.decrease",
  "engine.fuelMixture.increase",
  "engine.fuelMixture.decrease",
  "engine.fuelCutPosition.increase",
  "engine.fuelCutPosition.decrease",
  "engine.disableFuelCut",
  "engine.acceptLowFuel",
  "engine.toggleFullCourseYellowMode",
  "aero.frontWing.increase",
  "aero.frontWing.decrease",
  "aero.rearWing.increase",
  "aero.rearWing.decrease",
  "aero.qualifyingTape.increase",
  "aero.qualifyingTape.decrease",
  "aero.toggleRightFrontBrake",
  "chassis.differentialPreload.increase",
  "chassis.differentialPreload.decrease",
  "chassis.differentialEntry.increase",
  "chassis.differentialEntry.decrease",
  "chassis.differentialMiddle.increase",
  "chassis.differentialMiddle.decrease",
  "chassis.differentialExit.increase",
  "chassis.differentialExit.decrease",
  "chassis.frontAntiRollBar.increase",
  "chassis.frontAntiRollBar.decrease",
  "chassis.rearAntiRollBar.increase",
  "chassis.rearAntiRollBar.decrease",
  "chassis.powerSteering.increase",
  "chassis.powerSteering.decrease",
  "chassis.leftRearSpring.increase",
  "chassis.leftRearSpring.decrease",
  "chassis.rightRearSpring.increase",
  "chassis.rightRearSpring.decrease",
  "chassis.leftFrontShock.increase",
  "chassis.leftFrontShock.decrease",
  "chassis.rightFrontShock.increase",
  "chassis.rightFrontShock.decrease",
  "chassis.leftRearShock.increase",
  "chassis.leftRearShock.decrease",
  "chassis.rightRearShock.increase",
  "chassis.rightRearShock.decrease",
  "chassis.leftWeightJacker.increase",
  "chassis.leftWeightJacker.decrease",
  "chassis.rightWeightJacker.increase",
  "chassis.rightWeightJacker.decrease",
  "hybrid.regenGain.increase",
  "hybrid.regenGain.decrease",
  "hybrid.deployMode.increase",
  "hybrid.deployMode.decrease",
  "hybrid.fixedDeploy.increase",
  "hybrid.fixedDeploy.decrease",
  "hybrid.boost",
  "hybrid.regenerate",
  "hybrid.noBoost",
  "pit.clearAll",
  "pit.setRefuelAmount",
  "pit.requestRefuel",
  "pit.cancelRefuel",
  "pit.toggleAutofuel",
  "pit.fuelMargin.increase",
  "pit.fuelMargin.decrease",
  "pit.clearTires",
  "pit.setTireCompound",
  "pit.requestTearoff",
  "pit.cancelTearoff",
  "pit.requestFastRepair",
  "pit.cancelFastRepair",
  "pit.toggleSummary",
  "replay.playPause",
  "replay.playBackward",
  "replay.stop",
  "replay.fastForward",
  "replay.rewind",
  "replay.slowMotion",
  "replay.slowMotionRewind",
  "replay.frameForward",
  "replay.frameBackward",
  "replay.speedUp",
  "replay.speedDown",
  "replay.setSpeed",
  "replay.reverse",
  "replay.nextSession",
  "replay.previousSession",
  "replay.nextLap",
  "replay.previousLap",
  "replay.nextIncident",
  "replay.previousIncident",
  "replay.viewedCar.incident.next",
  "replay.viewedCar.incident.previous",
  "replay.myCar.incident.next",
  "replay.myCar.incident.previous",
  "replay.jumpToBeginning",
  "replay.jumpToLive",
  "replay.jumpToViewedCarsFastestLap",
  "replay.jumpToMyFastestLap",
  "replay.jumpToRaceStart",
  "replay.nextMarker",
  "replay.previousMarker",
  "replay.addMarker",
  "replay.deleteMarker",
  "camera.myCar",
  "camera.nextCar",
  "camera.previousCar",
  "camera.nextCarNumber",
  "camera.previousCarNumber",
  "camera.nextPosition",
  "camera.previousPosition",
  "camera.leader",
  "camera.incident",
  "camera.mostExciting",
  "camera.position",
  "camera.carNumber",
  "camera.group",
  "camera.nextGroup",
  "camera.previousGroup",
  "camera.nextSubCamera",
  "camera.previousSubCamera",
  "camera.nextDrivingCamera",
  "camera.previousDrivingCamera",
  "view.lookLeft",
  "view.lookRight",
  "view.lookUp",
  "view.lookDown",
  "view.fieldOfView.increase",
  "view.fieldOfView.decrease",
  "view.horizon.increase",
  "view.horizon.decrease",
  "view.driverHeight.increase",
  "view.driverHeight.decrease",
  "view.interfaceSize.increase",
  "view.interfaceSize.decrease",
  "view.recenter",
  "controls.startEngine",
  "controls.ignition",
  "controls.togglePitLimiter",
  "controls.pushToPass",
  "controls.drs",
  "controls.flashHeadlights",
  "controls.tearOffVisor",
  "controls.toggleWipers",
  "controls.triggerWipers",
  "controls.handbrake",
  "controls.clutch",
  "controls.shiftUp",
  "controls.shiftDown",
  "controls.toggleInLapMode",
  "controls.dashPage1.increase",
  "controls.dashPage1.decrease",
  "controls.dashPage2.increase",
  "controls.dashPage2.decrease",
  "forceFeedback.strength.increase",
  "forceFeedback.strength.decrease",
  "forceFeedback.autoCompute",
  "forceFeedback.wheelEffects.increase",
  "forceFeedback.wheelEffects.decrease",
  "forceFeedback.bassShakerEffects.increase",
  "forceFeedback.bassShakerEffects.decrease",
  "session.enterOrLeaveCar",
  "session.togglePause",
  "session.reportLatency",
  "sound.master.increase",
  "sound.master.decrease",
  "voiceChat.volume.increase",
  "voiceChat.volume.decrease",
  "voiceChat.pushToTalk",
  "voiceChat.toggleMute",
  "voiceChat.toggleDriverMute",
  "spotter.reportDamage",
  "spotter.reportWeather",
  "spotter.toggleLapReports",
  "spotter.reportLeader",
  "spotter.volume.increase",
  "spotter.volume.decrease",
  "spotter.skipCall",
  "timing.nextDelta",
  "timing.previousDelta",
  "timing.toggleReferenceCar",
  "timing.startCustomSector",
  "timing.endCustomSector",
  "practice.setResetPoint",
  "practice.returnToResetPoint",
  "interface.toggleDashBox",
  "interface.toggleInputs",
  "interface.toggleRadio",
  "interface.toggleSystemMeters",
  "interface.toggleWeatherRadar",
  "interface.toggleVirtualMirror",
  "interface.toggleEditMode",
  "interface.toggleDrivingLine",
  "interface.toggleMinimal",
  "interface.toggleReplayControls",
  "interface.escape",
  "media.toggleVideo",
  "media.toggleVideoTimer",
  "media.takeScreenshot",
  "media.takeGiantScreenshot",
  "media.reloadAllTextures",
  "media.reloadCarTextures",
  "telemetry.toggleLogging",
  "telemetry.markEvent",
  "telemetry.startRecording",
  "telemetry.stopRecording",
  "telemetry.restartRecording",
] as const;

export type SimIntent = (typeof SIM_INTENTS)[number];

/** The value each intent that has one goes with. Every other intent takes none. */
export interface IntentValues {
  /** Whole litres to add at the next stop, or 0 for none. */
  readonly "pit.setRefuelAmount": number;
  /** The kind of tires, as the sim names it in the state. */
  readonly "pit.setTireCompound": string;
  /** How fast the replay plays: 1 as it was driven, 0.25 a quarter of it, negative backwards, 0 paused. */
  readonly "replay.setSpeed": number;
  /** How many whole seconds before the moment on screen to mark. */
  readonly "replay.addMarker": number;
  /** Which marker goes: the nearest one, if it is near enough. */
  readonly "replay.deleteMarker": {
    /** How many whole seconds away it may be. */
    readonly within: number;
    /** Whether to pass over those added at an incident. */
    readonly sparesIncidents: boolean;
  };
  /** The race position of the car to watch, 1 the leader. */
  readonly "camera.position": number;
  /** The number on the car to watch, as it is written: `07` is not `7`. */
  readonly "camera.carNumber": string;
  /** The camera group to watch from, by name (`camera-groups.ts` says when two names are the same). */
  readonly "camera.group": string;
  /** The groups to choose among, by name. */
  readonly "camera.nextGroup": readonly string[];
  /** As for `camera.nextGroup`. */
  readonly "camera.previousGroup": readonly string[];
}

/** An intent that says everything by its name. */
export type PlainIntent = Exclude<SimIntent, keyof IntentValues>;

/** An intent that moves the replay. */
export type ReplayIntent = Extract<SimIntent, `replay.${string}`>;

/** An intent that can be asked for several steps at once. */
export type SteppedIntent =
  | Extract<SimIntent, `${string}.${"increase" | "decrease"}`>
  | "replay.fastForward"
  | "replay.rewind"
  | "replay.slowMotion"
  | "replay.slowMotionRewind"
  | Extract<SimIntent, `${"replay.frame" | "replay.next" | "replay.previous"}${string}`>
  | Extract<SimIntent, `replay.${string}.${"next" | "previous"}`>
  | Extract<SimIntent, `${"camera" | "timing"}.${"next" | "previous"}${string}`>;

/** One of those that says everything by its name and the count. */
export type PlainSteppedIntent = Extract<SteppedIntent, PlainIntent>;
