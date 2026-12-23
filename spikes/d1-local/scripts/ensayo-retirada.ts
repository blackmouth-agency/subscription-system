// Retirada del ensayo (#68): borra la base `economia-d1-ensayo`, tras
// comprobar que es la del ensayo, y verifica que la cuenta ya no tenga
// bases `*-ensayo`. Exige `--confirmo`. Ejecutar con infisical run (README).
import { rmSync } from "node:fs";
import { ENSAYO_DB } from "./ensayo-lib.ts";
import { CONFIG, prepareEnsayo, wrangler } from "./wrangler-ensayo.ts";

if (!process.argv.includes("--confirmo")) {
  console.error(`Borra ${ENSAYO_DB} y sus datos. Repite con --confirmo.`);
  process.exit(1);
}

prepareEnsayo();
wrangler(["d1", "delete", ENSAYO_DB, "--skip-confirmation"]);
const left = (wrangler(["d1", "list", "--json"], true) as { name: string }[])
  .filter((db) => db.name.endsWith("-ensayo"));
rmSync(CONFIG, { force: true });
if (left.length > 0) {
  console.error(`Siguen en la cuenta: ${left.map((db) => db.name)}`);
  process.exit(1);
}
console.log(`${ENSAYO_DB} borrada; la cuenta no tiene bases *-ensayo.`);
console.log("Falta a mano: revocar el token de API del ensayo y borrar sus "
  + "secretos del ambiente ensayo de Infisical.");
