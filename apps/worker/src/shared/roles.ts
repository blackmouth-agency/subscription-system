import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { createAuth } from "../auth.ts";
import type { Bindings } from "../env.ts";
import {
  type ApiKey,
  type ApiKeyRole,
  verifyApiKey,
} from "./api-keys.ts";

// Cada rol de usuario vive en su tabla y se asigna solo por SQL. Un rol
// nuevo es una migración con su tabla y una entrada aquí. Los roles de
// servicio (Lazefore) son claves de API (`api_keys`), no usuarios.
const roleTables = { admin: "admins" } as const;
type UserRole = keyof typeof roleTables;
export type Role = UserRole | ApiKeyRole;

export type User = { id: string; email: string; name: string };

// Quién llama: `user` con sesión del portal o `apiKey` con `x-api-key`.
export type Env = {
  Bindings: Bindings;
  Variables: { user?: User; apiKey?: ApiKey };
};

export const factory = createFactory<Env>();

async function hasRole(db: D1Database, userId: string, roles: Role[]) {
  const userRoles = roles.filter((r): r is UserRole => r in roleTables);
  if (userRoles.length === 0) return false;
  const checks = userRoles.map((role) =>
    db.prepare(`select 1 from ${roleTables[role]} where user_id = ?1`)
      .bind(userId)
  );
  const results = await db.batch(checks);
  return results.some(({ results }) => results.length > 0);
}

// Sin RLS en D1: toda ruta del negocio monta este middleware. Con
// `x-api-key`, la clave (401 si no vale, 429 si pasa del límite) con un rol
// de `roles`; deja `c.var.apiKey`. Si no, sesión del portal (cookie de
// Better Auth) con alguno de `roles`; deja `c.var.user`. 403 sin el rol.
export const requireRole = (...roles: Role[]) =>
  factory.createMiddleware(async (c, next) => {
    const key = c.req.header("x-api-key");
    if (key !== undefined) {
      const apiKey = await verifyApiKey(c.env.DB, key);
      if (!roles.includes(apiKey.role)) {
        throw new HTTPException(403, { message: "No tienes acceso." });
      }
      c.set("apiKey", apiKey);
      return next();
    }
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
