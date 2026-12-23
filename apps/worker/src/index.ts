import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createAuth } from "./auth.ts";
import type { Bindings } from "./env.ts";
import { charges } from "./modules/charges/routes.ts";
import { clients } from "./modules/clients/routes.ts";
import { me } from "./modules/me/routes.ts";
import { partners } from "./modules/partners/routes.ts";
import { products } from "./modules/products/routes.ts";

const app = new Hono<{ Bindings: Bindings }>().basePath("/api");

// Solo las rutas de Better Auth que usa el portal; las demás (registro
// incluido) no existen: 404.
const authRoutes = [
  ["POST", "/auth/sign-in/email"],
  ["POST", "/auth/sign-out"],
  ["POST", "/auth/change-password"],
  ["POST", "/auth/request-password-reset"],
  ["GET", "/auth/reset-password/:token"],
  ["POST", "/auth/reset-password"],
] as const;
for (const [method, path] of authRoutes) {
  app.on(
    method,
    path,
    (c) => createAuth(c.env, c.executionCtx).handler(c.req.raw),
  );
}

app.route("/me", me);
app.route("/products", products);
app.route("/clients", clients);
app.route("/partners", partners);
app.route("/charges", charges);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ message: err.message }, err.status);
  }
  console.error(err);
  return c.json({ message: "Error interno." }, 500);
});

export default app;
