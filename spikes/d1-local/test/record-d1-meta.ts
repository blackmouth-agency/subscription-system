import { env } from "cloudflare:workers";
import { afterEach, beforeEach } from "vitest";
import { recordD1Meta, summarizeMeta } from "./d1-meta.ts";

// Cada prueba deja en `task.meta.d1` el resumen del `meta` de sus llamadas
// a D1 (siembra incluida); el reporte JSON lo recoge (scripts/ensayo.ts).
let recorder: ReturnType<typeof recordD1Meta> | undefined;

beforeEach(() => {
  recorder = recordD1Meta(env.DB);
});

afterEach(({ task }) => {
  if (!recorder) return;
  recorder.restore();
  task.meta.d1 = summarizeMeta(recorder.metas);
  recorder = undefined;
});
