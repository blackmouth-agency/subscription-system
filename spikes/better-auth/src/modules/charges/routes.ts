import { Hono } from "hono";
import { type Env, requireRole } from "../../shared/roles.ts";
import { service } from "./service.ts";

const respondList = service.factory.createHandlers((c) =>
  c.json({ charges: c.get("charges" as never) })
);

export const charges = new Hono<Env>()
  .get("/", requireRole("admin", "manager"), service.listCharges, ...respondList);
