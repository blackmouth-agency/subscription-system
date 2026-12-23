import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { requireRole } from "../../shared/roles.ts";
import { issueKey, keyParam } from "./schemas.ts";
import { type KeysEnv, service } from "./service.ts";

const respondIssued = service.factory.createHandlers((c) =>
  c.json(c.var.issued, 201)
);

export const apiKeys = new Hono<KeysEnv>()
  .post(
    "/",
    zValidator("json", issueKey),
    requireRole("admin"),
    service.issue,
    ...respondIssued,
  )
  .post(
    "/:id/revoke",
    zValidator("param", keyParam),
    requireRole("admin"),
    service.revoke,
    (c) => c.body(null, 204),
  );
