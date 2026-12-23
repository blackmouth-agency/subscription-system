// Alta de una clave de API de Lazefore por SQL en la D1 del Worker:
//   npm run api-key:create -w worker -- <nombre> [opciones de wrangler]
// Sin opciones va a la D1 local; `--remote --config wrangler.deploy.json`
// a la de un ambiente. Muestra la clave una sola vez: la base guarda solo
// su SHA-256. Se revoca por SQL (README, «Claves de API»).
import { execFileSync } from "node:child_process";
import { createApiKeySql } from "./api-key-sql.ts";

const [name, ...wranglerArgs] = process.argv.slice(2);
if (!name) {
  console.error("Uso: create-api-key.ts <nombre> [--remote]");
  process.exit(1);
}
const { id, key, sql } = await createApiKeySql({ name });
const target = wranglerArgs.includes("--remote") ? [] : ["--local"];
execFileSync(
  "npx",
  [
    "wrangler", "d1", "execute", "DB", ...target, ...wranglerArgs,
    "--command", sql,
  ],
  { stdio: "inherit", cwd: new URL("..", import.meta.url) },
);
console.log(`\nClave ${id} (guárdala ahora, no se vuelve a mostrar):\n${key}`);
