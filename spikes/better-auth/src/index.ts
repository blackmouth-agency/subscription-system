import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createAuth } from "./auth.ts";
import type { Bindings } from "./env.ts";
import { apiKeys } from "./modules/api-keys/routes.ts";
import { charges } from "./modules/charges/routes.ts";

const app = new Hono<{ Bindings: Bindings }>().basePath("/api");

// Better Auth atiende sus propias rutas (registro, sesión, recuperación).
app.on(
  ["GET", "POST"],
  "/auth/*",
  (c) => createAuth(c.env, c.executionCtx).handler(c.req.raw),
);

app.route("/charges", charges);
app.route("/admin/api-keys", apiKeys);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ message: err.message }, err.status);
  }
  console.error(err);
  return c.json({ message: "Error interno." }, 500);
});

export default app;
