import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { requireApiKey, requireRole } from "../../shared/roles.ts";
import { newCharge } from "./schemas.ts";
import { type ChargesEnv, service } from "./service.ts";

const respondList = service.factory.createHandlers((c) =>
  c.json({ charges: c.var.charges })
);

const respondCreated = service.factory.createHandlers((c) =>
  c.json(c.var.charge, 201)
);

export const charges = new Hono<ChargesEnv>()
  .get(
    "/",
    requireRole("admin", "manager"),
    service.listCharges,
    ...respondList,
  )
  .post(
    "/",
    zValidator("json", newCharge),
    requireApiKey("manager"),
    service.createCharge,
    ...respondCreated,
  );
