// Acceso a wrangler para los scripts del ensayo (#68): solo con la
// configuración generada para `economia-d1-ensayo` y las credenciales del
// entorno (Infisical, ambiente `ensayo`).
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import {
  assertEnsayoDatabase,
  ENSAYO_DB,
  ensayoConfig,
  missingEnv,
} from "./ensayo-lib.ts";

export const CONFIG = "wrangler.ensayo.jsonc";
export const bin = (name: string) => `node_modules/.bin/${name}`;

// Corta si faltan credenciales; devuelve el id esperado de la base.
export function requireCredentials() {
  const missing = missingEnv(process.env);
  if (missing.length > 0) {
    console.error(`Faltan variables: ${missing.join(", ")}. `
      + "Ejecuta con infisical run --env ensayo (README.md).");
    process.exit(1);
  }
  return process.env.D1_DATABASE_ID!;
}

// Genera la configuración del ensayo (ignorada por git) desde wrangler.jsonc.
export function writeEnsayoConfig(databaseId: string) {
  const base = readFileSync("wrangler.jsonc", "utf8");
  const date = /"compatibility_date":\s*"([^"]+)"/.exec(base)?.[1];
  if (!date) throw new Error("wrangler.jsonc sin compatibility_date");
  const config = ensayoConfig(databaseId, date);
  writeFileSync(CONFIG, `${JSON.stringify(config, null, 2)}\n`);
}

export function wrangler(args: string[], json = false) {
  const out = execFileSync(bin("wrangler"), [...args, "-c", CONFIG], {
    encoding: "utf8",
    stdio: ["ignore", json ? "pipe" : "inherit", "inherit"],
    env: { ...process.env, CI: "1" },
  });
  return json ? JSON.parse(out) : undefined;
}

export function databaseInfo(): Record<string, unknown> {
  return wrangler(["d1", "info", ENSAYO_DB, "--json"], true);
}

// Genera la configuración y comprueba que la base sea la del ensayo.
export function prepareEnsayo() {
  const databaseId = requireCredentials();
  writeEnsayoConfig(databaseId);
  const info = databaseInfo() as { name?: string; uuid?: string };
  assertEnsayoDatabase(info, databaseId);
  return databaseId;
}
