import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { createAuth } from "./auth.ts";
import type { Bindings } from "./env.ts";
import { bogotaDate } from "./shared/dates.ts";
import {
  dispatchNotifications,
} from "./modules/charge-notifications/dispatch.ts";
import {
  chargeNotifications,
} from "./modules/charge-notifications/routes.ts";
import { generateInstallments } from "./modules/subscriptions/installments.ts";
import { charges } from "./modules/charges/routes.ts";
import { clients } from "./modules/clients/routes.ts";
import { collections, reminders } from "./modules/collections/routes.ts";
import { me } from "./modules/me/routes.ts";
import { partners } from "./modules/partners/routes.ts";
import { payments } from "./modules/payments/routes.ts";
import { products } from "./modules/products/routes.ts";
import { subscriptions } from "./modules/subscriptions/routes.ts";
import { reconcile } from "./modules/wompi/reconcile.ts";
import { wompi } from "./modules/wompi/routes.ts";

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
app.route("/subscriptions", subscriptions);
app.route("/subscriptions", payments);
app.route("/subscriptions", reminders);
app.route("/installments", collections);
app.route("/charges", charges);
app.route("/wompi", wompi);
app.route("/charge-notifications", chargeNotifications);

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    return c.json({ message: err.message }, err.status);
  }
  console.error(err);
  return c.json({ message: "Error interno." }, 500);
});

// Cron Triggers (`triggers.crons` de wrangler.jsonc); si una corrida
// falla, la siguiente recupera.
// - 05:00 UTC = 00:00 en Bogotá: las mensualidades del día.
// - 06:00 UTC = 01:00 en Bogotá: conciliación con Wompi de los últimos días.
// - Cada minuto: avisos de pago pendientes a Lazefore.
type Job = (env: Bindings, today: string, time: number) => Promise<void>;
const crons: Record<string, Job> = {
  "0 5 * * *": (env, today) => generateInstallments(env.DB, today),
  "0 6 * * *": async (env, _today, time) => {
    console.log("Conciliación con Wompi", await reconcile(env, {}, time));
  },
  "* * * * *": async (env, _today, time) => {
    const summary = await dispatchNotifications(env, time);
    if (summary.sent > 0) console.log("Avisos a Lazefore", summary);
  },
};

export default {
  fetch: app.fetch,
  async scheduled(controller, env, _ctx) {
    const job = crons[controller.cron];
    if (!job) throw new Error(`Cron desconocido: ${controller.cron}`);
    const time = controller.scheduledTime;
    await job(env, bogotaDate(time), time);
  },
} satisfies ExportedHandler<Bindings>;
