import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { type Env, requireRole } from "../../shared/roles.ts";
import { issueKey } from "./schemas.ts";
import { service } from "./service.ts";

const respondIssued = service.factory.createHandlers((c) =>
  c.json(c.get("issued" as never), 201)
);

export const apiKeys = new Hono<Env>()
  .post(
    "/",
    zValidator("json", issueKey),
    requireRole("admin"),
    service.issue,
    ...respondIssued,
  );
