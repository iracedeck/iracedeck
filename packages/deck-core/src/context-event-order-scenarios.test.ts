import { describe, expect, it } from "vitest";

import {
  InTaskBroadcastReferenceAdapter,
  InTaskLivenessReferenceAdapter,
  LateAppearDropReferenceAdapter,
  NoAppearanceTokenReferenceAdapter,
  NoArrivalTokenReferenceAdapter,
  NoPiMessageReferenceAdapter,
  OrderedReferenceAdapter,
  SerialReferenceAdapter,
  SettingsEndsAppearanceReferenceAdapter,
  UnorderedReferenceAdapter,
} from "./context-event-order-reference-adapters.test-support.js";
import {
  CONTEXT_EVENT_ORDER_HOST_EVENTS,
  CONTEXT_EVENT_ORDER_SCENARIOS,
  type ContextEventOrderHarness,
  type ContextEventOrderHostEvent,
  type ContextEventOrderPayload,
  type ContextEventOrderScenario,
} from "./testing.js";
import type { IDeckActionHandler } from "./types.js";

/**
 * The suite's lasting positive controls (#1597, decision 6): every scenario is
 * run against the reference adapters and its outcome on each is pinned, so a
 * scenario edited into a no-op — one that passes on the unordered reference
 * too — turns this red, and the ordered reference proves the suite is
 * passable at all.
 */

type Outcome = "pass" | "fail";

/**
 * The harness a `"none"` adapter would hand the suite over the ordered
 * reference, which does route PI messages: listing `sendToPlugin` among its
 * host events, it states a PI route it then breaks (#1864).
 */
function noneButDeliversHarness(): ContextEventOrderHarness {
  return {
    ...new OrderedReferenceAdapter().harness(),
    piMessages: "none",
    hostEvents: [...CONTEXT_EVENT_ORDER_HOST_EVENTS, "sendToPlugin"],
  };
}

/**
 * The references a scenario may fail on, each breaking one rule, as the
 * harness the suite runs over them. The last two are harness variants over the
 * ordered reference rather than reference classes: one whose contexts' send
 * rejects, and a `"none"` harness whose adapter still delivers PI messages.
 */
const FAILING_REFERENCES = {
  unordered: () => new UnorderedReferenceAdapter().harness(),
  serial: () => new SerialReferenceAdapter().harness(),
  inTaskBroadcast: () => new InTaskBroadcastReferenceAdapter().harness(),
  inTaskLiveness: () => new InTaskLivenessReferenceAdapter().harness(),
  lateAppearDrop: () => new LateAppearDropReferenceAdapter().harness(),
  noArrivalToken: () => new NoArrivalTokenReferenceAdapter().harness(),
  noAppearanceToken: () => new NoAppearanceTokenReferenceAdapter().harness(),
  settingsEndsAppearance: () => new SettingsEndsAppearanceReferenceAdapter().harness(),
  noPiMessage: () => new NoPiMessageReferenceAdapter().harness(),
  rejectingSend: () =>
    new OrderedReferenceAdapter({ send: () => Promise.reject(new Error("the socket is closed")) }).harness(),
  noneButDelivers: noneButDeliversHarness,
} as const;

type FailingReference = keyof typeof FAILING_REFERENCES;

type ExpectedOutcomes = Readonly<Record<FailingReference, Outcome>>;

const pass = "pass";
const fail = "fail";

/** Keyed by the start of the scenario's name, so a reworded tail does not silently drop a row. */
const EXPECTED: Record<string, ExpectedOutcomes> = {
  "a slow appear, then an early disappear": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "no overtaking": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "input after a disappear is dropped": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "input before any appear is dropped": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "two inputs run concurrently": {
    unordered: pass,
    serial: fail,
    inTaskBroadcast: fail,
    inTaskLiveness: fail,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "broadcasts fire only for a live context": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // The unordered reference fires at arrival but also runs the input ahead of the appear, which the scenario sees.
  "a broadcast fires at the input's arrival": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: fail,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "a disappear's arrival stops the broadcasts": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: fail,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "every supported input kind waits": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "a settings change is exclusive": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  "a re-appear after a disappear": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // The chain references deliver the second appear as an appear; the ordered one without the rule drops the settings.
  "a willAppear for a context that is already live": {
    unordered: fail,
    serial: fail,
    inTaskBroadcast: fail,
    inTaskLiveness: fail,
    lateAppearDrop: fail,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // Only the references built on ContextEventOrder have a token to pass on; the one that drops it fails, and
  // so does the one that drops a late appear, whose settings change the scenario checks the token of.
  "an event's isSuperseded is false while it runs alone": {
    unordered: fail,
    serial: fail,
    inTaskBroadcast: fail,
    inTaskLiveness: fail,
    lateAppearDrop: fail,
    noArrivalToken: fail,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // The appearance token (#1824): the chain references carry no token, and the one that drops a late appear
  // never delivers the settings change the scenario checks. The ordered reference without isSuperseded still
  // carries hasAppearanceEnded and passes; the one without it fails, and so does the one that lets a settings
  // change end an appearance.
  "an event's hasAppearanceEnded stays false through a settings change": {
    unordered: fail,
    serial: fail,
    inTaskBroadcast: fail,
    inTaskLiveness: fail,
    lateAppearDrop: fail,
    noArrivalToken: pass,
    noAppearanceToken: fail,
    settingsEndsAppearance: fail,
    noPiMessage: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // The PI channel (#1864). The unordered reference delivers a message at arrival, ahead of the appear; the
  // chain references hold it behind a press in flight; the reference that routes none fails the delivery
  // check. The two harness variants are routed-only skips here.
  "a PI message waits for an appear in flight": {
    unordered: fail,
    serial: fail,
    inTaskBroadcast: fail,
    inTaskLiveness: fail,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: fail,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // The unordered reference delivers for a context that never appeared; the one that routes none fails the
  // delivery check. The chain references decide liveness at arrival (the in-task one once the teardown ran,
  // which the scenario settles for), and every reference drops a payload that is not a plain object.
  "a PI message for a context that is not live": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: fail,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // Every reference's send resolves but the variant whose send rejects; the "none" harness whose adapter still
  // delivers the PI messages it lists fails the no-route check.
  "a context's sendToPropertyInspector resolves": {
    unordered: pass,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: pass,
    rejectingSend: fail,
    noneButDelivers: fail,
  },
};

function expectedFor(scenario: ContextEventOrderScenario): ExpectedOutcomes {
  const key = Object.keys(EXPECTED).find((prefix) => scenario.name.startsWith(prefix));

  if (key === undefined) throw new Error(`no expected outcomes for scenario "${scenario.name}"`);

  return EXPECTED[key];
}

async function outcome(scenario: ContextEventOrderScenario, harness: ContextEventOrderHarness): Promise<Outcome> {
  try {
    await scenario.run(harness);

    return pass;
  } catch {
    return fail;
  }
}

describe("the ordering contract suite against the reference adapters", () => {
  it("has one expected row per scenario and no other", () => {
    expect(CONTEXT_EVENT_ORDER_SCENARIOS.map((scenario) => expectedFor(scenario))).toHaveLength(
      Object.keys(EXPECTED).length,
    );
    expect(new Set(CONTEXT_EVENT_ORDER_SCENARIOS.map((s) => s.name)).size).toBe(CONTEXT_EVENT_ORDER_SCENARIOS.length);
    expect(CONTEXT_EVENT_ORDER_SCENARIOS).toHaveLength(17);
  });

  it("every scenario fails on at least one reference, so none can pass vacuously", () => {
    for (const scenario of CONTEXT_EVENT_ORDER_SCENARIOS) {
      expect(Object.values(expectedFor(scenario)), scenario.name).toContain(fail);
    }
  });

  it("every failing reference fails at least one scenario, so each stands for a rule", () => {
    for (const reference of Object.keys(FAILING_REFERENCES) as FailingReference[]) {
      const failures = CONTEXT_EVENT_ORDER_SCENARIOS.filter((scenario) => expectedFor(scenario)[reference] === fail);

      expect(failures.length, reference).toBeGreaterThan(0);
    }
  });

  describe.each(CONTEXT_EVENT_ORDER_SCENARIOS)("$name", (scenario) => {
    it("passes on the reference built on ContextEventOrder", async () => {
      await expect(scenario.run(new OrderedReferenceAdapter().harness())).resolves.toBeUndefined();
    });

    it.each(Object.keys(FAILING_REFERENCES) as FailingReference[])(
      "has the pinned outcome on the %s reference",
      async (reference) => {
        await expect(outcome(scenario, FAILING_REFERENCES[reference]())).resolves.toBe(
          expectedFor(scenario)[reference],
        );
      },
    );
  });

  it("a failing scenario names the rule and the calls it saw", async () => {
    const [slowAppear] = CONTEXT_EVENT_ORDER_SCENARIOS;

    await expect(slowAppear.run(new UnorderedReferenceAdapter().harness())).rejects.toThrow(
      /a willDisappear waits for the willAppear of its context: expected handler calls \[willAppear\] but saw \[willAppear, willDisappear/,
    );
  });

  it("a harness whose emit reaches nothing fails the delivery check, not the drop check", async () => {
    const dropped = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("input after a disappear"));
    const real = new OrderedReferenceAdapter().harness();
    const deaf: ContextEventOrderHarness = { ...real, emit: () => undefined };

    await expect(dropped?.run(deaf)).rejects.toThrow(/delivery check before a drop check/);
  });

  it("the arrival-token scenario names the missing isSuperseded when an adapter leaves it off", async () => {
    const token = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("an event's isSuperseded"));

    await expect(token?.run(new NoArrivalTokenReferenceAdapter().harness())).rejects.toThrow(
      /every event carries its arrival's isSuperseded \(#1761\): the willAppear while it runs alone carries no isSuperseded/,
    );
  });

  it("the arrival-token scenario fails a harness whose emit reaches nothing on delivery, not on the token", async () => {
    const token = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("an event's isSuperseded"));
    const real = new OrderedReferenceAdapter().harness();
    const deaf: ContextEventOrderHarness = { ...real, emit: () => undefined };

    await expect(token?.run(deaf)).rejects.toThrow(/never reached the handler/);
  });

  it("the appearance-token scenario names the missing hasAppearanceEnded when an adapter leaves it off", async () => {
    const token = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("an event's hasAppearanceEnded"));

    await expect(token?.run(new NoAppearanceTokenReferenceAdapter().harness())).rejects.toThrow(
      /only a disappear or an appear ends it \(#1824\): the willAppear while it runs alone carries no hasAppearanceEnded/,
    );
  });

  it("the appearance-token scenario fails an adapter whose settings change ends an appearance, on that check", async () => {
    const token = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("an event's hasAppearanceEnded"));

    await expect(token?.run(new SettingsEndsAppearanceReferenceAdapter().harness())).rejects.toThrow(
      /expected the willAppear after a didReceiveSettings arrived to report hasAppearanceEnded\(\) false but it reported true/,
    );
  });

  it("the appearance-token scenario fails a harness whose emit reaches nothing on delivery, not on the token", async () => {
    const token = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("an event's hasAppearanceEnded"));
    const real = new OrderedReferenceAdapter().harness();
    const deaf: ContextEventOrderHarness = { ...real, emit: () => undefined };

    await expect(token?.run(deaf)).rejects.toThrow(/never reached the handler \(delivery check before a token check\)/);
  });

  it("the reference that routes no PI message fails exactly the two routed PI scenarios, on their delivery checks", async () => {
    const failed: string[] = [];

    for (const scenario of CONTEXT_EVENT_ORDER_SCENARIOS) {
      try {
        await scenario.run(new NoPiMessageReferenceAdapter().harness());
      } catch (error) {
        failed.push(scenario.name);
        expect(String(error), scenario.name).toMatch(/delivery check before a PI check/);
      }
    }

    expect(failed).toEqual([
      CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message waits"))?.name,
      CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message for a context"))?.name,
    ]);
  });

  it('a "none" harness over the ordered reference passes every scenario and is never asked to emit a PI message', async () => {
    const emitted: ContextEventOrderHostEvent[] = [];

    for (const scenario of CONTEXT_EVENT_ORDER_SCENARIOS) {
      const real = new OrderedReferenceAdapter().harness();
      const none: ContextEventOrderHarness = {
        ...real,
        piMessages: "none",
        emit: (event, context, payload) => {
          emitted.push(event);
          real.emit(event, context, payload);
        },
      };

      await expect(scenario.run(none), scenario.name).resolves.toBeUndefined();
    }

    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted).not.toContain("sendToPlugin");
  });

  it("the PI ordering scenario fails the unordered reference on the message that overtook the appear", async () => {
    const ordered = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message waits"));

    await expect(ordered?.run(new UnorderedReferenceAdapter().harness())).rejects.toThrow(
      /never waits for it \(#1864\): expected handler calls \[willAppear\] but saw \[willAppear, sendToPlugin, sendToPlugin:done\]/,
    );
  });

  it("the PI ordering scenario fails a serialising reference on the message held behind a press", async () => {
    const ordered = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message waits"));

    await expect(ordered?.run(new SerialReferenceAdapter().harness())).rejects.toThrow(
      /expected handler calls \[keyDown, sendToPlugin, sendToPlugin:done\] but saw \[keyDown\]/,
    );
  });

  it("the PI ordering scenario fails a harness whose emit reaches nothing on delivery", async () => {
    const ordered = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message waits"));
    const real = new OrderedReferenceAdapter().harness();
    const deaf: ContextEventOrderHarness = { ...real, emit: () => undefined };

    await expect(ordered?.run(deaf)).rejects.toThrow(/delivery check before a PI check/);
  });

  describe("the PI drop scenario bites on each of its checks", () => {
    const dropped = (): ContextEventOrderScenario => {
      const found = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message for a context"));

      if (found === undefined) throw new Error("no PI drop scenario");

      return found;
    };

    it("for a context that never appeared", async () => {
      await expect(dropped().run(new UnorderedReferenceAdapter().harness())).rejects.toThrow(
        /for a context the host never appeared: expected handler calls \[\] but saw \[sendToPlugin, sendToPlugin:done\]/,
      );
    });

    it("for a context that disappeared", async () => {
      /** The ordered reference, delivering a PI message for a context it has seen appear, live or not. */
      class DeliversAfterDisappear extends OrderedReferenceAdapter {
        private readonly appeared = new Set<string>();

        protected override emit(
          handler: IDeckActionHandler,
          event: ContextEventOrderHostEvent,
          context: string,
          payload: ContextEventOrderPayload,
        ): void {
          if (event === "willAppear") this.appeared.add(context);

          if (event === "sendToPlugin" && this.appeared.has(context) && !this.order.isLive(context)) {
            void this.call(handler, event, context, payload);

            return;
          }

          super.emit(handler, event, context, payload);
        }
      }

      await expect(dropped().run(new DeliversAfterDisappear().harness())).rejects.toThrow(
        /for a context whose willDisappear has arrived: expected handler calls \[\]/,
      );
    });

    it("for a payload that is not a plain object", async () => {
      await expect(
        dropped().run(new OrderedReferenceAdapter({ unfilteredPiMessages: true }).harness()),
      ).rejects.toThrow(/with the payload \["openSettings"\]: expected handler calls \[\]/);
    });

    it("on a harness whose emit reaches nothing, on delivery", async () => {
      const real = new OrderedReferenceAdapter().harness();

      await expect(dropped().run({ ...real, emit: () => undefined })).rejects.toThrow(
        /delivery check before a PI check/,
      );
    });
  });

  describe("the PI send scenario bites on each way a send can fail", () => {
    const sends = (): ContextEventOrderScenario => {
      const found = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a context's sendToPropertyInspector"));

      if (found === undefined) throw new Error("no PI send scenario");

      return found;
    };

    it("a send that rejects", async () => {
      await expect(sends().run(FAILING_REFERENCES.rejectingSend())).rejects.toThrow(
        /the willAppear's context's sendToPropertyInspector rejected \(Error: the socket is closed\)/,
      );
    });

    it("a send that throws", async () => {
      const harness = new OrderedReferenceAdapter({
        send: () => {
          throw new Error("no route");
        },
      }).harness();

      await expect(sends().run(harness)).rejects.toThrow(/sendToPropertyInspector threw \(Error: no route\)/);
    });

    it("a send that never settles", async () => {
      const harness = new OrderedReferenceAdapter({ send: () => new Promise<void>(() => undefined) }).harness();

      await expect(sends().run(harness)).rejects.toThrow(/sendToPropertyInspector did not resolve/);
    });

    it('a "none" harness whose adapter delivers the PI messages it lists', async () => {
      await expect(sends().run(noneButDeliversHarness())).rejects.toThrow(
        /a "none" harness delivers no PI message, whatever host event it emits \(#1864\): onSendToPlugin was called/,
      );
    });

    it("a harness whose emit reaches nothing, on delivery", async () => {
      const real = new OrderedReferenceAdapter().harness();

      await expect(sends().run({ ...real, emit: () => undefined })).rejects.toThrow(
        /never reached the handler \(delivery check before a send check\)/,
      );
    });
  });

  it("the token scenarios hold a routed PI message's arrival fields", async () => {
    for (const prefix of ["an event's isSuperseded", "an event's hasAppearanceEnded"]) {
      const token = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith(prefix));

      /** The ordered reference whose PI messages, alone, carry no arrival fields. */
      class BareMessages extends OrderedReferenceAdapter {
        protected override emit(
          handler: IDeckActionHandler,
          event: ContextEventOrderHostEvent,
          context: string,
          payload: ContextEventOrderPayload,
        ): void {
          if (event === "sendToPlugin") {
            void this.order.enqueue(context, event, () => this.call(handler, event, context, payload));

            return;
          }

          super.emit(handler, event, context, payload);
        }
      }

      await expect(token?.run(new BareMessages().harness()), prefix).rejects.toThrow(
        /the sendToPlugin while it runs alone carries no/,
      );
    }
  });

  it("the late-appear scenario names the missing settings call when the appear is dropped", async () => {
    const late = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a willAppear for a context"));

    await expect(late?.run(new LateAppearDropReferenceAdapter().harness())).rejects.toThrow(
      /ordered as exclusive: expected handler calls \[willAppear, willAppear:done, keyDown, keyDown:done, didReceiveSettings, didReceiveSettings:done\] but saw \[willAppear, willAppear:done, keyDown, keyDown:done\]/,
    );
  });
});
