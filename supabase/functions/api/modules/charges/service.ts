import type { SupabaseClient } from "@supabase/supabase-js";
import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { adminDb, roleDb } from "../../shared/admin-db.ts";
import { rpcError } from "../../shared/errors.ts";
import {
  createPaymentLink,
  deactivatePaymentLink,
} from "../../shared/wompi.ts";

type Charge = {
  id: string;
  external_order_id: string;
  concept: string;
  status: string;
  link: { id: string; url: string; expires_at: string } | null;
};

type Plan = {
  create: {
    id: string;
    charge_id: string;
    amount: number;
    currency: string;
    expires_at: string;
  } | null;
  busy: boolean;
  deactivate: { id: string; wompi_link_id: string }[];
};

const factory = createFactory<
  { Variables: { charge: Charge; created: boolean; result: unknown } }
>();

async function readCharge(db: SupabaseClient, id: string) {
  const { data, error } = await db.rpc("get_charge", { p_charge_id: id });
  if (error) throw rpcError(error);
  if (!data) throw new HTTPException(404, { message: "Cobro no encontrado" });
  return data as Charge;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Deja el cobro con un enlace vigente si sigue pending: lo crea en Wompi si
// no hay uno o si el vigente venció, y desactiva en Wompi los retirados.
// La base decide (prepare_charge_link, con el cobro bloqueado), así que dos
// solicitudes a la vez no crean dos enlaces.
async function ensureLink(db: SupabaseClient, charge: Charge) {
  const { data, error } = await db.rpc("prepare_charge_link", {
    p_charge_id: charge.id,
  });
  if (error) throw rpcError(error);
  const plan = data as Plan;

  const deactivated = await Promise.all(
    plan.deactivate.map(async ({ id, wompi_link_id }) => {
      try {
        await deactivatePaymentLink(wompi_link_id);
        return id;
      } catch (e) {
        // Se reintenta en la próxima solicitud del cobro.
        console.error(e);
        return null;
      }
    }),
  );
  const ids = deactivated.filter((id) => id !== null);
  if (ids.length > 0) {
    const { error } = await db.rpc("confirm_charge_links_deactivated", {
      p_link_ids: ids,
    });
    if (error) throw rpcError(error);
  }

  if (plan.create) {
    const link = plan.create;
    let created: { id: string; url: string } | null = null;
    try {
      created = await createPaymentLink({
        name: charge.concept,
        description: `Pedido ${charge.external_order_id}`,
        amountInCents: link.amount * 100,
        currency: link.currency,
        expiresAt: new Date(link.expires_at).toISOString(),
        sku: charge.id,
      });
    } catch (e) {
      console.error(e);
    }
    const { error } = await db.rpc("finish_charge_link", {
      p_link_id: link.id,
      p_wompi_link_id: created?.id ?? null,
      p_url: created?.url ?? null,
    });
    if (error) throw rpcError(error);
    if (!created) {
      throw new HTTPException(502, {
        message: "No se pudo generar el enlace de pago. Intenta de nuevo.",
      });
    }
  }

  // Otra solicitud está creando el enlace: se espera a que termine.
  let result = await readCharge(db, charge.id);
  for (let i = 0; plan.busy && !result.link && i < 20; i++) {
    await sleep(250);
    result = await readCharge(db, charge.id);
  }
  return result;
}

// Crea el cobro (o devuelve el del pedido) y deja listo su enlace de Wompi.
const authorizeAndCreate = factory.createMiddleware(async (c, next) => {
  const h = c.req.valid("header" as never) as Record<string, string>;
  const body = c.req.valid("json" as never) as {
    source: string;
    external_order_id: string;
    concept: string;
    amount: number;
    currency: string;
    client: { name: string; email: string; type: string };
  };
  const db = await roleDb(h.authorization, h.apikey, ["is_manager"]);
  const { data, error } = await db.rpc("create_charge", {
    p_source: body.source,
    p_external_order_id: body.external_order_id,
    p_concept: body.concept,
    p_amount: body.amount,
    p_currency: body.currency,
    p_idempotency_key: h["idempotency-key"],
    p_client_name: body.client.name,
    p_client_email: body.client.email,
    p_client_type: body.client.type,
  });
  if (error) throw rpcError(error);
  const [{ charge_id, created }] = data as {
    charge_id: string;
    created: boolean;
  }[];
  const charge = await readCharge(db, charge_id);
  c.set("charge", await ensureLink(db, charge));
  c.set("created", created);
  await next();
});

// El Manager consulta sus cobros y el admin los ve; la RLS decide.
const authorizeAndRead = factory.createMiddleware(async (c, next) => {
  const { authorization, apikey } = c.req.valid("header" as never);
  const { id } = c.req.valid("param" as never);
  const db = await roleDb(authorization, apikey, ["is_manager", "is_admin"]);
  c.set("charge", await readCharge(db, id));
  await next();
});

type ListQuery = {
  status?: string;
  source?: string;
  q?: string;
  from?: string;
  to?: string;
  page: number;
  size: number;
};

// Portal admin (LACRE-8): solo admins. El Manager ve charges por RLS, así que
// el rol se exige aquí; la RPC filtra, pagina y suma en la base.
const authorizeAndList = factory.createMiddleware(async (c, next) => {
  const { authorization, apikey } = c.req.valid("header" as never);
  const q = c.req.valid("query" as never) as ListQuery;
  const db = await adminDb(authorization, apikey);
  const { data, error } = await db.rpc("list_charges", {
    p_status: q.status,
    p_source: q.source,
    p_q: q.q,
    p_from: q.from,
    p_to: q.to,
    p_limit: q.size,
    p_offset: (q.page - 1) * q.size,
  });
  if (error) throw rpcError(error);
  c.set("result", data);
  await next();
});

// Enlaces e intentos de un cobro para el modal del portal admin.
const authorizeAndReadActivity = factory.createMiddleware(async (c, next) => {
  const { authorization, apikey } = c.req.valid("header" as never);
  const { id } = c.req.valid("param" as never);
  const db = await adminDb(authorization, apikey);
  const { data, error } = await db.rpc("get_charge_activity", {
    p_charge_id: id,
  });
  if (error) throw rpcError(error);
  if (!data) throw new HTTPException(404, { message: "Cobro no encontrado" });
  c.set("result", data);
  await next();
});

export const service = {
  factory,
  authorizeAndCreate,
  authorizeAndRead,
  authorizeAndList,
  authorizeAndReadActivity,
};
