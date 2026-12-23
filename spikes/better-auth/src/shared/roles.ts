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
