/**
 * The base class of an action test that mocks `@iracedeck/deck-core` while what
 * a press sends is what it tests (#2141): `sendIntent` goes through iRacing's
 * REAL commander, so a test drives a key and reads the commands iRacing gets.
 * A binding the commander taps arrives at the action's own `tapBinding` and
 * `isBindingMissing`, which the test's subclass declares as spies.
 *
 * The test file mocks the SDK accessors over {@link actionUnderTest}, and its
 * mock of deck-core carries `createRoutedCommander` from
 * `@iracedeck/deck-core/testing`:
 *
 * ```ts
 * sendThrough(createIracingCommander);
 *
 * vi.mock("@iracedeck/deck-iracing/sdk-singleton", async () => {
 *   const { actionUnderTest } = await import("../../shared/commanding-action.test-support.js");
 *
 *   return { getController: () => actionUnderTest().sdkController, getCommands: vi.fn() };
 * });
 * ```
 */
import {
  _resetBindingDispatcher,
  getBindingDispatcher,
  initializeBindingDispatcher,
} from "@iracedeck/deck-core/testing";
import type { SDKController } from "@iracedeck/iracing-sdk";
import type { ILogger } from "@iracedeck/logger";
import type { SendOptionsFor, SendOutcome, SimCommander, SimIntent } from "@iracedeck/sim-contract";
import { vi } from "vitest";

import { ContextSettingsActionBase } from "./context-settings-action.test-support.js";

/** What the commander reaches of the action, all of it declared by the test's subclass. */
interface ActionUnderTest {
  readonly logger: ILogger;
  readonly sdkController: unknown;
  tapBinding(settingKey: string): Promise<boolean>;
  isBindingMissing(settingKey: string): boolean;
}

let current: ActionUnderTest | null = null;
let commanderFor: (logger: ILogger) => SimCommander = () => {
  throw new Error("Call sendThrough() first");
};

/**
 * Sends through the commander `create` builds. The test file hands in
 * deck-iracing's `createIracingCommander`: imported here, it would read the
 * mock of deck-core while that mock is still loading this module.
 */
export function sendThrough(create: typeof commanderFor): void {
  commanderFor = create;
}

/** The action the test built last. */
export function actionUnderTest(): ActionUnderTest {
  if (!current) throw new Error("No action has been built yet");

  return current;
}

/**
 * The stand-in controller the test's subclass gives `action`. An action on the
 * neutral contract has none of its own: what iRacing's side reads of the sim
 * is this one, through the test's mock of the SDK accessors.
 */
export function sdkControllerOf(action: object): SDKController {
  return (action as { readonly sdkController: SDKController }).sdkController;
}

function pointBindingsAt(action: ActionUnderTest): void {
  _resetBindingDispatcher();
  initializeBindingDispatcher(action.logger);

  const dispatcher = getBindingDispatcher();

  vi.spyOn(dispatcher, "isConfigured").mockImplementation((key) => !action.isBindingMissing(key));
  vi.spyOn(dispatcher, "tap").mockImplementation(
    async (key) => !action.isBindingMissing(key) && action.tapBinding(key),
  );
}

/** Lets a press that nothing holds back run out: the action does not wait for one, since a jump can hold it. */
export async function pressSettled(): Promise<void> {
  for (let turn = 0; turn < 20; turn++) await Promise.resolve();
}

export class CommandingActionBase extends ContextSettingsActionBase {
  /** As `BaseAction.setViewLocal`: what the action tells its view, which these tests do not draw. */
  protected readonly setViewLocal = vi.fn<(contextId: string, local: unknown) => void>();

  constructor() {
    super();
    current = this as unknown as ActionUnderTest;
  }

  protected sendIntent<Intent extends SimIntent>(
    intent: Intent,
    options: SendOptionsFor<Intent>,
  ): Promise<SendOutcome> {
    const action = this as unknown as ActionUnderTest;

    pointBindingsAt(action);

    return commanderFor(action.logger).send(intent, options);
  }
}
