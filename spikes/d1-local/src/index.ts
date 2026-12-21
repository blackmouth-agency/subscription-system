import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { wompi } from "./modules/wompi/routes.ts";

// Misma entrada que la función `api` de Supabase, sobre un Worker con D1.
const app = new Hono().basePath("/api");

app.route("/wompi", wompi);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ message: err.message }, err.status);
  }
  console.error(err);
  return c.json({ message: "Error interno." }, 500);
});

export default app;
