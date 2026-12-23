import { Hono } from "hono";
import { type Env, factory, requireRole } from "../../shared/roles.ts";

const respond = factory.createHandlers((c) => c.json({ user: c.var.user }));

// Quién soy: el portal lo pide al abrir para decidir entre el formulario de
// acceso (401), «Sin acceso» (403) y el área de admin (200).
export const me = new Hono<Env>()
  .get("/", requireRole("admin"), ...respond);
