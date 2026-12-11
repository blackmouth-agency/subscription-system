import { HTTPException } from "hono/http-exception";
import { createClient } from "@supabase/supabase-js";

type Role = "is_admin" | "is_manager";

// Cliente con el JWT del usuario: la RLS decide, no esta función. Responde
// 403 si el usuario no tiene ninguno de los roles pedidos.
export async function roleDb(
  authorization: string,
  apikey: string,
  roles: Role[],
) {
  const db = createClient(Deno.env.get("SUPABASE_URL")!, apikey, {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const checks = await Promise.all(roles.map((role) => db.rpc(role)));
  if (!checks.some(({ data }) => data === true)) {
    throw new HTTPException(403, { message: "Sin acceso" });
  }
  return db;
}

// Cliente con la llave secreta, solo para lo que no llega con un usuario (el
// webhook de Wompi). Solo ejecuta las RPC concedidas a service_role.
export const serviceDb = () =>
  createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

export const adminDb = (authorization: string, apikey: string) =>
  roleDb(authorization, apikey, ["is_admin"]);
