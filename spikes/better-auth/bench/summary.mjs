// Resume `wrangler tail --format json` (un objeto JSON por evento, a veces
// con saltos de línea) por ruta de auth: CPU p50/p90/máx y resultados.
// Uso: node bench/summary.mjs tail.jsonl
import { readFileSync } from "node:fs";

const raw = readFileSync(process.argv[2], "utf8");
const events = [];
let depth = 0;
let start = -1;
let inString = false;
for (let i = 0; i < raw.length; i++) {
  const ch = raw[i];
  if (inString) {
    if (ch === "\\") i++;
    else if (ch === '"') inString = false;
  } else if (ch === '"') inString = true;
  else if (ch === "{" && depth++ === 0) start = i;
  else if (ch === "}" && --depth === 0) {
    events.push(JSON.parse(raw.slice(start, i + 1)));
  }
}

const byPath = {};
for (const e of events) {
  const url = e.event?.request?.url;
  if (!url || typeof e.cpuTime !== "number") continue;
  const path = new URL(url).pathname;
  (byPath[path] ??= { cpu: [], outcomes: {} }).cpu.push(e.cpuTime);
  byPath[path].outcomes[e.outcome] = (byPath[path].outcomes[e.outcome] ?? 0)
    + 1;
}
for (const [path, { cpu, outcomes }] of Object.entries(byPath)) {
  cpu.sort((a, b) => a - b);
  const at = (q) => cpu[Math.min(cpu.length - 1, Math.floor(q * cpu.length))];
  console.log(JSON.stringify({ path, n: cpu.length, p50: at(0.5),
    p90: at(0.9), max: cpu.at(-1), outcomes }));
}
