import path from "node:path";
import { defineConfig } from "@playwright/test";

// El Worker sirve el portal compilado y la API en el mismo origen, como en
// producción, con D1 local propia en e2e/.wrangler (no toca la de `dev`).
export const baseURL = "http://localhost:8788";

export default defineConfig({
  testDir: "./tests",
  use: { baseURL },
  webServer: [
    // Wompi simulado (fake-wompi.ts): el Worker nunca llama al real.
    {
      command: "node fake-wompi.ts",
      cwd: __dirname,
      url: "http://localhost:8790/health",
      reuseExistingServer: !process.env.CI,
    },
    // Lazefore simulado (fake-lazefore.ts): recibe los avisos de pago.
    {
      command: "node fake-lazefore.ts",
      cwd: __dirname,
      url: "http://localhost:8791/health",
      reuseExistingServer: !process.env.CI,
    },
    {
      command: "npm run build -w portal && npm run serve:e2e -w worker",
      cwd: path.resolve(__dirname, ".."),
      url: baseURL,
      timeout: 180_000,
      reuseExistingServer: !process.env.CI,
    },
  ],
});
