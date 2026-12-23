import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createAuth } from "../auth.ts";
import type { Bindings } from "../env.ts";

// Cada rol vive en su tabla y se asigna solo por SQL. Un rol nuevo
// (p. ej. `manager`) es una migración con su tabla y una entrada aquí.
const roleTables = { admin: "admins" } as const;
export type Role = keyof typeof roleTables;

export type User = { id: string; email: string; name: string };

export type Env = {
  Bindings: Bindings;
  Variables: { user: User };
};

export const factory = createFactory<Env>();

async function hasRole(db: D1Database, userId: string, roles: Role[]) {
  const checks = roles.map((role) =>
    db.prepare(`select 1 from ${roleTables[role]} where user_id = ?1`)
      .bind(userId)
  );
  const results = await db.batch(checks);
  return results.some(({ results }) => results.length > 0);
}

// Sin RLS en D1: toda ruta del negocio monta este middleware. Sesión del
// portal (cookie de Better Auth) con alguno de `roles`; deja `c.var.user`.
export const requireRole = (...roles: Role[]) =>
  factory.createMiddleware(async (c, next) => {
    const auth = createAuth(c.env, c.executionCtx);
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) throw new HTTPException(401, { message: "Inicia sesión." });
    if (!(await hasRole(c.env.DB, session.user.id, roles))) {
      throw new HTTPException(403, { message: "No tienes acceso." });
    }
    const { id, email, name } = session.user;
    c.set("user", { id, email, name });
    await next();
  });
