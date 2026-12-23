import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { type Env, requireRole } from "../../shared/roles.ts";
import { idParam } from "../../shared/crud.ts";
import {
  changeStatus,
  createSubscription,
  listSubscriptions,
  updateSubscription,
} from "./schemas.ts";
import { service } from "./service.ts";

const { factory } = service;
const admin = requireRole("admin");
const respondRow = (status: 200 | 201) =>
  factory.createHandlers((c) => c.json(c.var.row, status));

export const subscriptions = new Hono<Env>()
  .get(
    "/",
    zValidator("query", listSubscriptions),
    admin,
    service.list,
    ...factory.createHandlers((c) => c.json(c.var.rows)),
  )
  .post(
    "/",
    zValidator("json", createSubscription),
    admin,
    service.create,
    ...respondRow(201),
  )
  .patch(
    "/:id",
    zValidator("param", idParam),
    zValidator("json", updateSubscription),
    admin,
    service.update,
    ...respondRow(200),
  )
  .post(
    "/:id/status",
    zValidator("param", idParam),
    zValidator("json", changeStatus),
    admin,
    service.changeStatus,
    ...respondRow(200),
  )
  .get(
    "/:id/history",
    zValidator("param", idParam),
    admin,
    service.listHistory,
    ...factory.createHandlers((c) => c.json(c.var.history)),
  )
  .get(
    "/:id/installments",
    zValidator("param", idParam),
    admin,
    service.listInstallments,
    ...factory.createHandlers((c) => c.json(c.var.installments)),
  );
