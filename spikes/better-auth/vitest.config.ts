import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Secreto y URL solo de prueba. Los correos no salen: las pruebas pasan su
// propio `EMAIL` que los guarda en memoria.
export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          BETTER_AUTH_SECRET: "secreto-de-prueba-de-32-caracteres!!",
          BETTER_AUTH_URL: "http://localhost",
          MAIL_FROM: "no-responder@economia.test",
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    }),
  ],
  test: { setupFiles: ["./test/apply-migrations.ts"] },
}));
