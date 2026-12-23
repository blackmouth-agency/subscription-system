// Configuración de wrangler para desplegar en un ambiente de Cloudflare.
// `wrangler.jsonc` solo describe el Worker local; los ids y las URLs de
// cada ambiente llegan como variables del ambiente de GitHub y nunca se
// versionan. Lo usan scripts/write-deploy-config.ts y las pruebas.
type Config = Record<string, unknown> & {
  d1_databases?: Record<string, unknown>[];
};

const names: Record<string, string> = {
  development: "economia-dev",
  production: "economia",
};

export const requiredVariables = [
  "D1_DATABASE_ID",
  "BETTER_AUTH_URL",
  "MAIL_FROM",
  "WOMPI_API_URL",
  "LAZEFORE_EVENTS_URL",
] as const;

// Secretos que cada versión sube con `--secrets-file` (deploy-env.yml).
export const requiredSecrets = [
  "BETTER_AUTH_SECRET",
  "WOMPI_PRIVATE_KEY",
  "WOMPI_EVENTS_SECRET",
  "LAZEFORE_EVENTS_SECRET",
] as const;

export function deployConfig<T extends Config>(
  base: T,
  environment: string,
  variables: Record<string, string | undefined>,
) {
  const name = names[environment];
  if (!name) throw new Error(`Ambiente desconocido: ${environment}`);
  const missing = requiredVariables.filter((key) => !variables[key]);
  if (missing.length > 0) {
    throw new Error(`Faltan variables: ${missing.join(", ")}`);
  }
  const [db] = base.d1_databases ?? [];
  return {
    ...base,
    name,
    d1_databases: [
      {
        ...db,
        database_name: name,
        database_id: variables.D1_DATABASE_ID,
      },
    ],
    vars: {
      BETTER_AUTH_URL: variables.BETTER_AUTH_URL,
      MAIL_FROM: variables.MAIL_FROM,
      WOMPI_API_URL: variables.WOMPI_API_URL,
      LAZEFORE_EVENTS_URL: variables.LAZEFORE_EVENTS_URL,
    },
    secrets: { required: [...requiredSecrets] },
  };
}
