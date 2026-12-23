import { HTTPException } from "hono/http-exception";
import type { z } from "zod";
import { createAuth } from "../../auth.ts";
import { factory } from "../../shared/roles.ts";
import type { issueKey } from "./schemas.ts";

type KeysEnv = { Variables: { issued: { id: string; key: string } } };

// La clave en claro solo se devuelve aquí, una vez; D1 guarda su hash.
const issue = factory.createMiddleware<KeysEnv>(async (c, next) => {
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

export const service = { factory, issue };
