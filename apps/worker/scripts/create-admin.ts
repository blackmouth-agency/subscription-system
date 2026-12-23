// Alta de un admin por SQL en la D1 del Worker:
//   npm run admin:create -w worker -- <correo> <nombre> [opciones de wrangler]
// Sin opciones va a la D1 local; `--remote --config wrangler.deploy.json`
// a la de un ambiente. El admin elige su contraseña con «¿Olvidaste tu contraseña?».
import { execFileSync } from "node:child_process";
import { createAdminSql } from "./admin-sql.ts";

const [email, name, ...wranglerArgs] = process.argv.slice(2);
if (!email || !name) {
  console.error("Uso: create-admin.ts <correo> <nombre> [--remote]");
  process.exit(1);
}
const target = wranglerArgs.includes("--remote") ? [] : ["--local"];
execFileSync(
  "npx",
  [
    "wrangler", "d1", "execute", "DB", ...target, ...wranglerArgs,
    "--command", createAdminSql({ email, name }),
  ],
  { stdio: "inherit", cwd: new URL("..", import.meta.url) },
);
