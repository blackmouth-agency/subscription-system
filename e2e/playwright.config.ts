import path from "node:path";
import { defineConfig } from "@playwright/test";

// El Worker sirve el portal compilado y la API en el mismo origen, como en
// producción, con D1 local propia en e2e/.wrangler (no toca la de `dev`).
export const baseURL = "http://localhost:8788";

export default defineConfig({
  testDir: "./tests",
  // Pruebas de Supabase pendientes de portar al Worker; cada una se activa
  // al portar su dominio (#74 catálogo, #76 suscripciones, #77 cobros
  // únicos, #78 cobranza).
  testIgnore: [
    "clients.spec.ts",
    "partners.spec.ts",
    "products.spec.ts",
    "subscriptions.spec.ts",
    "charges.spec.ts",
    "payments.spec.ts",
  ],
  use: { baseURL },
  webServer: {
    command: "npm run build -w portal && npm run serve:e2e -w worker",
    cwd: path.resolve(__dirname, ".."),
    url: baseURL,
    timeout: 180_000,
    reuseExistingServer: !process.env.CI,
  },
});
