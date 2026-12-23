import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import {
  type Env,
  requireApiKey,
  requireRole,
} from "../../shared/roles.ts";
import { newCharge } from "./schemas.ts";
import { service } from "./service.ts";

const respondList = service.factory.createHandlers((c) =>
  c.json({ charges: c.get("charges" as never) })
);

const respondCreated = service.factory.createHandlers((c) =>
  c.json(c.get("charge" as never), 201)
);

export const charges = new Hono<Env>()
  .get("/", requireRole("admin", "manager"), service.listCharges, ...respondList)
  .post(
    "/",
    zValidator("json", newCharge),
    requireApiKey("manager"),
    service.createCharge,
    ...respondCreated,
  );
