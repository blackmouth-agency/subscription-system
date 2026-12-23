import type { D1Migration } from "cloudflare:test";

// Bindings que solo existen en las pruebas (vitest.config.ts).
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
      WOMPI_EVENTS_SECRET: string;
      LAZEFORE_EVENTS_URL: string;
      LAZEFORE_EVENTS_SECRET: string;
    }
  }
}
