import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Por defecto, D1 local (Miniflare). Con `D1_ENSAYO=1` (solo desde
// scripts/ensayo.ts) el binding DB va a la base remota del ensayo (#68):
// el Worker sigue local, las migraciones las aplica wrangler antes y los
// tiempos crecen por la red.
const ensayo = process.env.D1_ENSAYO === "1";
const ensayoConfig = "./wrangler.ensayo.jsonc";
if (ensayo && !existsSync(ensayoConfig)) {
  throw new Error(`Falta ${ensayoConfig}: se genera con npm run ensayo`);
}

// El secreto de eventos es solo de prueba: firma los eventos simulados.
// `zod` se resuelve aquí también para los módulos reutilizados de
// supabase/functions, que en Deno lo toman del import map.
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: ensayo ? ensayoConfig : "./wrangler.jsonc" },
      remoteBindings: ensayo,
      miniflare: {
        bindings: {
          WOMPI_EVENTS_SECRET: "test_events_simulado",
          TEST_MIGRATIONS: ensayo
            ? []
            : await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  resolve: {
    alias: {
      zod: fileURLToPath(new URL("./node_modules/zod", import.meta.url)),
    },
  },
  test: {
    setupFiles: ["./test/apply-migrations.ts", "./test/record-d1-meta.ts"],
    // scripts/*.test.ts corre en Node (node --test), no en workerd.
    include: ["test/**/*.test.ts"],
    // En el ensayo solo la suite de #60: las pruebas de la verificación
    // dejan estado parcial a propósito.
    ...(ensayo && {
      include: ["test/wompi-events.test.ts"],
      testTimeout: 30_000,
      hookTimeout: 30_000,
    }),
  },
}));
