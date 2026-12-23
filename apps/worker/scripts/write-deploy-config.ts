// Escribe wrangler.deploy.json para un ambiente de Cloudflare:
//   node scripts/write-deploy-config.ts <development|production>
// Lee D1_DATABASE_ID, BETTER_AUTH_URL, MAIL_FROM y WOMPI_API_URL del
// entorno (variables del ambiente de GitHub). Luego:
// `wrangler ... --config wrangler.deploy.json`.
import { writeFileSync } from "node:fs";
import { experimental_readRawConfig } from "wrangler";
import { deployConfig } from "./deploy-config.ts";

const worker = new URL("..", import.meta.url);
const { rawConfig } = experimental_readRawConfig({
  config: new URL("wrangler.jsonc", worker).pathname,
});
const { $schema: _, ...base } = rawConfig as Record<string, unknown>;
try {
  const config = deployConfig(base, process.argv[2] ?? "", process.env);
  writeFileSync(
    new URL("wrangler.deploy.json", worker),
    `${JSON.stringify(config, null, 2)}\n`,
  );
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
