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
