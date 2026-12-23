import type { z } from "zod";
import { factory } from "../../shared/roles.ts";
import type { newCharge } from "./schemas.ts";

type Charge = {
  id: string;
  source: string;
  external_order_id: string;
  concept: string;
  amount: number;
  currency: string;
  status: string;
};

type ChargesEnv = { Variables: { charges: Charge[] } };

const listCharges = factory.createMiddleware<ChargesEnv>(async (c, next) => {
  const { results } = await c.env.DB.prepare(`select id, source,
      external_order_id, concept, amount, currency, status
    from charges order by created_at desc`).all<Charge>();
  c.set("charges", results);
  await next();
});

type CreatedEnv = { Variables: { charge: Charge } };

// Un cobro por pedido: repetir el mismo pedido devuelve el cobro existente.
const createCharge = factory.createMiddleware<CreatedEnv>(async (c, next) => {
  const body = c.req.valid("json" as never) as z.infer<typeof newCharge>;
  const db = c.env.DB;
  const [, found] = await db.batch<Charge>([
    db.prepare(`insert into charges (id, source, external_order_id, concept,
        amount, created_by)
      values (?1, 'lazefore', ?2, ?3, ?4, ?5)
      on conflict (source, external_order_id) do nothing`).bind(
      crypto.randomUUID(),
      body.externalOrderId,
      body.concept,
      body.amount,
      c.get("userId"),
    ),
    db.prepare(`select id, source, external_order_id, concept, amount,
        currency, status
      from charges where source = 'lazefore' and external_order_id = ?1`)
      .bind(body.externalOrderId),
  ]);
  c.set("charge", found.results[0]);
  await next();
});

export const service = { factory, listCharges, createCharge };
