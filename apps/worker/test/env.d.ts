import type { D1Migration } from "cloudflare:test";

// Bindings que solo existen en las pruebas (vitest.config.ts).
declare global {
  namespace Cloudflare {
    interface Env {
      TEST_MIGRATIONS: D1Migration[];
    }
  }
}
