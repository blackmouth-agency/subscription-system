// #68: piezas puras de los scripts del ensayo con D1 remota. Corre con
// `node --test` (npm run test:scripts); no toca Cloudflare.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ENSAYO_DB,
  ensayoConfig,
  missingEnv,
  runsMarkdown,
  stopReasons,
  summarizeRun,
  assertEnsayoDatabase,
} from "./ensayo-lib.ts";

const id = "11111111-2222-4333-8444-555555555555";

describe("credenciales", () => {
  it("lista las variables que faltan o están vacías", () => {
    assert.deepEqual(missingEnv({
      CLOUDFLARE_ACCOUNT_ID: "a",
      CLOUDFLARE_API_TOKEN: "",
    }), ["CLOUDFLARE_API_TOKEN", "D1_DATABASE_ID"]);
  });
});

describe("configuración de wrangler del ensayo", () => {
  it("apunta solo a economia-d1-ensayo, remota y sin publicar", () => {
    assert.deepEqual(ensayoConfig(id, "2026-12-01"), {
      name: ENSAYO_DB,
      main: "src/index.ts",
      compatibility_date: "2026-12-01",
      workers_dev: false,
      preview_urls: false,
      d1_databases: [{
        binding: "DB",
        database_name: "economia-d1-ensayo",
        database_id: id,
        migrations_dir: "migrations",
        remote: true,
      }],
    });
  });

  it("rechaza un id que no es uuid", () => {
    assert.throws(() => ensayoConfig("prod; drop", "2026-12-01"), /uuid/);
  });
});

describe("base de datos", () => {
  it("acepta solo la base del ensayo con el id esperado", () => {
    assertEnsayoDatabase({ name: ENSAYO_DB, uuid: id }, id);
    assert.throws(
      () => assertEnsayoDatabase({ name: "economia", uuid: id }, id),
      /economia-d1-ensayo/,
    );
    assert.throws(
      () => assertEnsayoDatabase({ name: ENSAYO_DB, uuid: "otro" }, id),
      /D1_DATABASE_ID/,
    );
  });
});

const d1 = (rowsWritten: number, regions = ["ENAM"], attempts = 1) => ({
  calls: 3,
  rows_read: 9,
  rows_written: rowsWritten,
  served_by_region: regions,
  max_total_attempts: attempts,
});

const report = {
  success: true,
  testResults: [{
    assertionResults: [
      { title: "a", status: "passed", meta: { d1: d1(10) } },
      { title: "b", status: "passed", meta: { d1: d1(20, ["WEUR"], 2) } },
    ],
  }],
};

describe("resumen de una corrida", () => {
  it("suma el meta de D1 de todas las pruebas", () => {
    assert.deepEqual(summarizeRun(report), {
      success: true,
      failed: [],
      tests: 2,
      rows_read: 18,
      rows_written: 30,
      served_by_region: ["ENAM", "WEUR"],
      max_total_attempts: 2,
    });
  });

  it("lista las pruebas que fallaron", () => {
    const failed = {
      success: false,
      testResults: [{
        assertionResults: [{ title: "a", status: "failed", meta: {} }],
      }],
    };
    assert.deepEqual(summarizeRun(failed).failed, ["a"]);
  });
});

describe("parada", () => {
  const ok = summarizeRun(report);

  it("sigue si todo pasa, sin fallos de estado y bajo el tope", () => {
    assert.deepEqual(stopReasons({ run: ok, violations: [], written: 30 }),
      []);
  });

  it("para ante pruebas fallidas, duplicados o estado parcial", () => {
    const reasons = stopReasons({
      run: { ...ok, success: false, failed: ["a"] },
      violations: [
        { kind: "duplicate_payment", ref: "c1" },
        { kind: "missing_split", ref: "c2 p2" },
      ],
      written: 30,
    });
    assert.deepEqual(reasons, [
      "pruebas fallidas: a",
      "estado: duplicate_payment c1",
      "estado: missing_split c2 p2",
    ]);
  });

  it("para si se pasa del tope de filas escritas", () => {
    assert.deepEqual(stopReasons({ run: ok, violations: [], written: 50_001 }),
      ["tope de filas escritas superado: 50001 > 50000"]);
  });
});

describe("tabla de resultados", () => {
  it("una fila por corrida con el meta de D1", () => {
    const run = summarizeRun(report);
    assert.equal(runsMarkdown([run, run]), [
      "| Corrida | Pruebas | Resultado | rows_read | rows_written |"
        + " served_by_region | total_attempts máx. |",
      "|---|---|---|---|---|---|---|",
      "| 1 | 2 | pasa | 18 | 30 | ENAM, WEUR | 2 |",
      "| 2 | 2 | pasa | 18 | 30 | ENAM, WEUR | 2 |",
    ].join("\n"));
  });
});
