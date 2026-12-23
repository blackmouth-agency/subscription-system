import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Las pruebas corren en workerd con D1 local (Miniflare). Secreto y URL
// solo de prueba; los correos no salen: cada prueba pasa su propio `EMAIL`
// (test/helpers.ts).
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "secreto-de-prueba-de-32-caracteres!!",
          BETTER_AUTH_URL: "http://localhost",
          // Wompi simulado (test/wompi.ts): un host que no existe, así
          // nada llega al real.
          WOMPI_API_URL: "https://wompi.invalid/v1",
          WOMPI_PRIVATE_KEY: "prv_test_simulado",
          WOMPI_EVENTS_SECRET: "test_events_simulado",
          // Lazefore simulado (test/lazefore.ts), igual que Wompi.
          LAZEFORE_EVENTS_URL:
            "https://lazefore.invalid/api/payments/events",
          LAZEFORE_EVENTS_SECRET: "secreto_de_lazefore_simulado",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  // scripts/ corre en Node (`node --test`), no en workerd.
  test: {
    include: ["test/**/*.test.ts"],
    setupFiles: ["./test/apply-migrations.ts"],
  },
}));
