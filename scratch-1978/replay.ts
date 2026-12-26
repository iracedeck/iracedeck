// Throwaway for #1978: runs diffIncidentAhead over telemetry-watch recordings. Not for master.
import { Flags, hasFlag, isPostRace, isPreGreen, type TelemetryData } from "@iracedeck/iracing-sdk";
import { createReadStream, statSync } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";

import { diffIncidentAhead } from "../packages/sim-events-iracing/src/diff/incident-ahead.js";
import {
  trafficCarSpeedMps,
  updateTrafficReferenceCurves,
} from "../packages/sim-events-iracing/src/diff/traffic-arrival.js";
import { createIncidentAheadState, createTrafficArrivalState } from "../packages/sim-events-iracing/src/state.js";

type Tick = { sessionTick: number | null; sessionTime: number; values: Record<string, unknown> };

const paceArg = process.argv.find((a) => a.startsWith("--pace="));
const pace = paceArg ? Number(paceArg.slice(7)) : null;
const silent = { trace() {}, debug() {}, info() {}, warn() {}, error() {} } as never;
const kmh = (mps: number | null | undefined): string => (mps == null ? "-" : (mps * 3.6).toFixed(0));

async function* ticksOf(path: string): AsyncGenerator<Tick> {
  let last: number | null = null;

  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!line.includes('"tick"')) continue;

    let record: Tick & { type: string };

    try {
      record = JSON.parse(line);
    } catch {
      continue; // A line cut short at the end of the file.
    }

    if (record.type !== "tick" || typeof record.sessionTime !== "number") continue;

    if (record.sessionTick !== null && record.sessionTick === last) continue;

    last = record.sessionTick;
    yield record;
  }
}

/** The recording's ticks; with a second file, its latest values at or before each tick are laid under the first's. */
async function* joined(paths: string[]): AsyncGenerator<Tick> {
  const [main, side] = paths;
  const others = side === undefined ? null : ticksOf(side)[Symbol.asyncIterator]();
  let next = others ? (await others.next()).value : undefined;
  let under: Record<string, unknown> = {};

  for await (const tick of ticksOf(main!)) {
    while (others && next && (next.ts ?? 0) <= ((tick as { ts?: number }).ts ?? 0)) {
      under = next.values;
      next = (await others.next()).value;
    }

    yield { ...tick, values: { ...under, ...tick.values } };
  }
}

async function run(spec: string, freeze: { car: number; at: number; seconds: number } | null): Promise<void> {
  const paths = spec.split("+");

  console.log(
    `\n=== ${paths.map((p) => basename(p)).join(" + ")} (${paths.map((p) => (statSync(p).size / 1e6).toFixed(0)).join(" + ")} MB)`,
  );

  // The track's length, from the player's speed and progress.
  let metres = 0;
  let laps = 0;
  let before: { t: number; pct: number } | null = null;
  let fields = "";

  for await (const { sessionTime: t, values: v } of joined(paths)) {
    fields ||= Object.keys(v).join(",");

    const pct = (v.LapDistPct ?? (v.CarIdxLapDistPct as number[])?.[0]) as number;
    const step = before ? pct - before.pct : 0;
    const dt = before ? t - before.t : 0;

    if (v.IsReplayPlaying !== true && dt > 0 && dt < 0.5 && step > 0 && step < 0.02 && (v.Speed as number) > 15) {
      metres += (v.Speed as number) * dt;
      laps += step;
    }

    before = { t, pct };
  }

  const trackM = metres / laps;

  console.log(`fields: ${fields}`);
  console.log(`track length from the player's speed: ${trackM.toFixed(0)} m over ${laps.toFixed(1)} laps`);

  if (!(trackM > 500)) return console.log("no usable length, skipped");

  const motion = createTrafficArrivalState();
  const states = new Map<number, ReturnType<typeof createIncidentAheadState>>();
  const found = new Map<
    string,
    { car: number; since: number; at: number; pct: number; seenBy: string[]; reported?: boolean }
  >();
  const slowNow = new Map<number, { from: number; min: number; pct: number; surfaces: Set<number>; under30: number }>();
  const slow: Array<{
    car: number;
    from: number;
    to: number;
    min: number;
    pct: number;
    surfaces: Set<number>;
    under30: number;
  }> = [];
  const trace: Array<{ t: number; speed: (number | null)[]; surface: number[] }> = [];
  const phases = new Map<string, number>();
  let ticks = 0;
  let racingTicks = 0;
  let greenAt: number | null = null;
  let lastT: number | null = null;
  let frozenPct: number | null = null;
  let playerEvents = 0;

  const close = (car: number, to: number): void => {
    const s = slowNow.get(car);

    if (s) slow.push({ car, to, ...s });

    slowNow.delete(car);
  };

  for await (const { sessionTime: t, values: v } of joined(paths)) {
    if (v.IsReplayPlaying === true || !Array.isArray(v.CarIdxLapDistPct) || !Array.isArray(v.CarIdxTrackSurface))
      continue;

    ticks++;

    const pcts = [...(v.CarIdxLapDistPct as number[])];

    if (freeze && t >= freeze.at && t < freeze.at + freeze.seconds) {
      frozenPct ??= pcts[freeze.car]!;
      pcts[freeze.car] = frozenPct;
    }

    // The speeds need the array to be there, not what it holds; a recording may lack it.
    const estTimes = Array.isArray(v.CarIdxEstTime) ? v.CarIdxEstTime : pcts.map(() => 0);
    const tel = {
      ...v,
      SessionTime: t,
      CarIdxLapDistPct: pcts,
      CarIdxEstTime: estTimes,
      IsOnTrack: true,
    } as unknown as TelemetryData;
    const surfaces = v.CarIdxTrackSurface as number[];
    const caution = hasFlag(tel.SessionFlags, Flags.Caution) || hasFlag(tel.SessionFlags, Flags.CautionWaving);
    const racing = !isPreGreen(tel) && !isPostRace(tel) && !caution;

    if (lastT !== null && (t < lastT || t - lastT > 2))
      console.log(`clock jump ${lastT.toFixed(1)} -> ${t.toFixed(1)}`);

    lastT = t;

    const phase = `state ${tel.SessionState}${caution ? " caution" : ""}`;

    phases.set(phase, (phases.get(phase) ?? 0) + 1);

    if (!racing) greenAt = null;
    else greenAt ??= t;

    updateTrafficReferenceCurves(motion, tel, null, trackM);

    const cars = surfaces.map((s, i) => (s >= 0 ? i : -1)).filter((i) => i >= 0);
    const speeds = surfaces.map((_, i) => trafficCarSpeedMps(motion, i, t, trackM));

    if (racing) racingTicks++;

    {
      // Every car in turn as the player.
      for (const me of cars) {
        if (!states.has(me)) states.set(me, createIncidentAheadState());

        const state = states.get(me)!;

        diffIncidentAhead(
          state,
          motion,
          { ...tel, Speed: me === 0 && typeof v.Speed === "number" ? v.Speed : (speeds[me] ?? 50) } as TelemetryData,
          {
            othersOnTheRoad: true,
            underCaution: caution,
            playerCarIdx: me,
            playerInPits:
              surfaces[me] === 1 || (surfaces[me] === 2 && (v.CarIdxOnPitRoad as boolean[])?.[me] !== false),
            paceCarIdx: pace,
            roster: { spectators: new Set(), paceCars: new Set(), userIds: new Map() },
            trackLengthMeters: trackM,
            cornerMarkers: null,
          },
          ({ data }) => {
            const car = state.slow[data.carIdx]!;
            const key = `${data.carIdx}@${car.since.toFixed(1)}`;
            const entry = found.get(key) ?? { car: data.carIdx, since: car.since, at: t, pct: car.pct, seenBy: [] };

            entry.seenBy.push(
              `${me}:${(t - car.since).toFixed(1)}s/${data.distanceMeters}m/x${data.carCount}/${data.trigger}`,
            );
            found.set(key, entry);

            if (me === 0) playerEvents++;
          },
          silent,
        );
      }
    }

    // Every slow stretch on the circuit once the start is over, detected or not.
    surfaces.forEach((surface, i) => {
      const speed = speeds[i];
      const on = (surface === 0 || surface === 3) && racing && greenAt !== null && t - greenAt > 5;

      if (!on || speed == null || speed >= 60 / 3.6) return close(i, t);

      const s = slowNow.get(i) ?? { from: t, min: speed, pct: pcts[i]!, surfaces: new Set<number>(), under30: 0 };

      if (speed < s.min) Object.assign(s, { min: speed, pct: pcts[i]! });

      if (speed < 30 / 3.6 && trace.length) s.under30 += Math.min(0.1, t - ((s as { last?: number }).last ?? t));

      (s as { last?: number }).last = t;
      s.surfaces.add(surface);
      slowNow.set(i, s);
    });

    // Who was told, and why the others were not, a second after each first publication.
    for (const d of found.values()) {
      if (d.reported || t < d.at + 1) continue;

      d.reported = true;
      console.log(
        `one second after car ${d.car}'s publication at ${d.at.toFixed(1)}; each player as idx:distance/surface/CarIdxOnPitRoad/km/h/used:`,
      );
      console.log(
        `  ${cars
          .map((me) => {
            const away = Math.round(((((d.pct - pcts[me]!) % 1) + 1) % 1) * trackM);
            const flag = (v.CarIdxOnPitRoad as boolean[] | undefined)?.[me];

            return `${me}:${away}/${surfaces[me]}/${flag === undefined ? "?" : flag ? "T" : "F"}/${kmh(speeds[me])}/${states.get(me)?.used[d.car] ? "told" : "-"}`;
          })
          .join(" ")}`,
      );
    }

    if (trace.length === 0 || t - trace.at(-1)!.t >= 1 || t < trace.at(-1)!.t)
      trace.push({ t, speed: speeds, surface: surfaces });
  }

  for (const car of [...slowNow.keys()]) close(car, lastT ?? 0);

  console.log(`live ticks ${ticks}, racing ${racingTicks}; ${[...phases].map(([p, n]) => `${p}: ${n}`).join(", ")}`);
  console.log(
    `DETECTIONS with every car in turn as the player: ${found.size}; with car 0, the real player: ${playerEvents}`,
  );

  for (const d of [...found.values()].sort((a, b) => a.at - b.at).slice(0, 25)) {
    console.log(
      `- car ${d.car} slow from ${d.since.toFixed(1)}, first published ${d.at.toFixed(1)}, lap fraction ${d.pct.toFixed(4)}, ${d.seenBy.length} players: ${d.seenBy.slice(0, 5).join(" ")}`,
    );
    console.log(
      `  km/h/surface each second: ${trace
        .filter(({ t }) => t >= d.since - 8 && t <= d.since + 20)
        .map(({ speed, surface }) => `${kmh(speed[d.car])}/${surface[d.car]}`)
        .join(" ")}`,
    );
  }

  const near = slow.sort((a, b) => a.min - b.min);

  console.log(
    `slow stretches (under 60 km/h on the circuit, over 5 s after the green): ${near.length}; the 40 slowest:`,
  );

  for (const s of near.slice(0, 40)) {
    console.log(
      `- car ${s.car} ${s.from.toFixed(1)}-${s.to.toFixed(1)} min ${kmh(s.min)} km/h, ${s.under30.toFixed(1)} s under 30, at ${s.pct.toFixed(4)}, surfaces ${[...s.surfaces]}`,
    );
  }
}

const args = process.argv.slice(2);
const frozen = args
  .find((a) => a.startsWith("--freeze="))
  ?.slice(9)
  .split(",")
  .map(Number);

for (const spec of args.filter((a) => !a.startsWith("--"))) {
  try {
    await run(spec, frozen ? { car: frozen[0]!, at: frozen[1]!, seconds: frozen[2]! } : null);
  } catch (error) {
    console.log(`FAILED on ${spec}: ${(error as Error).stack}`);
  }
}
