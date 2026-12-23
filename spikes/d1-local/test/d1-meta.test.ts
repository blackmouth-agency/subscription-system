// #68: el `meta` de cada llamada a D1 se registra para medir filas leídas y
// escritas, región y reintentos, en local y contra la D1 del ensayo.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { recordD1Meta, summarizeMeta } from "./d1-meta.ts";

describe("meta de D1", () => {
  it("resume filas, regiones y reintentos de varias llamadas", () => {
    expect(summarizeMeta([
      { rows_read: 2, rows_written: 3, served_by_region: "WEUR",
        total_attempts: 1 },
      { rows_read: 5, rows_written: 0, served_by_region: "ENAM",
        total_attempts: 2 },
      { rows_read: 1, rows_written: 1, served_by_region: "WEUR" },
      { rows_read: 0, rows_written: 0 },
    ])).toEqual({
      calls: 4,
      rows_read: 8,
      rows_written: 4,
      served_by_region: ["ENAM", "WEUR"],
      max_total_attempts: 2,
    });
  });

  it("registra el meta de `run`, `all` y `batch` hasta restaurar", async () => {
    const db = env.DB;
    const id = crypto.randomUUID();
    const recorder = recordD1Meta(db);
    try {
      await db.prepare("insert into partners (id, name) values (?, ?)")
        .bind(id, "Socio meta").run();
      await db.prepare("select * from partners where id = ?").bind(id).all();
      await db.batch([
        db.prepare("select 1"),
        db.prepare("select 2"),
      ]);
    } finally {
      recorder.restore();
    }
    await db.prepare("select 3").run();

    expect(recorder.metas).toHaveLength(4);
    expect(recorder.metas[0].rows_written).toBeGreaterThan(0);
    expect(summarizeMeta(recorder.metas).rows_read).toBeGreaterThan(0);
  });
});
