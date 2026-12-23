import { factory } from "../../shared/roles.ts";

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

export const service = { factory, listCharges };
