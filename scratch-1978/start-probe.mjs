// Throwaway for #1978: what the state, the flags and the cars do around the green. Reads files, prints, writes nothing.
import { createReadStream } from "node:fs";
import { basename } from "node:path";
import { createInterface } from "node:readline";

const FLAGS = {
  1: "checkered",
  4: "green",
  8: "yellow",
  0x100: "yellowWaving",
  0x200: "oneToGreen",
  0x400: "greenHeld",
  0x4000: "caution",
  0x8000: "cautionWaving",
  0x10000000: "startHidden",
  0x20000000: "startReady",
  0x40000000: "startSet",
  0x80000000: "startGo",
};
const names = (f) =>
  typeof f !== "number"
    ? "?"
    : Object.entries(FLAGS)
        .filter(([b]) => (f >>> 0) & Number(b))
        .map(([, n]) => n)
        .join("+") || "none";

async function* ticks(path) {
  for await (const line of createInterface({ input: createReadStream(path), crlfDelay: Infinity })) {
    if (!line.includes('"tick"')) continue;
    try {
      const r = JSON.parse(line);
      if (r.type === "tick" && typeof r.sessionTime === "number") yield r;
    } catch {
      continue;
    }
  }
}

for (const spec of process.argv.slice(2)) {
  const [main, side] = spec.split("+");
  console.log(`\n=== ${basename(spec)}`);
  const under = side ? ticks(side) : null;
  let next = under ? (await under.next()).value : undefined;
  let low = {};
  let key = "";
  let prev = null; // positions half a second ago
  let greenAt = null;
  let lines = 0;
  let keys = 0;
  for await (const r of ticks(main)) {
    while (next && next.ts <= r.ts) {
      low = next.values;
      next = (await under.next()).value;
    }
    const v = { ...low, ...r.values };
    const t = r.sessionTime;
    const now = `state ${v.SessionState} replay ${v.IsReplayPlaying} flags ${names(v.SessionFlags)}`;
    if (now !== key && keys < 60) {
      keys++;
      console.log(`${t.toFixed(2)} ${now}`);
    }
    if (v.SessionState === 4 && !key.startsWith("state 4") && key !== "") greenAt = t;
    key = now;
    const pcts = v.CarIdxLapDistPct;
    if (!Array.isArray(pcts)) continue;
    if (prev && t < prev.t) prev = null;
    if (prev && t - prev.t < 0.5) continue;
    if (
      prev &&
      (v.SessionState <= 3 || (greenAt !== null && t - greenAt < 20)) &&
      lines < 90 &&
      (greenAt !== null || t % 5 < 0.6)
    ) {
      let moving = 0;
      let known = 0;
      pcts.forEach((p, i) => {
        if (p >= 0 && prev.pcts[i] >= 0 && i > 0) {
          known++;
          const d = Math.abs(p - prev.pcts[i]);
          if (Math.min(d, 1 - d) > 0.0002) moving++;
        }
      });
      lines++;
      console.log(
        `  ${t.toFixed(2)} (dt ${(t - prev.t).toFixed(2)}) state ${v.SessionState} player ${typeof v.Speed === "number" ? (v.Speed * 3.6).toFixed(0) : "?"} km/h, moving ${moving} of ${known} others; remain ${typeof v.SessionTimeRemain === "number" ? v.SessionTimeRemain.toFixed(1) : "?"}`,
      );
    }
    prev = { t, pcts };
  }
}
