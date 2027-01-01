/**
 * iRacing SDK - Telemetry and Session Data Client
 * Uses native addon to access the official iRacing SDK
 */
import { ILogger, silentLogger } from "@iracedeck/logger";

import type { INativeSDK } from "./interfaces.js";
import { isLegacySessionString, parseSessionInfoYaml } from "./session-yaml.js";
import { SessionInfo, TelemetryData, VarHeader, VarType, VarTypeBytes } from "./types.js";

/** How well iRacing's latest session string parsed (#1916) */
export interface SessionInfoHealth {
  /** Dotted paths of the keys whose value iRacing left unquoted and the parser had to repair */
  readonly repairedKeys: readonly string[];
  /** Why the string did not parse even so, without its text; null when it parsed */
  readonly failed: string | null;
  /**
   * Whether a string that failed or needed a repair was written in iRacing's
   * legacy mode, the default; false for one that needed neither, unexamined
   */
  readonly legacyMode: boolean;
}

/** The health of a session string that needed nothing, and of having read none yet */
export const HEALTHY_SESSION_INFO: SessionInfoHealth = Object.freeze({
  repairedKeys: Object.freeze([]),
  failed: null,
  legacyMode: false,
});

/**
 * iRacing SDK Client
 * Manages connection to iRacing's shared memory and provides telemetry data
 */
export class IRacingSDK {
  private readonly native: INativeSDK;
  private readonly logger: ILogger;
  private varHeaders: VarHeader[] = [];
  private lastSessionInfoUpdate = -1;
  private sessionInfo: SessionInfo | null = null;
  /** Repeated session-info keys already logged on this connection (#1461) */
  private reportedRepeatedKeys = new Set<string>();
  /** Repaired session-info keys, and parse failures, already logged on this connection (#1916) */
  private reportedRepairedKeys = new Set<string>();
  private reportedFailures = new Set<string>();
  /** Keys outside the parser's own list whose value it has had to quote on this connection (#1916) */
  private unlistedTextKeys = new Set<string>();
  private sessionInfoHealth = HEALTHY_SESSION_INFO;
  private unparsedSessionInfo: string | null = null;
  private connected = false;

  constructor(native: INativeSDK, logger: ILogger = silentLogger) {
    this.native = native;
    this.logger = logger;
  }

  /**
   * Check if iRacing is running and SDK is connected
   */
  isConnected(): boolean {
    if (!this.connected) {
      return false;
    }

    return this.native.isConnected();
  }

  /**
   * Connect to iRacing's shared memory
   */
  connect(): boolean {
    if (!this.native.startup()) {
      return false;
    }

    // Get header to verify connection
    const header = this.native.getHeader();

    if (!header) {
      this.native.shutdown();

      return false;
    }

    this.connected = true;
    this.resetSessionInfo();

    // Parse variable headers
    this.parseVarHeaders(header.numVars);

    if (this.isConnected()) {
      this.logger.info(`[IRacingSDK] Connected - ${this.varHeaders.length} variables available`);
    }

    return this.isConnected();
  }

  /**
   * Disconnect from iRacing's shared memory
   */
  disconnect(): void {
    if (this.connected) {
      this.native.shutdown();
      this.connected = false;
    }

    this.varHeaders = [];
    this.resetSessionInfo();
  }

  /**
   * Forget the session info and everything kept with it for one connection. On
   * a connect too: a connection that dropped by itself is reconnected without
   * a {@link disconnect}.
   */
  private resetSessionInfo(): void {
    this.sessionInfo = null;
    this.lastSessionInfoUpdate = -1;
    this.reportedRepeatedKeys.clear();
    this.reportedRepairedKeys.clear();
    this.reportedFailures.clear();
    this.unlistedTextKeys.clear();
    this.sessionInfoHealth = HEALTHY_SESSION_INFO;
    this.unparsedSessionInfo = null;
  }

  /**
   * Parse variable header definitions from the SDK
   */
  private parseVarHeaders(numVars: number): void {
    this.varHeaders = [];

    for (let i = 0; i < numVars; i++) {
      const nativeHeader = this.native.getVarHeaderEntry(i);

      if (!nativeHeader) continue;

      const varHeader: VarHeader = {
        type: nativeHeader.type as VarType,
        offset: nativeHeader.offset,
        count: nativeHeader.count,
        countAsTime: nativeHeader.countAsTime,
        name: nativeHeader.name,
        desc: nativeHeader.desc,
        unit: nativeHeader.unit,
      };

      this.varHeaders.push(varHeader);
    }
  }

  /**
   * Get the latest telemetry data
   * Uses the SDK's waitForData to get consistent reads
   */
  getTelemetry(): TelemetryData | null {
    if (!this.isConnected()) {
      return null;
    }

    // Wait for new data (with short timeout for polling)
    const data = this.native.waitForData(0);

    if (!data) {
      return null;
    }

    // Parse telemetry from the buffer
    const telemetry: TelemetryData = {};

    for (const varHeader of this.varHeaders) {
      const value = this.parseVariable(data, varHeader);
      telemetry[varHeader.name] = value as TelemetryData[string];
    }

    return telemetry;
  }

  /**
   * Parse a variable value from a data buffer
   */
  private parseVariable(buffer: Buffer, varHeader: VarHeader): unknown {
    const { type, count, offset } = varHeader;

    // Handle arrays
    if (count > 1) {
      const values: unknown[] = [];
      // The SDK's own size for every type, never a default: a bool array read
      // at 4 bytes an element gave each car another car's flag, and the last
      // ones the next variable's bytes (#1930).
      const elementSize = VarTypeBytes[type];

      for (let i = 0; i < count; i++) {
        const elemOffset = offset + i * elementSize;
        values.push(this.parseSingleValue(buffer, elemOffset, type));
      }

      return values;
    }

    // Handle single values
    return this.parseSingleValue(buffer, offset, type);
  }

  /**
   * Parse a single value of a specific type from a buffer
   */
  private parseSingleValue(buffer: Buffer, offset: number, type: VarType): unknown {
    // Bounds check
    if (offset < 0 || offset >= buffer.length) {
      return null;
    }

    switch (type) {
      case VarType.Char:
        return buffer.readInt8(offset);
      case VarType.Bool:
        return buffer.readInt8(offset) !== 0;
      case VarType.Int:
      case VarType.BitField:
        return buffer.readInt32LE(offset);
      case VarType.Float:
        return buffer.readFloatLE(offset);
      case VarType.Double:
        return buffer.readDoubleLE(offset);
      default:
        return null;
    }
  }

  /**
   * Get session info (YAML data)
   */
  getSessionInfo(): SessionInfo | null {
    if (!this.isConnected()) {
      return null;
    }

    const header = this.native.getHeader();

    if (!header) {
      return null;
    }

    // Each update is parsed once, whether or not it parses: a failed one is
    // not retried until iRacing publishes the next update (#1461)
    if (header.sessionInfoUpdate === this.lastSessionInfoUpdate) {
      return this.sessionInfo;
    }

    // Get session info YAML string from native SDK
    const yamlString = this.native.getSessionInfoStr();

    if (!yamlString) {
      return null;
    }

    this.lastSessionInfoUpdate = header.sessionInfoUpdate;

    // iRacing's YAML can repeat a map key (the Euro NASCAR car's setup repeats
    // `Tires:`, #1461) and leave free text unquoted (#1916);
    // parseSessionInfoYaml merges the repeats and quotes the text
    try {
      const { info, repeatedKeys, repairedKeys } = parseSessionInfoYaml(yamlString, this.unlistedTextKeys);

      this.sessionInfo = info;
      this.sessionInfoHealth =
        repairedKeys.length > 0
          ? { repairedKeys, failed: null, legacyMode: isLegacySessionString(yamlString) }
          : HEALTHY_SESSION_INFO;
      this.unparsedSessionInfo = null;

      const newlyRepeated = takeUnreported(repeatedKeys, this.reportedRepeatedKeys);

      if (newlyRepeated.length > 0) {
        this.logger.warn("Session info repeats a key; the repeats were merged");
        this.logger.debug(`Repeated session info keys: ${newlyRepeated.join(", ")}`);
      }

      const newlyRepaired = takeUnreported(repairedKeys, this.reportedRepairedKeys);

      if (newlyRepaired.length > 0) {
        this.logger.warn("Session info had values iRacing left unquoted; they were repaired");
        this.logger.debug(`Repaired session info keys: ${newlyRepaired.join(", ")}`);
      }
    } catch (error) {
      const failed = describeParseFailure(error);

      this.sessionInfo = null;
      this.sessionInfoHealth = { repairedKeys: [], failed, legacyMode: isLegacySessionString(yamlString) };
      this.unparsedSessionInfo = yamlString;

      // iRacing publishes an update every couple of seconds in a race, and each
      // fails the same way
      if (takeUnreported([failed], this.reportedFailures).length > 0) {
        this.logger.error(`[IRacingSDK] Failed to parse session info YAML: ${error}`);
      }
    }

    return this.sessionInfo;
  }

  /**
   * How the latest session string parsed. The same object until
   * {@link getSessionInfo} parses another update that needed a repair or failed.
   */
  getSessionInfoHealth(): SessionInfoHealth {
    return this.sessionInfoHealth;
  }

  /**
   * The latest session string as text when it did not parse, the evidence a
   * Telemetry Snapshot keeps; null when it parsed.
   */
  getUnparsedSessionInfo(): string | null {
    return this.unparsedSessionInfo;
  }

  /**
   * Get a specific telemetry variable by name
   */
  getVar(name: string): unknown {
    const telemetry = this.getTelemetry();

    if (!telemetry) return null;

    return telemetry[name];
  }

  /**
   * Get list of all available variable names
   */
  getVarNames(): string[] {
    return this.varHeaders.map((v) => v.name);
  }

  /**
   * Get variable header info by name
   */
  getVarHeader(name: string): VarHeader | null {
    return this.varHeaders.find((v) => v.name === name) || null;
  }

  /**
   * Send a broadcast message to iRacing
   * @param msg Message type
   * @param var1 First parameter
   * @param var2 Second parameter
   * @param var3 Third parameter
   */
  broadcast(msg: number, var1: number, var2: number = 0, var3: number = 0): void {
    this.native.broadcastMsg(msg, var1, var2, var3);
  }
}

/** The entries `reported` does not hold yet, which it holds from now on */
function takeUnreported(entries: readonly string[], reported: Set<string>): string[] {
  const unreported = entries.filter((entry) => !reported.has(entry));

  unreported.forEach((entry) => reported.add(entry));

  return unreported;
}

/**
 * The parser's code for what is wrong, such as `BLOCK_AS_IMPLICIT_KEY`, or the
 * error's name where it has none. Never the message, which can quote the
 * session's text and carries a position that moves with every update.
 */
function describeParseFailure(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";

  return "code" in error && typeof error.code === "string" ? error.code : error.name;
}
