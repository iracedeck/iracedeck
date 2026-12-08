/**
 * The Ulanzi adapter runs deck-core's per-context ordering contract suite
 * (#1597, decision 6). Each scenario gets a fresh adapter over a mocked client
 * and drives host events the way `UlanziClient.routeEvent` does: the one
 * registration matching the frame is called synchronously, with the frame
 * already normalised and its settings backfilled.
 *
 * A Property Inspector's `sendToPlugin` (#1940) is the exception: it is built
 * as the raw frame UlanziStudio relays and put through the real
 * `normalizeFrame`, so the suite's drop checks reach the client's own filter
 * as well as the adapter's.
 *
 * Out, a context's `sendToPropertyInspector` runs the client's real method and
 * its real `send` over an open socket stand-in, so the suite's `piSent` reads
 * the `cmd` frames UlanziStudio would relay, addressed by the triple the real
 * `decodeContext` makes of the context.
 */
import {
  CONTEXT_EVENT_ORDER_ACTION_UUID,
  CONTEXT_EVENT_ORDER_SCENARIOS,
  type ContextEventOrderHarness,
  type ContextEventOrderHostEvent,
} from "@iracedeck/deck-core/testing";
import { describe, it, vi } from "vitest";

import { UlanziPlatformAdapter } from "./adapter.js";
import {
  decodeContext,
  encodeContext,
  normalizeFrame,
  type UlanziEvent,
  type UlanziEventHandler,
} from "./ulanzi-client.js";

type Registration = [uuid: string, event: string, handler: UlanziEventHandler];

const registrations: Registration[] = [];

/** Every frame the client's real outbound path wrote for a PI (#1864), parsed back as UlanziStudio reads it. */
const piFrames: Array<Record<string, unknown>> = [];

vi.mock("./ulanzi-client.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ulanzi-client.js")>();
  /** The real client's PI method and the private `send` it writes through. */
  const real = actual.UlanziClient.prototype as unknown as {
    send(message: Record<string, unknown>): boolean;
    sendToPropertyInspector(context: string, payload: Readonly<Record<string, unknown>>): void;
  };

  return {
    // The pure frame translation stays real: the harness drives a PI's raw frame through it.
    normalizeFrame: actual.normalizeFrame,
    encodeContext: actual.encodeContext,
    decodeContext: actual.decodeContext,
    parseConnectionParams: () => ({ address: "127.0.0.1", port: "3906", language: "en" }),
    PLUGIN_UUID: "com.iracedeck.sd.core",
    UlanziClient: class {
      onActionEvent = (uuid: string, event: string, handler: UlanziEventHandler): void => {
        registrations.push([uuid, event, handler]);
      };
      onGlobalEvent = vi.fn();
      connect = vi.fn();
      requestGlobalSettings = vi.fn();
      onHostReady = vi.fn();
      setGlobalSettings = vi.fn();
      openUrl = vi.fn();
      setImage = vi.fn();
      setSettings = vi.fn();
      // The real method and the real `send`, over an open socket stand-in that records each frame.
      sendToPropertyInspector = (context: string, payload: Readonly<Record<string, unknown>>): void => {
        const socket = {
          readyState: 1,
          send: (data: string): void => {
            piFrames.push(JSON.parse(data) as Record<string, unknown>);
          },
        };

        real.sendToPropertyInspector.call(
          { ws: socket, logger: { debug: () => undefined }, send: real.send },
          context,
          payload,
        );
      };
      // No cache: the adapter falls back to the frame's settings, as the client
      // backfills them before routing.
      cachedSettings = vi.fn();
    },
  };
});

/** The `actionid` the harness's PI frames carry; the suite's context travels as the `key`. */
const PI_ACTIONID = "pi-action";

/** The host events UlanziStudio delivers per context; it has no touch strip. */
const ULANZI_HOST_EVENTS: readonly ContextEventOrderHostEvent[] = [
  "willAppear",
  "willDisappear",
  "didReceiveSettings",
  "keyDown",
  "keyUp",
  "dialDown",
  "dialUp",
  "dialRotate",
];

function createHarness(): ContextEventOrderHarness {
  registrations.length = 0;
  piFrames.length = 0;

  const adapter = new UlanziPlatformAdapter();

  return {
    adapter,
    hostEvents: ULANZI_HOST_EVENTS,
    // UlanziStudio relays a PI's sendToPlugin to the main service (#1940), and a
    // `sendToPropertyInspector` written on that socket to the PI with its triple.
    piMessages: "routed",
    // The payloads of the `cmd` frames addressed to `context`'s uuid, key and actionid.
    piSent: (context) => {
      const { uuid, key, actionid } = decodeContext(context);

      return piFrames
        .filter(
          (frame) =>
            frame.cmd === "sendToPropertyInspector" &&
            frame.uuid === uuid &&
            frame.key === key &&
            frame.actionid === actionid,
        )
        .map((frame) => frame.payload);
    },
    // The frame goes out at the send, whether or not a PI is open.
    showPropertyInspector: () => undefined,
    emit(event, context, payload = {}) {
      if (event === "sendToPlugin") {
        emitPiMessage(context, payload.message === undefined ? {} : payload.message);

        return;
      }

      const frame: UlanziEvent = {
        event,
        action: CONTEXT_EVENT_ORDER_ACTION_UUID,
        context,
        payload: {
          settings: payload.settings ?? {},
          ...(payload.controller === undefined ? {} : { controller: payload.controller }),
          ...(payload.ticks === undefined ? {} : { ticks: payload.ticks }),
          ...(payload.pressed === undefined ? {} : { pressed: payload.pressed }),
        },
      };

      dispatch(frame);
    },
  };
}

/**
 * Deliver a normalised event to its one registration. The real client's
 * `routeEvent` awaits every registration matching a frame in turn, so only the
 * first is reached synchronously. Each scenario registers once, as production
 * does, so there must be exactly one: anything else is a dispatch this harness
 * would not reproduce.
 */
function dispatch(frame: UlanziEvent): void {
  const matching = registrations.filter(
    ([uuid, registered]) => uuid === CONTEXT_EVENT_ORDER_ACTION_UUID && registered === frame.event,
  );

  if (matching.length !== 1) {
    throw new Error(
      `expected one "${frame.event}" handler on the client for the suite's action, found ${matching.length}`,
    );
  }

  // Discarded on purpose, as the client's `void this.routeEvent(ev)` is: the
  // harness returns before anything the dispatch started settles.
  void matching[0][2](frame);
}

/**
 * A PI's `sendToPlugin` as UlanziStudio relays it (the PI's `uuid` / `key` /
 * `actionid` and its payload untouched), through the real `normalizeFrame`.
 * The suite's contexts are opaque strings, not Ulanzi's `uuid___key___actionid`,
 * so the context travels as the frame's `key`: the event `normalizeFrame` builds
 * must carry exactly that context's encoding, and is then delivered under the
 * suite's own context, as every other event of the harness is. A payload
 * `normalizeFrame` drops reaches nothing, as on the real client.
 */
function emitPiMessage(context: string, message: unknown): void {
  const raw = {
    cmd: "sendToPlugin",
    uuid: CONTEXT_EVENT_ORDER_ACTION_UUID,
    key: context,
    actionid: PI_ACTIONID,
    payload: message,
  };
  const expected = encodeContext(CONTEXT_EVENT_ORDER_ACTION_UUID, context, PI_ACTIONID);

  for (const event of normalizeFrame(raw)) {
    if (event.context !== expected) {
      throw new Error(`normalizeFrame built the context "${event.context}" for a PI frame, expected "${expected}"`);
    }

    dispatch({ ...event, context });
  }
}

describe("UlanziPlatformAdapter per-context ordering contract (#1597)", () => {
  it.each(CONTEXT_EVENT_ORDER_SCENARIOS)("$name", async ({ run }) => {
    await run(createHarness());
  });
});
