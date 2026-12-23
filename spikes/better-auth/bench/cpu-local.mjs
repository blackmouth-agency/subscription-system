// Medición local de CPU de registro e inicio de sesión (#69).
//
// 1. scrypt de Better Auth (`@better-auth/utils/password`, el mismo
//    `node:crypto` que usa en workerd) medido en Node con
//    `process.cpuUsage()`.
// 2. Petición completa en workerd: `wrangler dev` local (D1 local, sin
//    cuenta) y CPU del proceso `workerd` leída de /proc antes y después de
//    N peticiones. Incluye D1 local (corre en el mismo proceso) y el resto
//    del runtime: es una cota superior de lo que costaría en Cloudflare.
//
// 3. `get-session` sin cookie, sin hash: el costo fijo de cada petición.
//
// Uso: node bench/cpu-local.mjs [n]   (solo Linux, por /proc)
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hashPassword, verifyPassword } from "@better-auth/utils/password";

const n = Number(process.argv[2] ?? 20);
const port = 8799;
const base = `http://127.0.0.1:${port}`;
const ticksPerMs = 100 / 1000; // CLK_TCK = 100 en Linux

// --- 1. scrypt en Node ---------------------------------------------------
async function cpuOf(fn) {
  const samples = [];
  for (let i = 0; i < n; i++) {
    const start = process.cpuUsage();
    await fn();
    const { user, system } = process.cpuUsage(start);
    samples.push((user + system) / 1000);
  }
  return stats(samples);
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1,
    Math.floor(q * sorted.length))];
  return { n: samples.length, p50: round(at(0.5)), p90: round(at(0.9)),
    max: round(sorted.at(-1)) };
}
const round = (x) => Math.round(x * 10) / 10;

const hash = await hashPassword("clave-larga-de-prueba-1");
const scrypt = {
  hash: await cpuOf(() => hashPassword("clave-larga-de-prueba-1")),
  verify: await cpuOf(() => verifyPassword(hash, "clave-larga-de-prueba-1")),
};

// --- 2. petición completa en workerd -------------------------------------
const persist = mkdtempSync(join(tmpdir(), "better-auth-bench-"));
const wrangler = (args, opts = {}) => execFileSync("npx",
  ["wrangler", ...args, "--persist-to", persist],
  { stdio: "pipe", env: { ...process.env, CI: "1",
    WRANGLER_SEND_METRICS: "false" }, ...opts });

wrangler(["d1", "migrations", "apply", "DB", "--local"]);
const dev = spawn("npx", ["wrangler", "dev", "--port", String(port),
  "--persist-to", persist,
  "--var", "BETTER_AUTH_SECRET:secreto-de-bench-de-32-caracteres!!",
  "--var", `BETTER_AUTH_URL:${base}`,
  "--var", "MAIL_FROM:no-responder@economia.test"],
  { stdio: "ignore", detached: true, env: { ...process.env,
    WRANGLER_SEND_METRICS: "false" } });

try {
  await waitFor(`${base}/api/auth/ok`);
  const run = `l${Date.now()}`;
  const load = (phase, count, tag = run) => execFileSync("node",
    ["bench/load.mjs", base, phase, tag, String(count)]).toString().trim();

  load("sign-up", 3, `warm${run}`); // calienta el isolate
  const signUp = await measure(() => load("sign-up", n));
  wrangler(["d1", "execute", "DB", "--local", "--command",
    `update "user" set "emailVerified" = 1 where email like 'bench-${run}-%'`]);
  const signIn = await measure(() => load("sign-in", n));
  // Sin hash: lo que cuesta montar Better Auth y leer la sesión de D1.
  const getSession = await measure(() => execFileSync("node", ["-e", `
    for (let i = 0; i < ${n}; i++) {
      await (await fetch("${base}/api/auth/get-session")).arrayBuffer();
    }
    console.log("{}");`]).toString());
  console.log(JSON.stringify({ n, scryptNodeMs: scrypt,
    workerdMsPerRequest: { signUp, signIn, getSession } }, null, 2));
} finally {
  process.kill(-dev.pid, "SIGTERM");
  rmSync(persist, { recursive: true, force: true });
}

async function measure(fn) {
  const before = workerdTicks();
  const result = fn();
  const ms = (workerdTicks() - before) / ticksPerMs;
  return { cpuMsPerRequest: round(ms / n), load: JSON.parse(result) };
}

// CPU (user + system) de todos los procesos `workerd` hijos de esta corrida.
function workerdTicks() {
  let total = 0;
  for (const pid of descendants(dev.pid)) {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (!stat.includes("(workerd)")) continue;
    total += Number(fields[11]) + Number(fields[12]);
  }
  return total;
}

function descendants(root) {
  const children = new Map();
  for (const pid of readdirSync("/proc").filter((d) => /^\d+$/.test(d))) {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
      const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
      children.set(ppid, [...(children.get(ppid) ?? []), Number(pid)]);
    } catch { /* terminó */ }
  }
  const out = [];
  const queue = [root];
  while (queue.length) {
    const pid = queue.pop();
    out.push(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return out;
}

async function waitFor(url) {
  for (let i = 0; i < 120; i++) {
    try {
      if ((await fetch(url)).ok) return;
    } catch { /* aún no escucha */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`wrangler dev no respondió en ${url}`);
}
