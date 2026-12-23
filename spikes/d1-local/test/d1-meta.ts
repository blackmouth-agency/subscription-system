// Medición del `meta` de D1 (#68). Cada resultado de `run`, `all` y
// `batch` trae filas leídas y escritas, la región que lo sirvió y los
// intentos; `first` y `raw` no lo exponen.

export type D1MetaSample = {
  rows_read?: number;
  rows_written?: number;
  served_by_region?: string;
  total_attempts?: number;
};

export type D1MetaSummary = {
  calls: number;
  rows_read: number;
  rows_written: number;
  served_by_region: string[];
  max_total_attempts: number;
};

export function summarizeMeta(metas: D1MetaSample[]): D1MetaSummary {
  const regions = new Set<string>();
  let rowsRead = 0;
  let rowsWritten = 0;
  let attempts = 0;
  for (const meta of metas) {
    rowsRead += meta.rows_read ?? 0;
    rowsWritten += meta.rows_written ?? 0;
    if (meta.served_by_region) regions.add(meta.served_by_region);
    attempts = Math.max(attempts, meta.total_attempts ?? 0);
  }
  return {
    calls: metas.length,
    rows_read: rowsRead,
    rows_written: rowsWritten,
    served_by_region: [...regions].sort(),
    max_total_attempts: attempts,
  };
}

type Result = { meta?: D1MetaSample };

// Envuelve los prototipos de `db` y de sus sentencias, compartidos con el
// Worker en el mismo isolate, hasta llamar a `restore`.
export function recordD1Meta(db: D1Database) {
  const metas: D1MetaSample[] = [];
  const statement = Object.getPrototypeOf(db.prepare("select 1"));
  const entries = [
    [Object.getPrototypeOf(db), "batch"],
    [statement, "run"],
    [statement, "all"],
  ] as const;
  const restores = entries.map(([proto, name]) => {
    const original = proto[name] as (...args: unknown[]) => Promise<unknown>;
    proto[name] = async function (this: unknown, ...args: unknown[]) {
      const result = await original.apply(this, args);
      const results = (Array.isArray(result) ? result : [result]) as Result[];
      for (const r of results) metas.push({ ...r.meta });
      return result;
    };
    return () => (proto[name] = original);
  });
  return {
    metas,
    restore: () => restores.reverse().forEach((restore) => restore()),
  };
}
