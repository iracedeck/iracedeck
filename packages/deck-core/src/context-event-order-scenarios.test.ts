import { describe, expect, it } from "vitest";

import {
  InTaskBroadcastReferenceAdapter,
  InTaskLivenessReferenceAdapter,
  LateAppearDropReferenceAdapter,
  NoAppearanceTokenReferenceAdapter,
  NoArrivalTokenReferenceAdapter,
  NoPiMessageReferenceAdapter,
  NoPiSendReferenceAdapter,
  OrderedReferenceAdapter,
  PiBehindAppearOnlyReferenceAdapter,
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
import type { IDeckActionHandler, IDeckArrivalFields } from "./types.js";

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
 * rejects (and so reaches no PI either), and a `"none"` harness whose adapter
 * still delivers PI messages.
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
  noPiSend: () => new NoPiSendReferenceAdapter().harness(),
  piBehindAppearOnly: () => new PiBehindAppearOnlyReferenceAdapter().harness(),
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // The PI channel (#1864). The unordered reference delivers a message at arrival, ahead of the appear; the
  // chain references hold it behind a press in flight; the reference that routes none fails the delivery
  // check, and the one that holds a message behind the appear only lets it overtake a settings change in
  // flight. The two harness variants are routed-only skips here.
  "a PI message waits for an appear or a settings change in flight": {
    unordered: fail,
    serial: fail,
    inTaskBroadcast: fail,
    inTaskLiveness: fail,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: fail,
    noPiSend: pass,
    piBehindAppearOnly: fail,
    rejectingSend: pass,
    noneButDelivers: pass,
  },
  // The unordered reference delivers for a context that never appeared; the one that routes none fails the
  // delivery check. The chain references decide liveness at arrival, but the in-task one ends it only once
  // the teardown ran, so it delivers a message arriving while that teardown waits; every reference drops a
  // payload that is not a plain object.
  "a PI message for a context that is not live": {
    unordered: fail,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: fail,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: fail,
    noPiSend: pass,
    piBehindAppearOnly: pass,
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
    noPiSend: pass,
    piBehindAppearOnly: pass,
    rejectingSend: fail,
    noneButDelivers: fail,
  },
  // Every reference delivers a send to its own context's PI at once but the one whose sends reach no PI, and
  // the variant whose send rejects, which delivers nothing either. The reference that routes no PI message
  // delivers through its appear handles but has no PI message's handle to answer through, which a routed
  // host must give, and the "none" harness is a routed-only skip.
  "a payload a live context sends to its Property Inspector": {
    unordered: pass,
    serial: pass,
    inTaskBroadcast: pass,
    inTaskLiveness: pass,
    lateAppearDrop: pass,
    noArrivalToken: pass,
    noAppearanceToken: pass,
    settingsEndsAppearance: pass,
    noPiMessage: fail,
    noPiSend: fail,
    piBehindAppearOnly: pass,
    rejectingSend: fail,
    noneButDelivers: pass,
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
    expect(CONTEXT_EVENT_ORDER_SCENARIOS).toHaveLength(18);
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

  it("the reference that routes no PI message fails exactly the three routed PI scenarios, on their delivery checks", async () => {
    const failed: string[] = [];

    for (const scenario of CONTEXT_EVENT_ORDER_SCENARIOS) {
      try {
        await scenario.run(new NoPiMessageReferenceAdapter().harness());
      } catch (error) {
        failed.push(scenario.name);
        expect(String(error), scenario.name).toMatch(/delivery check before a PI (send )?check/);
      }
    }

    expect(failed).toEqual([
      CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message waits"))?.name,
      CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message for a context"))?.name,
      CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a payload a live context sends"))?.name,
    ]);
  });

  it('a "none" harness over the ordered reference passes every scenario, is never asked to emit a PI message and is never asked what reached a PI', async () => {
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
        piSent: () => {
          throw new Error('piSent consulted on a "none" harness');
        },
        showPropertyInspector: () => {
          throw new Error('showPropertyInspector called on a "none" harness');
        },
      };

      await expect(scenario.run(none), scenario.name).resolves.toBeUndefined();
    }

    expect(emitted.length).toBeGreaterThan(0);
    expect(emitted).not.toContain("sendToPlugin");
  });

  it("the reference whose sends reach no PI fails exactly the PI delivery scenario, on the first delivery", async () => {
    const failed: string[] = [];

    for (const scenario of CONTEXT_EVENT_ORDER_SCENARIOS) {
      try {
        await scenario.run(new NoPiSendReferenceAdapter().harness());
      } catch (error) {
        failed.push(scenario.name);
        expect(String(error), scenario.name).toMatch(
          /sent through ctx-1's willAppear handle \(send, then show\), reached ctx-1's PI 0 time\(s\), expected once; piSent\("ctx-1"\) is \[\]/,
        );
      }
    }

    expect(failed).toEqual([
      CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a payload a live context sends"))?.name,
    ]);
  });

  describe("the PI delivery scenario bites on each way a delivery can go wrong", () => {
    const delivers = (): ContextEventOrderScenario => {
      const found = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a payload a live context sends"));

      if (found === undefined) throw new Error("no PI delivery scenario");

      return found;
    };

    /**
     * The ordered reference over a host that, like Elgato's SDK, sends only to
     * the one PI it has seen appear and holds each other context's latest
     * payload until its PI appears; `flushOnShow: false` never sends a held one.
     */
    class HoldingReference extends OrderedReferenceAdapter {
      private visible: string | undefined;
      private readonly held = new Map<string, Readonly<Record<string, unknown>>>();

      constructor(private readonly flushOnShow = true) {
        super();
      }

      protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
        if (this.visible === context) {
          super.deliverToPi(context, payload);
        } else {
          this.held.set(context, payload);
        }
      }

      protected override showPi(context: string): void {
        this.visible = context;

        const payload = this.held.get(context);

        if (payload === undefined || !this.flushOnShow) return;

        this.held.delete(context);
        super.deliverToPi(context, payload);
      }
    }

    it("passes on a host that holds a payload until its PI is shown, in both orders", async () => {
      await expect(delivers().run(new HoldingReference().harness())).resolves.toBeUndefined();
    });

    it("a payload held and never delivered when its PI is shown", async () => {
      await expect(delivers().run(new HoldingReference(false).harness())).rejects.toThrow(
        /"label":"held"\}, sent through ctx-1's willAppear handle \(send, then show\), reached ctx-1's PI 0 time\(s\)/,
      );
    });

    it("a payload delivered twice", async () => {
      class Twice extends OrderedReferenceAdapter {
        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          super.deliverToPi(context, payload);
          super.deliverToPi(context, payload);
        }
      }

      await expect(delivers().run(new Twice().harness())).rejects.toThrow(
        /reached ctx-1's PI 2 time\(s\), expected once/,
      );
    });

    it("a payload delivered changed", async () => {
      class Rewrites extends OrderedReferenceAdapter {
        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          super.deliverToPi(context, { ...payload, wrapped: true });
        }
      }

      await expect(delivers().run(new Rewrites().harness())).rejects.toThrow(
        /reached ctx-1's PI 0 time\(s\), expected once; piSent\("ctx-1"\) is \[\{"event":"contextEventOrderProbe","label":"held","wrapped":true\}\]/,
      );
    });

    it("the payload object the action handed over, changed in place", async () => {
      class Stamps extends OrderedReferenceAdapter {
        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          super.deliverToPi(context, { ...payload });
          (payload as Record<string, unknown>).sentAt = 1;
        }
      }

      await expect(delivers().run(new Stamps().harness())).rejects.toThrow(
        /the adapter changed the payload it was handed, from \{"event":"contextEventOrderProbe","label":"held"\} to/,
      );
    });

    it("a payload that reaches another context's PI as well", async () => {
      class Leaks extends OrderedReferenceAdapter {
        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          super.deliverToPi(context, payload);

          if (context === "ctx-1") super.deliverToPi("ctx-2", payload);
        }
      }

      await expect(delivers().run(new Leaks().harness())).rejects.toThrow(
        /ctx-1's payloads \[\{"event":"contextEventOrderProbe","label":"held"\},.*\] reached ctx-2's PI too/,
      );
    });

    it("passes on a host that rebuilds a payload with its members in another order", async () => {
      class Reorders extends OrderedReferenceAdapter {
        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          super.deliverToPi(context, Object.fromEntries(Object.entries(payload).reverse()));
        }
      }

      await expect(delivers().run(new Reorders().harness())).resolves.toBeUndefined();
    });

    it("a send that delivers but then rejects", async () => {
      class DeliversThenRejects extends OrderedReferenceAdapter {
        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          super.deliverToPi(context, payload);

          throw new Error("acknowledgement lost");
        }
      }

      await expect(delivers().run(new DeliversThenRejects().harness())).rejects.toThrow(
        /was delivered but its sendToPropertyInspector rejected \(Error: acknowledgement lost\); it must resolve/,
      );
    });

    it("a payload delivered alongside an altered copy", async () => {
      class AddsCopy extends OrderedReferenceAdapter {
        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          super.deliverToPi(context, payload);
          super.deliverToPi(context, { ...payload, copy: true });
        }
      }

      await expect(delivers().run(new AddsCopy().harness())).rejects.toThrow(
        /ctx-1's PI received \[.*"copy":true.*\], expected exactly its own payloads/,
      );
    });

    it("an earlier payload delivered again after its own check", async () => {
      /** From a context's second show on, re-sends the first payload that context was ever sent. */
      class Replays extends OrderedReferenceAdapter {
        private readonly sent = new Map<string, Array<Readonly<Record<string, unknown>>>>();
        private readonly shown = new Set<string>();

        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          super.deliverToPi(context, payload);
          this.sent.set(context, [...(this.sent.get(context) ?? []), payload]);
        }

        protected override showPi(context: string): void {
          const first = this.sent.get(context)?.[0];

          if (this.shown.has(context) && first !== undefined) super.deliverToPi(context, first);

          this.shown.add(context);
        }
      }

      await expect(delivers().run(new Replays().harness())).rejects.toThrow(
        /ctx-1's PI received \[.*\], expected exactly its own payloads \[.*\], each once/,
      );
    });

    it("an answer through a PI message's own handle that reaches no PI", async () => {
      /** Delivers through the appear handles only: a send from the context a PI message carries reaches nothing. */
      class SilentAnswers extends OrderedReferenceAdapter {
        private answering = false;

        protected override emit(
          handler: IDeckActionHandler,
          event: ContextEventOrderHostEvent,
          context: string,
          payload: ContextEventOrderPayload,
        ): void {
          if (event === "sendToPlugin") this.answering = true;

          super.emit(handler, event, context, payload);
        }

        protected override deliverToPi(context: string, payload: Readonly<Record<string, unknown>>): void {
          if (!this.answering) super.deliverToPi(context, payload);
        }
      }

      await expect(delivers().run(new SilentAnswers().harness())).rejects.toThrow(
        /"label":"answer"\}, sent through ctx-1's sendToPlugin handle \(send, then show\), reached ctx-1's PI 0 time\(s\)/,
      );
    });

    it("a harness whose emit reaches nothing, on delivery", async () => {
      const real = new OrderedReferenceAdapter().harness();

      await expect(delivers().run({ ...real, emit: () => undefined })).rejects.toThrow(
        /ctx-1's willAppear handle never reached the handler \(delivery check before a PI send check\)/,
      );
    });
  });

  it("a reference that queues a PI message on its context but hands the handler another context's handle fails every routed PI scenario", async () => {
    /** Orders a PI message on the right context, then builds its event for another. */
    class Misaddressed extends OrderedReferenceAdapter {
      protected override call(
        handler: IDeckActionHandler,
        event: ContextEventOrderHostEvent,
        context: string,
        payload: ContextEventOrderPayload,
        fields: IDeckArrivalFields = {},
      ): Promise<void> | void {
        return super.call(handler, event, event === "sendToPlugin" ? "ctx-elsewhere" : context, payload, fields);
      }
    }

    const ordered = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message waits"));
    const delivers = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a payload a live context sends"));

    await expect(ordered?.run(new Misaddressed().harness())).rejects.toThrow(
      /the message emitted for ctx-delivery reached the handler as ctx-elsewhere's/,
    );
    await expect(delivers?.run(new Misaddressed().harness())).rejects.toThrow(
      /ctx-1's sendToPlugin handle never reached the handler/,
    );
  });

  it("a reference that routes only a PI message carrying an event fails every routed PI scenario on its delivery check", async () => {
    /** Drops a plain-object PI message with no string `event`, which the handler contract accepts. */
    class RequiresEvent extends OrderedReferenceAdapter {
      protected override emit(
        handler: IDeckActionHandler,
        event: ContextEventOrderHostEvent,
        context: string,
        payload: ContextEventOrderPayload,
      ): void {
        const message = (payload as { message?: unknown }).message;

        if (event === "sendToPlugin" && typeof (message as { event?: unknown } | null)?.event !== "string") return;

        super.emit(handler, event, context, payload);
      }
    }

    for (const prefix of ["a PI message waits", "a PI message for a context"]) {
      const scenario = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith(prefix));

      await expect(scenario?.run(new RequiresEvent().harness()), prefix).rejects.toThrow(
        /a PI message reaches onSendToPlugin on a "routed" harness \(delivery check before a PI check\)/,
      );
    }
  });

  it("a reference that changes a PI message in place before handing it on fails the delivery check", async () => {
    class Stamps extends OrderedReferenceAdapter {
      protected override emit(
        handler: IDeckActionHandler,
        event: ContextEventOrderHostEvent,
        context: string,
        payload: ContextEventOrderPayload,
      ): void {
        const message = (payload as { message?: unknown }).message;

        if (event === "sendToPlugin" && message !== null && typeof message === "object") {
          (message as Record<string, unknown>).stamped = true;
        }

        super.emit(handler, event, context, payload);
      }
    }

    const ordered = CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message waits"));

    await expect(ordered?.run(new Stamps().harness())).rejects.toThrow(
      /expected the message \{"probe":"delivery-ctx-delivery-0"\} but saw \{"probe":"delivery-ctx-delivery-0","stamped":true\}/,
    );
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

  it("the reference that holds a PI message behind the appear only fails exactly the PI ordering scenario, on the settings change it overtook", async () => {
    const failed: string[] = [];

    for (const scenario of CONTEXT_EVENT_ORDER_SCENARIOS) {
      try {
        await scenario.run(new PiBehindAppearOnlyReferenceAdapter().harness());
      } catch (error) {
        failed.push(scenario.name);
        expect(String(error), scenario.name).toMatch(
          /never waits for it \(#1864\): expected handler calls \[didReceiveSettings\] but saw \[didReceiveSettings, sendToPlugin\]/,
        );
      }
    }

    expect(failed).toEqual([CONTEXT_EVENT_ORDER_SCENARIOS.find((s) => s.name.startsWith("a PI message waits"))?.name]);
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

    it("for a context whose willDisappear arrived while its teardown waits", async () => {
      await expect(dropped().run(new InTaskLivenessReferenceAdapter().harness())).rejects.toThrow(
        /while its teardown waits behind a settings change: expected handler calls \[didReceiveSettings:done, willDisappear, willDisappear:done\] but saw \[.*sendToPlugin.*\]/,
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
