import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// El secreto de eventos es solo de prueba: firma los eventos simulados.
// `zod` se resuelve aquí también para los módulos reutilizados de
// supabase/functions, que en Deno lo toman del import map.
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          WOMPI_EVENTS_SECRET: "test_events_simulado",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  resolve: {
    alias: {
      zod: fileURLToPath(new URL("./node_modules/zod", import.meta.url)),
    },
  },
  test: { setupFiles: [
      "./test/apply-migrations.ts",
      "./test/record-d1-meta.ts",
    ],
 },
}));
