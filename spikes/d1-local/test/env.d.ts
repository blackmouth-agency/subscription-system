import type { D1Migration } from "cloudflare:test";
import type { D1MetaSummary } from "./d1-meta.ts";

// Bindings que solo existen en las pruebas (vitest.config.ts).
declare global {
  namespace Cloudflare {
    interface Env {
      WOMPI_EVENTS_SECRET: string;
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}

declare module "vitest" {
  interface TaskMeta {
    d1?: D1MetaSummary;
  }
}
