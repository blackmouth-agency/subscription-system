// Fase A del ensayo (#68): Worker local, D1 remota `economia-d1-ensayo`.
// Aplica las migraciones solo a esa base, corre la suite de #60 5 veces y
// tras cada corrida verifica el estado persistido; para ante pruebas
// fallidas, duplicados, estado parcial, triggers vivos o el tope de uso.
// Credenciales solo por entorno, vía Infisical (ver README.md):
//   npx -y @infisical/cli run --projectId <id> --env ensayo -- npm run ensayo
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  ENSAYO_DB,
  type RunSummary,
  runsMarkdown,
  stopReasons,
  summarizeRun,
  type VitestReport,
  type Violation,
} from "./ensayo-lib.ts";
import { STATE_CHECK_SQL, STATE_COUNTS_SQL } from "./state-check.ts";
import {
  bin,
  databaseInfo,
  prepareEnsayo,
  wrangler,
} from "./wrangler-ensayo.ts";

const RUNS = 5;
const OUT = "ensayo";

function query<T>(sql: string): T[] {
  const [result] = wrangler(
    ["d1", "execute", ENSAYO_DB, "--remote", "--json", "--command", sql],
    true,
  );
  return result.results;
}

function vitest(run: number): RunSummary {
  const file = `${OUT}/run-${run}.json`;
  rmSync(file, { force: true });
  try {
    execFileSync(bin("vitest"), ["run", "--reporter=default",
      "--reporter=json", `--outputFile=${file}`], {
      stdio: "inherit",
      env: { ...process.env, D1_ENSAYO: "1" },
    });
  } catch {
    // El reporte JSON registra el fallo; se decide en stopReasons.
  }
  const report = JSON.parse(readFileSync(file, "utf8")) as VitestReport;
  return summarizeRun(report);
}

function main() {
  mkdirSync(OUT, { recursive: true });
  prepareEnsayo();
  wrangler(["d1", "migrations", "apply", ENSAYO_DB, "--remote"]);

  const runs: RunSummary[] = [];
  let written = 0;
  let reasons: string[] = [];
  let violations: Violation[] = [];
  for (let i = 1; i <= RUNS && reasons.length === 0; i++) {
    console.log(`\n== Corrida ${i} de ${RUNS} ==`);
    const run = vitest(i);
    runs.push(run);
    written += run.rows_written;
    violations = query<Violation>(STATE_CHECK_SQL);
    reasons = stopReasons({ run, violations, written });
  }
  const [counts] = query<Record<string, number>>(STATE_COUNTS_SQL);
  const usage = databaseInfo();

  const report = [
    `# Fase A: ${new Date().toISOString()}`,
    "",
    reasons.length === 0
      ? `Resultado: ${runs.length} corridas sin fallos.`
      : `**PARADO** en la corrida ${runs.length}:\n\n`
        + reasons.map((r) => `- ${r}`).join("\n"),
    "",
    runsMarkdown(runs),
    "",
    "Estado persistido al final:",
    "",
    "```json",
    JSON.stringify({ counts, violations }, null, 2),
    "```",
    "",
    "`wrangler d1 info` (últimas 24 h; incluye migraciones y verificación):",
    "",
    "```json",
    JSON.stringify({
      rows_read_24h: usage.rows_read_24h,
      rows_written_24h: usage.rows_written_24h,
      read_queries_24h: usage.read_queries_24h,
      write_queries_24h: usage.write_queries_24h,
      database_size: usage.database_size,
    }, null, 2),
    "```",
    "",
  ].join("\n");
  writeFileSync(`${OUT}/resultados.md`, report);
  console.log(`\n${report}\nGuardado en ${OUT}/resultados.md`);
  if (reasons.length > 0) process.exit(1);
}

main();
