import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { createAuth } from "../../auth.ts";
import { createFactory } from "hono/factory";
import type { Env } from "../../shared/roles.ts";
import type { issueKey, keyParam } from "./schemas.ts";

export type KeysEnv = Env & {
  Variables: { issued: { id: string; key: string } };
};

const factory = createFactory<KeysEnv>();

// La clave en claro solo se devuelve aquí, una vez; D1 guarda su hash.
const issue = factory.createMiddleware(async (c, next) => {
  const body = c.req.valid("json" as never) as z.infer<typeof issueKey>;
  const owner = await c.env.DB.prepare(`select 1 from "user" where id = ?1`)
    .bind(body.userId).first();
  if (!owner) throw new HTTPException(404, { message: "Usuario no existe." });
  const auth = createAuth(c.env, c.executionCtx);
  const created = await auth.api.createApiKey({
    body: { userId: body.userId, name: body.name },
  });
  c.set("issued", { id: created.id, key: created.key });
  await next();
});

// Revocar deja la clave deshabilitada (queda el registro para auditoría).
// Sin sesión del dueño, el plugin pide su id.
const revoke = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as z.infer<typeof keyParam>;
  const key = await c.env.DB.prepare(
    `select "referenceId" as owner from apikey where id = ?1`,
  ).bind(id).first<{ owner: string }>();
  if (!key) throw new HTTPException(404, { message: "Clave no existe." });
  const auth = createAuth(c.env, c.executionCtx);
  await auth.api.updateApiKey({
    body: { keyId: id, userId: key.owner, enabled: false },
  });
  await next();
});

export const service = { factory, issue, revoke };
