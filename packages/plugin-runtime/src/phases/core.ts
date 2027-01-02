/**
 * Phase 1 (#1349): the plugin config, the log level, the `Build:` line
 * (#1678), the native components' load report (#1373) and the diagnosis of
 * its causes (#1694), the two run-long monitors, the setup-warning check, the
 * sim's connection and the event bus — everything later phases read through `Core` — and,
 * last, the plugin-state sections of the Telemetry Snapshot (#1387).
 */
import { getNativeLoadStatus as getAudioNativeLoadStatus } from "@iracedeck/audio-native";
import { initPluginConfig, type PluginConfig } from "@iracedeck/deck-core";
import { startMainThreadWatchdog, startResourceMonitor } from "@iracedeck/diagnostics";
import { initializeEventBus } from "@iracedeck/event-bus";
import { type ILogger, LogLevel } from "@iracedeck/logger";
import { getResvgLoadStatus } from "@iracedeck/rasterizer";
import { getGlobalSettings, onGlobalSettingsChange, validateSetupWarningPatterns } from "@iracedeck/settings";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { formatBuildLine, readBuildInfo } from "../build-info.js";
import { requireLogLocation } from "../log-location.js";
import {
  nativeAddonNames,
  type NativeAddonStatuses,
  nativeLoadFollowUpLines,
  type NativeLoadLogLine,
  nativeLoadLogLines,
} from "../native-addons.js";
import { diagnoseNativeLoadFailures, whenNativeLoadDiagnosed } from "../native-load-cause.js";
import type { PluginProduct } from "../product.js";
import {
  applySimulatedNativeBlock,
  SIMULATE_NATIVE_BLOCK_ENV,
  simulatedNativeBlockLine,
} from "../simulated-native-block.js";
import { readSmartAppControlState } from "../smart-app-control.js";
import { registerStateSections } from "../state-sections.js";
import type { Core, PluginHost } from "../types.js";

export function initCore<EngineerRuntime>(
  host: PluginHost,
  product: Pick<PluginProduct<EngineerRuntime>, "sim" | "raceEngineer">,
): Core {
  const { adapter } = host;
  const { sim } = product;

  // Load build-time config (version, platform)
  const pluginConfig: PluginConfig = JSON.parse(readFileSync(join(host.binDir, "config.json"), "utf-8"));
  initPluginConfig(pluginConfig);

  // Default to info-level logging in production; the user opts into verbose
  // debug logging from the PI "Enable debug logging" toggle without a rebuild
  // (issue #609). Every adapter's `setLogLevel` is runtime-mutable (Elgato
  // forwards to the SDK logger; Mirabox and Ulanzi flip a level their loggers
  // read live), so re-apply on every settings change. The initial call reads
  // the schema-default cache (debugLogging=false → info); the host echo
  // re-fires the listener with the persisted value once global settings load.
  const applyDebugLogging = (settings: ReturnType<typeof getGlobalSettings>): void => {
    adapter.setLogLevel(settings.debugLogging ? LogLevel.Debug : LogLevel.Info);
  };
  onGlobalSettingsChange(applyDebugLogging);
  applyDebugLogging(getGlobalSettings());

  // Name the build that wrote this log (#1678): the first line after the level
  // is applied, so before the native-addon errors and the watchdog's start, and
  // at info whatever `debugLogging` says, since the logs support receives are
  // info logs. Written again at every sim start (below), because a
  // file the host cuts by day or by size may hold a session but not the start.
  const buildLogger = adapter.createLogger("Build");
  const logBuildLine = (): void => {
    buildLogger.info(formatBuildLine(readBuildInfo(adapter)));
  };
  logBuildLine();

  // Say so when a native component failed to load (#1373): one line per
  // failure, naming it and carrying the load error, which names the `.node` and
  // the OS reason — an ERROR for the two addons, a WARN for the rasterizer,
  // whose keys fall back to SVG. Each addon decided at its own module load,
  // before any of this ran; resvg loads here, on this first ask, since nothing
  // imports it at module scope (#1694), and only when the build rasterizes.
  // A native, mock or disabled status logs nothing, and gets no logger.
  //
  // Each failure's cause is diagnosed (#1694): the error text, or Smart App
  // Control's state read from the registry when the text does not say. No line
  // ever waits for that read: every failure's line is written here and now, as
  // #1373's were, so a crash or exit later in startup still leaves it in the
  // log — with the cause the text decided, or in #1373's `other` wording when
  // the text decided nothing. The read is async and bounded (3 s), and startup
  // never waits on it; when it settles and finds an undecided failure blocked,
  // one follow-up line under the same logger says so. A healthy start reads
  // nothing. The settings phase raises the matching banners from the same diagnosis.
  //
  // In a pre-release build only, `IRACEDECK_SIMULATE_NATIVE_BLOCK` replaces the
  // named components' real statuses with a simulated application-control block,
  // for manual testing (#1694); a WARN marks such a run, before the failure lines.
  // A release version ignores the variable and logs nothing about it.
  // One logger for the simulated mark, the first lines and any follow-up, made only when there is a line to write.
  let nativeLogger: ILogger | undefined;
  const writeNativeLoadLines = (lines: readonly NativeLoadLogLine[]): void => {
    if (lines.length === 0) return;

    nativeLogger ??= adapter.createLogger("NativeAddons");

    for (const { level, message } of lines) nativeLogger[level](message);
  };
  const addonNames = nativeAddonNames(sim.native);
  const simulation = applySimulatedNativeBlock(
    addonNames,
    {
      sim: sim.native.loadStatus(),
      audio: getAudioNativeLoadStatus(),
      rasterizer: __FEATURE_PNG_RASTERIZATION__ ? getResvgLoadStatus() : { kind: "disabled" },
    },
    process.env[SIMULATE_NATIVE_BLOCK_ENV],
    readBuildInfo(adapter).pluginVersion,
  );
  const nativeAddons: NativeAddonStatuses = simulation.statuses;

  if (simulation.simulated.length > 0) {
    writeNativeLoadLines([{ level: "warn", message: simulatedNativeBlockLine(addonNames, simulation.simulated) }]);
  }

  const nativeLoadDiagnosis = diagnoseNativeLoadFailures(nativeAddons, () => readSmartAppControlState());

  const addonWording = { sim: sim.native, hasRaceEngineer: product.raceEngineer !== undefined };

  writeNativeLoadLines(nativeLoadLogLines(addonWording, nativeAddons, nativeLoadDiagnosis.textCauses));

  if (nativeLoadDiagnosis.causes === undefined) {
    whenNativeLoadDiagnosed(
      nativeLoadDiagnosis,
      (causes) =>
        writeNativeLoadLines(
          nativeLoadFollowUpLines(addonWording, nativeAddons, nativeLoadDiagnosis.textCauses, causes),
        ),
      (err) => adapter.createLogger("NativeAddons").error(`Could not report the native components' load: ${err}`),
    );
  }

  // Watch the main thread for the rest of the run (#1330). A freeze blocks every
  // logger on this thread, so the watchdog's worker appends its report straight
  // to the file the host's logger writes — Elgato's `<cwd>/logs/<plugin UUID>.0.log`,
  // Mirabox's and Ulanzi's per-day file under their `log` directory — as the
  // adapter reports it (`logLocation`).
  const logLocation = requireLogLocation(adapter);
  startMainThreadWatchdog({
    logger: adapter.createLogger("MainThreadWatchdog"),
    target: logLocation,
  });

  // Report the plugin's own CPU, event-loop and memory use into its log (#1338):
  // one WARN with the numbers after three high minutes, an INFO on recovery, and
  // a summary at each exit of the sim. It samples at both session edges too, so
  // every interval lies wholly inside or outside a session. The app-monitor
  // hooks are injected, as the window service's are (#1176).
  startResourceMonitor({
    logger: adapter.createLogger("ResourceMonitor"),
    onSessionStart: sim.process.onStarted,
    onSessionEnd: sim.process.onExited,
    isSessionActive: sim.process.isRunning,
  });

  // Repeat the `Build:` line at each start of the sim (#1678), beside the
  // resource monitor's session edge, so the line sits next to the session in a
  // per-day or size-cut log file. The app monitor fires once per session.
  sim.process.onStarted(logBuildLine);

  // Banner a broken setup-warning regex pattern (issue #625). Validating on every
  // settings change gives immediate PI feedback when a user types an invalid
  // pattern; the live match closure independently skips the warning, so the
  // callout never crashes. The initial call reads the schema-default cache (both
  // patterns default → valid → no banner); the host echo re-fires the listener
  // with persisted values once global settings load.
  const applySetupWarningValidation = (): void => {
    validateSetupWarningPatterns(getGlobalSettings());
  };
  onGlobalSettingsChange(applySetupWarningValidation);
  applySetupWarningValidation();

  // Connect to the sim, which also installs the sim connection the base
  // action classes read, so before any action can register (#1351)
  sim.connect((scope) => adapter.createLogger(scope));

  // Initialize the event bus BEFORE any publisher (the sim's translator) or
  // subscriber (actions) exist. Must land before translator + actions so
  // both sides can see the bus.
  const bus = initializeEventBus(adapter.createLogger("EventBus"));

  const core: Core = {
    host,
    adapter,
    binDir: host.binDir,
    logLocation,
    bus,
    sim,
    nativeAddons,
    nativeLoadDiagnosis,
    features: pluginConfig.featureFlags?.features ?? {},
  };

  // Name the plugin-state sections Take Snapshot collects (#1387). Last in this
  // phase and in no order against the later ones: registering only stores the
  // readers, and each reader answers for a subsystem that has not started
  // (`initialized: false`, or the schema defaults for the settings), so the
  // translator, the scenario engine and the settings store may come up after
  // it. The environment reader keeps `core` and reads it at the press.
  registerStateSections(core, product.raceEngineer);

  return core;
}
