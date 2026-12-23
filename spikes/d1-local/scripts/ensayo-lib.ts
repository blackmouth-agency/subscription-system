// Piezas puras del ensayo con D1 remota (#68): sin efectos ni red.

export const ENSAYO_DB = "economia-d1-ensayo";
export const REQUIRED_ENV = [
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "D1_DATABASE_ID",
] as const;
// Tope de uso del ensayo (docs/d1-remoto.md, «Límites y parada»).
export const MAX_ROWS_WRITTEN = 50_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function missingEnv(env: Record<string, string | undefined>) {
  return REQUIRED_ENV.filter((name) => !env[name]);
}

// Configuración de wrangler solo para el ensayo: el binding DB va a la base
// remota (Worker local), sin rutas ni URLs públicas.
export function ensayoConfig(databaseId: string, compatibilityDate: string) {
  if (!UUID.test(databaseId)) {
    throw new Error("D1_DATABASE_ID no es un uuid");
  }
  return {
    name: ENSAYO_DB,
    main: "src/index.ts",
    compatibility_date: compatibilityDate,
    workers_dev: false,
    preview_urls: false,
    d1_databases: [{
      binding: "DB",
      database_name: ENSAYO_DB,
      database_id: databaseId,
      migrations_dir: "migrations",
      remote: true,
    }],
  };
}

// `wrangler d1 info --json` debe describir la base del ensayo.
export function assertEnsayoDatabase(
  info: { name?: string; uuid?: string },
  databaseId: string,
) {
  if (info.name !== ENSAYO_DB) {
    throw new Error(`La base no es ${ENSAYO_DB}: ${info.name}`);
  }
  if (info.uuid !== databaseId) {
    throw new Error("El id de la base no coincide con D1_DATABASE_ID");
  }
}

type D1Summary = {
  calls: number;
  rows_read: number;
  rows_written: number;
  served_by_region: string[];
  max_total_attempts: number;
};

// Lo que importa del reporte JSON de vitest.
export type VitestReport = {
  success: boolean;
  testResults: {
    assertionResults: {
      title: string;
      status: string;
      meta?: { d1?: D1Summary };
    }[];
  }[];
};

export type RunSummary = ReturnType<typeof summarizeRun>;

export function summarizeRun(report: VitestReport) {
  const tests = report.testResults.flatMap((f) => f.assertionResults);
  const regions = new Set<string>();
  let rowsRead = 0;
  let rowsWritten = 0;
  let attempts = 0;
  for (const { meta } of tests) {
    const d1 = meta?.d1;
    if (!d1) continue;
    rowsRead += d1.rows_read;
    rowsWritten += d1.rows_written;
    d1.served_by_region.forEach((region) => regions.add(region));
    attempts = Math.max(attempts, d1.max_total_attempts);
  }
  return {
    success: report.success,
    failed: tests.filter((t) => t.status === "failed").map((t) => t.title),
    tests: tests.length,
    rows_read: rowsRead,
    rows_written: rowsWritten,
    served_by_region: [...regions].sort(),
    max_total_attempts: attempts,
  };
}

export type Violation = { kind: string; ref: string };

// Motivos para no seguir con otra corrida. Vacío: se puede seguir.
export function stopReasons({ run, violations, written }: {
  run: RunSummary;
  violations: Violation[];
  written: number;
}) {
  const reasons: string[] = [];
  if (!run.success) {
    reasons.push(`pruebas fallidas: ${run.failed.join(", ")}`);
  }
  for (const v of violations) reasons.push(`estado: ${v.kind} ${v.ref}`);
  if (written > MAX_ROWS_WRITTEN) {
    reasons.push(
      `tope de filas escritas superado: ${written} > ${MAX_ROWS_WRITTEN}`,
    );
  }
  return reasons;
}

export function runsMarkdown(runs: RunSummary[]) {
  return [
    "| Corrida | Pruebas | Resultado | rows_read | rows_written |"
      + " served_by_region | total_attempts máx. |",
    "|---|---|---|---|---|---|---|",
    ...runs.map((r, i) => `| ${i + 1} | ${r.tests} | `
      + `${r.success ? "pasa" : "falla"} | ${r.rows_read} | `
      + `${r.rows_written} | ${r.served_by_region.join(", ") || "—"} | `
      + `${r.max_total_attempts} |`),
  ].join("\n");
}
