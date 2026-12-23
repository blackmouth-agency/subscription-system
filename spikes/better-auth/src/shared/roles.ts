import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createAuth } from "../auth.ts";
import type { Bindings } from "../env.ts";

export type Role = "admin" | "manager";
export type Env = {
  Bindings: Bindings;
  Variables: { userId: string };
};

export const factory = createFactory<Env>();

// Sin RLS en D1: el rol se consulta en cada petición. Las tablas `admins` y
// `managers` solo se escriben por SQL.
export async function hasRole(db: D1Database, userId: string, roles: Role[]) {
  const row = await db.prepare(`select
      exists (select 1 from admins where user_id = ?1) as admin,
      exists (select 1 from managers where user_id = ?1) as manager`)
    .bind(userId).first<Record<Role, number>>();
  return roles.some((role) => row?.[role] === 1);
}

// Sesión del portal (cookie de Better Auth) con alguno de `roles`.
export const requireRole = (...roles: Role[]) =>
  factory.createMiddleware(async (c, next) => {
    const auth = createAuth(c.env, c.executionCtx);
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new HTTPException(401, { message: "Inicia sesión." });
    if (!(await hasRole(c.env.DB, session.user.id, roles))) {
      throw new HTTPException(403, { message: "No tienes permiso." });
    }
    c.set("userId", session.user.id);
    await next();
  });

// Servicio con clave de API (`x-api-key`) cuyo dueño tiene alguno de
// `roles`. Solo las rutas que lo usan aceptan claves; las del portal no.
export const requireApiKey = (...roles: Role[]) =>
  factory.createMiddleware(async (c, next) => {
    const key = c.req.header("x-api-key");
    if (!key) throw new HTTPException(401, { message: "Falta la clave." });
    const auth = createAuth(c.env, c.executionCtx);
    const result = await auth.api.verifyApiKey({ body: { key } });
    if (result.error?.code === "RATE_LIMITED") {
      throw new HTTPException(429, { message: "Demasiadas peticiones." });
    }
    if (!result.valid || !result.key) {
      throw new HTTPException(401, { message: "Clave inválida." });
    }
    const userId = result.key.referenceId;
    if (!(await hasRole(c.env.DB, userId, roles))) {
      throw new HTTPException(403, { message: "No tienes permiso." });
    }
    c.set("userId", userId);
    await next();
  });
