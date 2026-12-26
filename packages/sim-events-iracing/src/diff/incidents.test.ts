import { IncidentFlags, type TelemetryData, TrkLoc } from "@iracedeck/iracing-sdk";
import { describe, expect, it } from "vitest";

import { createInitialState } from "../state.js";
import {
  classifyIncident,
  COLLISION_CAR_VALUE_DIRT,
  COLLISION_CAR_VALUE_PAVEMENT,
  diffIncidents,
  INCIDENT_BURST_QUIET_MS,
  INCIDENT_LATE_TYPE_MS,
  INCIDENT_SEQUENCE_GAP_MS,
  incidentTypeValue,
  isTypeConsistent,
  resolveCollisionCarValue,
} from "./incidents.js";
import type { PendingEvent } from "./types.js";

describe("classifyIncident", () => {
  it.each([
    [IncidentFlags.RepOutOfControl, "out-of-control"],
    [IncidentFlags.RepOffTrack, "off-track"],
    [IncidentFlags.RepContactWithWorld, "contact-world"],
    [IncidentFlags.RepCollisionWithWorld, "collision-world"],
    [IncidentFlags.RepContactWithCar, "contact-car"],
    [IncidentFlags.RepCollisionWithCar, "collision-car"],
  ])("maps report byte %i to %s", (input, expected) => {
    expect(classifyIncident(input)).toBe(expected);
  });

  it("returns null for RepNoReport", () => {
    expect(classifyIncident(IncidentFlags.RepNoReport)).toBeNull();
  });

  it("returns null for the Ongoing variants iRacing never emits", () => {
    expect(classifyIncident(IncidentFlags.RepOffTrackOngoing)).toBeNull();
    expect(classifyIncident(IncidentFlags.RepCollisionWithWorldOngoing)).toBeNull();
  });

  it("ignores the penalty byte when classifying the report byte", () => {
    // Report byte 0x02 (RepOffTrack) + Pen byte 0x0200 (PenOneX) — the report
    // mask must isolate the low byte cleanly so the penalty bits don't
    // perturb classification.
    const combined = IncidentFlags.RepOffTrack | IncidentFlags.PenOneX;
    expect(classifyIncident(combined)).toBe("off-track");
  });

  it("returns null for unknown high values to stay forward-compatible", () => {
    // Hypothetical future iRacing report code the bus doesn't know about.
    expect(classifyIncident(0x00ff)).toBeNull();
  });
});

function tick(overrides: Partial<TelemetryData> = {}): TelemetryData {
  return {
    IsOnTrack: true,
    OnPitRoad: false,
    PlayerTrackSurface: TrkLoc.OnTrack,
    PlayerTrackSurfaceMaterial: 0,
    PlayerCarMyIncidentCount: 0,
    PlayerIncidents: 0,
    ...overrides,
  } as unknown as TelemetryData;
}

function collect(): { events: PendingEvent[]; emit: (e: PendingEvent) => void } {
  const events: PendingEvent[] = [];

  return { events, emit: (e) => events.push(e) };
}

function occurred(
  events: PendingEvent[],
): Array<{ delta: number; points: number; type: string; replaces: number | null }> {
  return events.filter((e) => e.event === "incident.occurred").map((e) => e.data as never);
}

describe("incidentTypeValue / resolveCollisionCarValue", () => {
  it("maps the Sporting Code §3.5.1 values", () => {
    expect(incidentTypeValue("off-track", COLLISION_CAR_VALUE_PAVEMENT)).toBe(1);
    expect(incidentTypeValue("out-of-control", COLLISION_CAR_VALUE_PAVEMENT)).toBe(2);
    expect(incidentTypeValue("contact-world", COLLISION_CAR_VALUE_PAVEMENT)).toBe(0);
    expect(incidentTypeValue("collision-world", COLLISION_CAR_VALUE_PAVEMENT)).toBe(2);
    expect(incidentTypeValue("contact-car", COLLISION_CAR_VALUE_PAVEMENT)).toBe(0);
    expect(incidentTypeValue("collision-car", COLLISION_CAR_VALUE_PAVEMENT)).toBe(4);
    expect(incidentTypeValue("collision-car", COLLISION_CAR_VALUE_DIRT)).toBe(2);
  });

  it("resolves collision-car by discipline, defaulting to pavement", () => {
    expect(resolveCollisionCarValue({ WeekendInfo: { TrackType: "dirt oval" } })).toBe(2);
    expect(resolveCollisionCarValue({ WeekendInfo: { TrackType: "road course" } })).toBe(4);
    expect(resolveCollisionCarValue(null)).toBe(4);
  });
});

describe("diffIncidents — type-value announcements (issue #938)", () => {
  function seed(state: ReturnType<typeof createInitialState>, emit: (e: PendingEvent) => void): void {
    diffIncidents(state, tick(), 1_000, emit);
  }

  it("replays capture sequence B: a slow escalation announces the collision's full value", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    // Off-track: byte one frame, count lags ~2 frames.
    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack | IncidentFlags.PenOneX }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033 + INCIDENT_BURST_QUIET_MS, emit);
    expect(occurred(events)).toEqual([{ delta: 1, points: 1, type: "off-track", replaces: null }]);

    // Collision with a car 4.1 s later — a new burst, but the spoken value is
    // the TYPE's value (4x), never the marginal +3 the count moved by.
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepCollisionWithCar }),
      6_100,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 6_133, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 6_133 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([
      { delta: 1, points: 1, type: "off-track", replaces: null },
      { delta: 3, points: 4, type: "collision-car", replaces: 1 },
    ]);
  });

  it("replays capture sequence C: an untyped increment is kept and a late byte retypes the burst", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    // Second increment lands with NO byte; its report byte follows 2 frames later.
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 3_000, emit);
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 2, PlayerIncidents: IncidentFlags.RepOutOfControl }),
      3_033,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 3_033 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 2, points: 2, type: "out-of-control", replaces: null }]);
  });

  it("does not retype the burst from a byte beyond the late-type window", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    // An unrelated classified byte 500 ms later (no count movement) must not
    // repaint the pending off-track burst.
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepContactWithCar }),
      2_033 + INCIDENT_LATE_TYPE_MS + 300,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 4_500, emit);

    expect(occurred(events)).toEqual([{ delta: 1, points: 1, type: "off-track", replaces: null }]);
  });

  it("does not let a lesser late byte downgrade an already-typed burst", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    // Hard car collision types the burst at 4x...
    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepCollisionWithCar }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 2_033, emit);
    // ...then a light rub reports 100 ms later with no count movement — it
    // must not repaint the burst down to a 0-point contact.
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 4, PlayerIncidents: IncidentFlags.RepContactWithCar }),
      2_133,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 2_133 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 4, points: 4, type: "collision-car", replaces: null }]);
  });

  it("keeps the worst type when a lighter incident coalesces after a heavier one", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    // Wall collision (2x)...
    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepCollisionWithWorld }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 2_033, emit);
    // ...then a separate off-track 1 s later, inside the same quiet window.
    // The heavier wall hit must stay the announced type and value.
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 2, PlayerIncidents: IncidentFlags.RepOffTrack }),
      3_000,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 3 }), 3_033, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 3 }), 3_033 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 3, points: 2, type: "collision-world", replaces: null }]);
  });

  it("holds the hard-cap flush open for a trailing report byte", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    // A sustained crash keeps the burst alive to the hard cap: increments at
    // 2000 (typed off-track), 3300, 4600, and 4990 — the last one untyped,
    // its collision byte trailing by 2 frames, right as the cap expires.
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepOffTrack }),
      2_000,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 3_300, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 3 }), 4_600, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 4_990, emit);

    // Cap expired (age 3010 ms) but the late-type window is still open — the
    // flush must wait for the trailing byte instead of announcing off-track.
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 5_010, emit);
    expect(occurred(events)).toEqual([]);

    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 4, PlayerIncidents: IncidentFlags.RepCollisionWithCar }),
      5_023,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 5_200, emit);

    expect(occurred(events)).toEqual([{ delta: 4, points: 4, type: "collision-car", replaces: null }]);
  });

  it("announces the discipline-resolved collision-car value", () => {
    const run = (
      collisionCarValue: number,
      count: number,
    ): Array<{ delta: number; points: number; type: string; replaces: number | null }> => {
      const state = createInitialState();
      const { events, emit } = collect();
      diffIncidents(state, tick(), 1_000, emit, collisionCarValue);
      diffIncidents(
        state,
        tick({ PlayerIncidents: IncidentFlags.RepCollisionWithCar }),
        2_000,
        emit,
        collisionCarValue,
      );
      diffIncidents(state, tick({ PlayerCarMyIncidentCount: count }), 2_033, emit, collisionCarValue);
      diffIncidents(
        state,
        tick({ PlayerCarMyIncidentCount: count }),
        2_033 + INCIDENT_BURST_QUIET_MS,
        emit,
        collisionCarValue,
      );

      return occurred(events);
    };

    expect(run(COLLISION_CAR_VALUE_DIRT, 2)).toEqual([{ delta: 2, points: 2, type: "collision-car", replaces: null }]);
    expect(run(COLLISION_CAR_VALUE_PAVEMENT, 4)).toEqual([
      { delta: 4, points: 4, type: "collision-car", replaces: null },
    ]);
    // A pavement car collision the count scored as only 2 is not a 4x (#1122).
    expect(run(COLLISION_CAR_VALUE_PAVEMENT, 2)).toEqual([]);
  });

  it("never types a counted burst with a 0x contact byte (#1122)", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepContactWithCar }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([]);
  });

  it("keeps an untyped-only burst silent", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_000 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([]);
  });

  it("announces two separated off-tracks independently", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033 + INCIDENT_BURST_QUIET_MS, emit);
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepOffTrack }),
      7_000,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 7_033, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 7_033 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([
      { delta: 1, points: 1, type: "off-track", replaces: null },
      { delta: 1, points: 1, type: "off-track", replaces: null },
    ]);
  });

  it("clears the pending burst on pit-lane entry", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1, OnPitRoad: true }), 2_100, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 6_000, emit);

    expect(occurred(events)).toEqual([]);
  });
});

describe("isTypeConsistent (issue #1122)", () => {
  it("accepts a type whose value is positive and within the chain total", () => {
    expect(isTypeConsistent("off-track", 1, COLLISION_CAR_VALUE_PAVEMENT)).toBe(true);
    expect(isTypeConsistent("collision-car", 4, COLLISION_CAR_VALUE_PAVEMENT)).toBe(true);
    expect(isTypeConsistent("collision-car", 2, COLLISION_CAR_VALUE_DIRT)).toBe(true);
    expect(isTypeConsistent("off-track", 3, COLLISION_CAR_VALUE_PAVEMENT)).toBe(true);
  });

  it("rejects a type worth more than the count scored", () => {
    expect(isTypeConsistent("collision-car", 1, COLLISION_CAR_VALUE_PAVEMENT)).toBe(false);
    expect(isTypeConsistent("collision-car", 3, COLLISION_CAR_VALUE_PAVEMENT)).toBe(false);
    expect(isTypeConsistent("out-of-control", 1, COLLISION_CAR_VALUE_PAVEMENT)).toBe(false);
  });

  it("rejects a 0x type once the count moved", () => {
    expect(isTypeConsistent("contact-car", 1, COLLISION_CAR_VALUE_PAVEMENT)).toBe(false);
    expect(isTypeConsistent("contact-world", 4, COLLISION_CAR_VALUE_PAVEMENT)).toBe(false);
  });
});

describe("diffIncidents — the count bounds the type (issue #1122)", () => {
  function seed(state: ReturnType<typeof createInitialState>, emit: (e: PendingEvent) => void): void {
    diffIncidents(state, tick(), 1_000, emit);
  }

  it("the reported bug: a stale car-collision byte does not type a later +1 off-track", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    // Light car contact the sim reports as a collision but scores 0x.
    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepCollisionWithCar }), 2_000, emit);
    diffIncidents(state, tick(), 2_016, emit);
    // An off-track 800 ms later: the +1 lands on a tick with no byte, its
    // off-track byte trailing by 2 frames.
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_800, emit);
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepOffTrack }),
      2_833,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_833 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 1, points: 1, type: "off-track", replaces: null }]);
  });

  it("keeps an off-track byte that a later contact byte lands on top of before the increment", () => {
    for (const contact of [IncidentFlags.RepContactWithCar, IncidentFlags.RepCollisionWithCar]) {
      const state = createInitialState();
      const { events, emit } = collect();
      seed(state, emit);

      // The off-track byte leads its increment by ~190 ms (every capture);
      // a car-contact byte lands in that gap.
      diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
      diffIncidents(state, tick({ PlayerIncidents: contact }), 2_100, emit);
      diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_190, emit);
      diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_190 + INCIDENT_BURST_QUIET_MS, emit);

      expect(occurred(events)).toEqual([{ delta: 1, points: 1, type: "off-track", replaces: null }]);
    }
  });

  it("does not let a same-tick collision byte type a fresh +1", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepCollisionWithCar }),
      2_190,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_190 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 1, points: 1, type: "off-track", replaces: null }]);
  });

  it("stays silent for a contact byte followed by quiet, and after it for an untyped +1", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepContactWithCar }), 2_000, emit);
    diffIncidents(state, tick(), 4_000, emit);
    expect(occurred(events)).toEqual([]);

    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 5_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 5_000 + INCIDENT_BURST_QUIET_MS, emit);
    expect(occurred(events)).toEqual([]);
  });

  it("does not adopt a late byte the count contradicts", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_190, emit);
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepCollisionWithCar }),
      2_223,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_223 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 1, points: 1, type: "off-track", replaces: null }]);
  });

  it("still announces a fresh 4x car collision", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepCollisionWithCar }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 2_108, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 2_108 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 4, points: 4, type: "collision-car", replaces: null }]);
  });

  it("does not chain an escalation past the sequence gap", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_190, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_190 + INCIDENT_BURST_QUIET_MS, emit);

    const later = 2_190 + INCIDENT_SEQUENCE_GAP_MS + 1_000;
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepCollisionWithCar }),
      later,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), later + 108, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), later + 108 + INCIDENT_BURST_QUIET_MS, emit);

    // Only the off-track: a +3 outside the chain cannot be a 4x.
    expect(occurred(events)).toEqual([{ delta: 1, points: 1, type: "off-track", replaces: null }]);
  });

  it("types an increment with the worst consistent byte, not the latest", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepCollisionWithWorld }), 2_000, emit);
    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_080, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 2_200, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 2_200 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 2, points: 2, type: "collision-world", replaces: null }]);
  });

  it("resets the chain when the count goes down", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 5 }), 1_000, emit);
    diffIncidents(
      state,
      tick({ PlayerIncidents: IncidentFlags.RepOffTrack, PlayerCarMyIncidentCount: 5 }),
      2_000,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 8 }), 2_100, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 8 }), 2_100 + INCIDENT_BURST_QUIET_MS, emit);
    expect(occurred(events)).toEqual([{ delta: 3, points: 1, type: "off-track", replaces: null }]);

    // New session: the count drops to 0 with the car on track, then a stale
    // collision byte and a +1 inside the old chain's gap.
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 0 }), 5_000, emit);
    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepCollisionWithCar }), 5_500, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 6_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 6_000 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 3, points: 1, type: "off-track", replaces: null }]);
  });

  it("resets the chain on pit-lane entry", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepCollisionWithWorld }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 2_100, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2 }), 2_100 + INCIDENT_BURST_QUIET_MS, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 2, OnPitRoad: true }), 4_000, emit);
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 2, PlayerIncidents: IncidentFlags.RepCollisionWithCar }),
      5_000,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 5_100, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 5_100 + INCIDENT_BURST_QUIET_MS, emit);

    expect(occurred(events)).toEqual([{ delta: 2, points: 2, type: "collision-world", replaces: null }]);
  });
});

/** Every incident emit in emit order — the order the translator publishes them in. */
function incidentEmits(events: PendingEvent[]): Array<{ event: string; data: unknown }> {
  return events.filter((e) => e.event.startsWith("incident.")).map((e) => ({ event: e.event, data: e.data }));
}

describe("diffIncidents — incident.scored, the type-blind signal (issue #1122)", () => {
  function seed(state: ReturnType<typeof createInitialState>, emit: (e: PendingEvent) => void): void {
    diffIncidents(state, tick(), 1_000, emit);
  }

  it("emits incident.scored, and not incident.occurred, for a counted burst no byte could type", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    // A 0x contact byte is never consistent with a moved count, so the burst
    // stays untyped — yet the count moved, and the lap it moved on is gone.
    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepContactWithCar }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033 + INCIDENT_BURST_QUIET_MS, emit);

    expect(incidentEmits(events)).toEqual([{ event: "incident.scored", data: { delta: 1 } }]);
  });

  it("emits both for a typed burst, incident.scored first", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033 + INCIDENT_BURST_QUIET_MS, emit);

    // The order is the mechanism: the qualifying lap-invalidation contract
    // fires on the first and must hold the Voice bus before the incident
    // contracts hear the second.
    expect(incidentEmits(events)).toEqual([
      { event: "incident.scored", data: { delta: 1 } },
      { event: "incident.occurred", data: { delta: 1, points: 1, type: "off-track", replaces: null } },
    ]);
  });

  it("carries the burst's whole accumulated delta", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepOffTrack }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_033, emit);
    diffIncidents(
      state,
      tick({ PlayerCarMyIncidentCount: 1, PlayerIncidents: IncidentFlags.RepCollisionWithCar }),
      2_200,
      emit,
    );
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 2_233, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 4 }), 2_233 + INCIDENT_BURST_QUIET_MS, emit);

    expect(incidentEmits(events)).toEqual([
      { event: "incident.scored", data: { delta: 4 } },
      { event: "incident.occurred", data: { delta: 4, points: 4, type: "collision-car", replaces: null } },
    ]);
  });

  it("emits nothing while the count does not move, whatever the report byte says", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerIncidents: IncidentFlags.RepCollisionWithCar }), 2_000, emit);
    diffIncidents(state, tick(), 2_033, emit);
    diffIncidents(state, tick(), 2_033 + INCIDENT_BURST_QUIET_MS, emit);
    diffIncidents(state, tick(), 6_000, emit);

    expect(incidentEmits(events)).toEqual([]);
  });

  it("is cleared by pit-lane entry without emitting", () => {
    const state = createInitialState();
    const { events, emit } = collect();
    seed(state, emit);

    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 2_000, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1, OnPitRoad: true }), 2_100, emit);
    diffIncidents(state, tick({ PlayerCarMyIncidentCount: 1 }), 6_000, emit);

    expect(incidentEmits(events)).toEqual([]);
  });
});

describe("diffIncidents — what an announcement takes the place of (issue #1883)", () => {
  /** Drives counts and report bytes; `flushAt` leaves the burst quiet long enough to announce. */
  function drive() {
    const state = createInitialState();
    const { events, emit } = collect();
    let count = 0;

    diffIncidents(state, tick(), 1_000, emit);

    return {
      /** The count moves by `delta` at `at` with `byte` on the same tick, and the burst flushes. */
      score(at: number, delta: number, byte: number, dirt = false): void {
        const value = dirt ? COLLISION_CAR_VALUE_DIRT : COLLISION_CAR_VALUE_PAVEMENT;

        count += delta;
        diffIncidents(state, tick({ PlayerCarMyIncidentCount: count, PlayerIncidents: byte }), at, emit, value);
        diffIncidents(state, tick({ PlayerCarMyIncidentCount: count }), at + INCIDENT_BURST_QUIET_MS, emit, value);
      },
      /** As `score`, without the flush: the incident is still settling. */
      count(at: number, delta: number, byte: number, dirt = false): void {
        const value = dirt ? COLLISION_CAR_VALUE_DIRT : COLLISION_CAR_VALUE_PAVEMENT;

        count += delta;
        diffIncidents(state, tick({ PlayerCarMyIncidentCount: count, PlayerIncidents: byte }), at, emit, value);
      },
      tick(at: number, overrides: Record<string, unknown>): void {
        diffIncidents(state, tick({ PlayerCarMyIncidentCount: count, ...overrides }), at, emit);
      },
      resetCount(at: number): void {
        count = 0;
        diffIncidents(state, tick(), at, emit);
      },
      unannounced: () => events.filter((e) => e.event === "incident.unannounced").map((e) => e.data),
      announced: () => occurred(events).map(({ points, replaces }) => ({ points, replaces })),
    };
  }

  it("names the last announced value at every step of one incident", () => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack);
    d.score(5_000, 1, IncidentFlags.RepCollisionWithWorld);
    d.score(8_000, 2, IncidentFlags.RepCollisionWithCar);

    expect(d.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 2, replaces: 1 },
      { points: 4, replaces: 2 },
    ]);
  });

  it("replaces nothing when the first step was never announced", () => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepNoReport);
    d.score(5_000, 3, IncidentFlags.RepCollisionWithCar);

    expect(d.announced()).toEqual([{ points: 4, replaces: null }]);
  });

  it("a worse incident the sim scored in full is a new one: 1x, then +4 for a 4x", () => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack);
    d.score(8_000, 4, IncidentFlags.RepCollisionWithCar);
    // And one more step short of its own value grows the 1x that follows it.
    d.score(14_000, 1, IncidentFlags.RepOffTrack);
    d.score(17_000, 1, IncidentFlags.RepCollisionWithWorld);

    expect(d.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 4, replaces: null },
      { points: 1, replaces: null },
      { points: 2, replaces: 1 },
    ]);
  });

  it("counts the steps that were not announced as movement: 1x, an untyped +1, then +2 to 4x", () => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack);
    d.score(5_000, 1, IncidentFlags.RepNoReport);
    d.score(8_000, 2, IncidentFlags.RepCollisionWithCar);

    expect(d.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 4, replaces: 1 },
    ]);
  });

  it.each([
    ["the car", { IsOnTrack: false }],
    ["the track for pit road", { OnPitRoad: true }],
  ])("leaving %s before an incident settled says so unannounced, once, and starts afresh", (_name, left) => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack);
    d.count(5_000, 3, IncidentFlags.RepCollisionWithCar);
    d.tick(5_500, left);
    d.tick(5_600, left);
    d.score(8_000, 2, IncidentFlags.RepCollisionWithWorld);

    expect(d.unannounced()).toEqual([{ points: 4, replaces: 1 }]);
    expect(d.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 2, replaces: null },
    ]);
  });

  it("a count that drops while an incident settles changes neither its value nor what it replaces", () => {
    const announced = drive();

    announced.score(2_000, 1, IncidentFlags.RepOffTrack);
    announced.count(5_000, 3, IncidentFlags.RepCollisionWithCar);
    announced.resetCount(5_200);
    announced.tick(5_000 + INCIDENT_BURST_QUIET_MS, {});
    // The chain ended with the drop: the next is measured afresh.
    announced.score(8_000, 1, IncidentFlags.RepOffTrack);

    expect(announced.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 4, replaces: 1 },
      { points: 1, replaces: null },
    ]);

    const left = drive();

    left.count(2_000, 4, IncidentFlags.RepCollisionWithCar);
    left.resetCount(2_200);
    left.tick(2_500, { IsOnTrack: false });

    expect(left.unannounced()).toEqual([{ points: 4, replaces: null }]);
  });

  it("values an unannounced heavy car contact as the track does: 2x on dirt", () => {
    const d = drive();

    d.count(2_000, 2, IncidentFlags.RepCollisionWithCar, true);
    d.tick(2_500, { IsOnTrack: false });

    expect(d.unannounced()).toEqual([{ points: 2, replaces: null }]);
  });

  it("leaving with nothing pending, or a burst whose type the sim never said, says nothing", () => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack);
    d.tick(5_000, { IsOnTrack: false });
    d.count(6_000, 1, IncidentFlags.RepNoReport);
    d.tick(6_500, { IsOnTrack: false });

    expect(d.unannounced()).toEqual([]);
  });

  it("goes by what was announced, not by how the count moved: +3 announced as 2x, then +1 to 4x", () => {
    const d = drive();

    d.score(2_000, 3, IncidentFlags.RepCollisionWithWorld);
    d.score(5_000, 1, IncidentFlags.RepCollisionWithCar);

    expect(d.announced()).toEqual([
      { points: 2, replaces: null },
      { points: 4, replaces: 2 },
    ]);
  });

  it("calls an equal or lower value a new incident: the sim scored it on its own", () => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack);
    d.score(7_000, 1, IncidentFlags.RepOffTrack);
    d.score(12_000, 3, IncidentFlags.RepCollisionWithCar);
    d.score(17_000, 1, IncidentFlags.RepOffTrack);

    expect(d.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 1, replaces: null },
      { points: 4, replaces: 1 },
      { points: 1, replaces: null },
    ]);
  });

  it("forgets the announced value when the sequence gap ends the chain", () => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack);
    d.score(2_000 + INCIDENT_SEQUENCE_GAP_MS + 1, 4, IncidentFlags.RepCollisionWithCar);

    expect(d.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 4, replaces: null },
    ]);
  });

  it.each([
    ["the pit road", (d: ReturnType<typeof drive>) => d.tick(4_000, { OnPitRoad: true })],
    ["leaving the track", (d: ReturnType<typeof drive>) => d.tick(4_000, { IsOnTrack: false })],
    ["a count that went down", (d: ReturnType<typeof drive>) => d.resetCount(4_000)],
  ])("forgets the announced value at %s", (_name, between) => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack);
    between(d);
    d.score(5_000, 4, IncidentFlags.RepCollisionWithCar);

    expect(d.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 4, replaces: null },
    ]);
  });

  it("follows a dirt car contact, worth 2, the same way", () => {
    const d = drive();

    d.score(2_000, 1, IncidentFlags.RepOffTrack, true);
    d.score(5_000, 1, IncidentFlags.RepCollisionWithCar, true);

    expect(d.announced()).toEqual([
      { points: 1, replaces: null },
      { points: 2, replaces: 1 },
    ]);
  });
});
