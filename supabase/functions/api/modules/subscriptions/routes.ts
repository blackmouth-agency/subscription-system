import { zValidator } from "@hono/zod-validator";
import { crudRoutes } from "../../shared/crud.ts";
import {
  validateHeaders,
  validateId,
  validateIdempotentHeaders,
} from "../../shared/validators.ts";
import {
  changeStatus,
  createPayment,
  createSubscription,
  listSubscriptions,
  updateSubscription,
} from "./schemas.ts";
import { service } from "./service.ts";

export const subscriptions = crudRoutes(service, {
  create: createSubscription,
  update: updateSubscription,
  query: listSubscriptions,
}).post(
  "/:id/status",
  validateHeaders,
  validateId,
  zValidator("json", changeStatus),
  service.authorizeAndChangeStatus,
  ...service.statusFactory.createHandlers((c) => c.json(c.var.row)),
).get(
  "/:id/history",
  validateHeaders,
  validateId,
  service.authorizeAndListHistory,
  ...service.historyFactory.createHandlers((c) => c.json(c.var.history)),
).get(
  "/:id/installments",
  validateHeaders,
  validateId,
  service.authorizeAndListInstallments,
  ...service.installmentsFactory.createHandlers((c) =>
    c.json(c.var.installments)
  ),
).post(
  "/:id/payments",
  validateIdempotentHeaders,
  validateId,
  zValidator("json", createPayment),
  service.authorizeAndPay,
  ...service.paymentFactory.createHandlers((c) => c.json(c.var.payment, 201)),
).get(
  "/:id/reminder",
  validateHeaders,
  validateId,
  service.authorizeAndBuildReminder,
  ...service.reminderFactory.createHandlers((c) => c.json(c.var.reminder)),
);
