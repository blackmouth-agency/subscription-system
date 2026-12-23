import { HTTPException } from "hono/http-exception";
import { keyHash } from "../../scripts/api-key-sql.ts";

// Roles de las claves de API (tabla `api_keys`, alta solo por SQL).
export type ApiKeyRole = "lazefore";
export type ApiKey = { id: string; role: ApiKeyRole };

// Peticiones por clave y minuto (decisión Q30: 60 Cobros/min).
const perMinute = 60;

// Busca la clave vigente y cuenta la petición en su minuto, todo en un
// `batch`: el contador sube en D1 aunque lleguen varias a la vez. 401 si la
// clave no existe o está revocada; 429 si pasa de 60 en el minuto.
export async function verifyApiKey(db: D1Database, key: string) {
  const hash = await keyHash(key);
  const minute = Math.floor(Date.now() / 60_000);
  const valid = `select id from api_keys
    where key_hash = ?1 and revoked_at is null`;
  const [found, usage] = await db.batch<{ id: string; role: ApiKeyRole } & {
    count: number;
  }>([
    db.prepare(`select id, role from api_keys
      where key_hash = ?1 and revoked_at is null`).bind(hash),
    db.prepare(`insert into api_key_usage (api_key_id, minute, count)
      select id, ?2, 1 from (${valid}) where true
      on conflict (api_key_id, minute) do update set count = count + 1
      returning count`).bind(hash, minute),
    db.prepare(`delete from api_key_usage
      where api_key_id in (${valid}) and minute < ?2`).bind(hash, minute),
  ]);
  const apiKey = found.results[0];
  if (!apiKey) {
    throw new HTTPException(401, { message: "Clave de API inválida." });
  }
  if (usage.results[0].count > perMinute) {
    throw new HTTPException(429, {
      message: "Demasiadas solicitudes. Intenta de nuevo en un minuto.",
    });
  }
  return { id: apiKey.id, role: apiKey.role } satisfies ApiKey;
}
