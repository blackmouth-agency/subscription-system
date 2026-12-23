import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";

// Aplica las migraciones a la D1 local antes de cada archivo de prueba.
await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
