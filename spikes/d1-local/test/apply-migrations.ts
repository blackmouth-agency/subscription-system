import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Aplica las migraciones a la D1 local antes de cada archivo de prueba. En
// el ensayo con D1 remota la lista va vacía: las aplica scripts/ensayo.ts.
if (env.TEST_MIGRATIONS.length > 0) {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
}
