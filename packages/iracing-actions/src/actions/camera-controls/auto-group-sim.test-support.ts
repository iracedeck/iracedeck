/** What Auto Group asks iRacing's own controller for, for a test of the keys and dials that switch it. */
import { type Mock, vi } from "vitest";

export interface AutoGroupSim {
  readonly subscribe: Mock<(id: string, listener: unknown) => void>;
  readonly unsubscribe: Mock<(id: string) => void>;
  readonly getCurrentTelemetry: () => null;
  readonly getSessionInfo: () => null;
}

/** A controller that is there and tells nothing: the automation runs, and has no car to follow. */
export const createAutoGroupSim = (): AutoGroupSim => ({
  subscribe: vi.fn<(id: string, listener: unknown) => void>(),
  unsubscribe: vi.fn<(id: string) => void>(),
  getCurrentTelemetry: () => null,
  getSessionInfo: () => null,
});
