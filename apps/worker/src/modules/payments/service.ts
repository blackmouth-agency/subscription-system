import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { write } from "../../shared/crud.ts";
import type { Env, User } from "../../shared/roles.ts";
import { history } from "../subscriptions/service.ts";
import type { CreatePayment } from "./schemas.ts";

type Row = Record<string, unknown>;
type Payment = Row & { id: string; subscription_id: string };
type Unpaid = { id: string; due_date: string; amount: number };
type Subscription = {
  status: string;
  partner_id: string | null;
  commission: number;
  commission_type: string;
  commission_months: number | null;
  // Los campos de arriba, tal como estaban al leer (ver `register`).
  version: string;
};

const factory = createFactory<Env & { Variables: { payment: Row } }>();

const conflict = (message: string) => new HTTPException(409, { message });

// Las condiciones del Acuerdo que deciden el pago, como un solo valor: el
// `batch` solo escribe si siguen iguales que al leer.
const version = `json_array(status, receiver, partner_id, commission,
  commission_type, commission_months)`;

// Todo lo que decide el pago, leído en un `batch` (una lectura coherente):
// la suscripción, el pago de la clave, las mensualidades por pagar (la más
// antigua primero) y cuántas ya pagaron comisión.
async function read(db: D1Database, id: string, key: string) {
  const [sub, paid, unpaid, commissioned] = await db.batch<Row>([
    db
      .prepare(
        `select *, ${version} as version from subscriptions where id = ?`,
      )
      .bind(id),
    db.prepare("select * from payments where idempotency_key = ?").bind(key),
    db
      .prepare(
        `select id, due_date, amount from installments
         where subscription_id = ? and status in ('to_activate', 'pending')
         order by due_date`,
      )
      .bind(id),
    db
      .prepare(
        `select count(*) as n from installments
         where subscription_id = ? and status = 'paid'
           and commission_amount > 0`,
      )
      .bind(id),
  ]);
  return {
    sub: sub.results[0] as Subscription | undefined,
    paid: paid.results[0] as Payment | undefined,
    unpaid: unpaid.results as Unpaid[],
    commissioned: commissioned.results[0].n as number,
  };
}

// Las k mensualidades más antiguas cuya suma es exactamente `amount`.
function cover(unpaid: Unpaid[], amount: number) {
  let total = 0;
  const covered: Unpaid[] = [];
  for (const installment of unpaid) {
    covered.push(installment);
    total += installment.amount;
    if (total >= amount) break;
  }
  if (covered.length === 0) throw conflict("No hay mensualidades por pagar");
  if (total !== amount) {
    throw conflict("El importe no corresponde a mensualidades completas");
  }
  return covered;
}

// Comisión del socio por mensualidad cubierta, con las condiciones de hoy:
// indefinite siempre, months hasta N mensualidades con comisión, once solo
// la primera; nunca más que la mensualidad. El resto, a la agencia.
function commissions(s: Subscription, covered: Unpaid[], already: number) {
  let commissioned = already;
  return covered.map(({ amount }) => {
    const applies =
      s.partner_id !== null &&
      s.commission > 0 &&
      (s.commission_type === "indefinite" ||
        (s.commission_type === "months" &&
          commissioned < (s.commission_months ?? 0)) ||
        (s.commission_type === "once" && commissioned === 0));
    if (!applies) return 0;
    commissioned++;
    return Math.min(s.commission, amount);
  });
}

// Un intento de registrar el pago: lee, decide en TS y escribe en un solo
// `batch` (ADR 0001). El insert del pago revalida lo leído (el Acuerdo y que
// las cubiertas sigan siendo las más antiguas por pagar; las comisiones ya
// pagadas solo cambian al pagar alguna de ellas) y la clave es `unique`;
// lo demás solo se aplica si ese pago existe. Devuelve el pago de la clave,
// o nada si otro cambio se cruzó (el llamador reintenta).
async function register(
  db: D1Database,
  id: string,
  key: string,
  body: CreatePayment,
  user: User,
) {
  const { sub, paid, unpaid, commissioned } = await read(db, id, key);
  if (!sub) {
    throw new HTTPException(404, { message: "Suscripción no encontrada" });
  }
  if (paid) {
    if (paid.subscription_id !== id) {
      throw conflict("La clave de idempotencia ya se usó");
    }
    return paid;
  }
  if (sub.status === "cancelled") {
    throw conflict("La suscripción está cancelada");
  }
  const covered = cover(unpaid, body.amount);
  const shares = commissions(sub, covered, commissioned);
  const paymentId = crypto.randomUUID();
  const at = new Date().toISOString();
  const applied = `exists (select 1 from payments where id = ?8)`;
  // El primer pago activa la suscripción: historial, to_activate restantes
  // a pending y estado, como `POST /:id/status`.
  const activation =
    sub.status === "pending"
      ? [
          ...history(db, id, { status: "active" }, { user, at }, applied,
            paymentId),
          db
            .prepare(
              `update installments set status = 'pending'
               where subscription_id = ?1 and status = 'to_activate'
                 and exists (select 1 from payments where id = ?2)`,
            )
            .bind(id, paymentId),
          db
            .prepare(
              `update subscriptions set status = 'active', updated_at = ?3
               where id = ?1 and status = 'pending'
                 and exists (select 1 from payments where id = ?2)`,
            )
            .bind(id, paymentId, at),
        ]
      : [];
  const results = await write(
    db.batch<Row>([
      db
        .prepare(
          `insert into payments (id, subscription_id, amount, paid_at, method,
             reference, receiver, partner_id, idempotency_key, created_by)
           select ?1, s.id, ?3, ?4, ?5, ?6, s.receiver, s.partner_id, ?7, ?8
           from subscriptions s
           where s.id = ?2 and ${version} = ?9
             and (select count(*) from installments
               where id in (select value from json_each(?10))
                 and status in ('to_activate', 'pending')) = ?11
             and (select count(*) from installments
               where subscription_id = s.id and due_date <= ?12
                 and status in ('to_activate', 'pending')) = ?11
           on conflict (idempotency_key) do nothing`,
        )
        .bind(
          paymentId,
          id,
          body.amount,
          body.paid_at,
          body.method,
          body.reference,
          key,
          user.id,
          sub.version,
          JSON.stringify(covered.map((i) => i.id)),
          covered.length,
          covered.at(-1)!.due_date,
        ),
      ...covered.map((installment, i) =>
        db
          .prepare(
            `update installments
             set status = 'paid', payment_id = ?1, commission_amount = ?2,
               agency_amount = amount - ?2
             where id = ?3 and status in ('to_activate', 'pending')
               and exists (select 1 from payments where id = ?1)`,
          )
          .bind(paymentId, shares[i], installment.id),
      ),
      ...activation,
      db.prepare("select * from payments where idempotency_key = ?").bind(key),
    ]),
  );
  const payment = results.at(-1)!.results[0] as Payment | undefined;
  // Otra petición registró esta clave primero: es la misma operación.
  if (payment && payment.id !== paymentId && payment.subscription_id !== id) {
    throw conflict("La clave de idempotencia ya se usó");
  }
  return payment;
}

// Intentos ante cambios cruzados (otro pago o un cambio de la suscripción
// entre la lectura y el `batch`). Cada intento vuelve a leer y decidir.
const attempts = 5;

// Paga las k mensualidades más antiguas (to_activate o pending) si `amount`
// es exactamente su suma. Mismas reglas y mensajes que `register_payment`.
const pay = factory.createMiddleware(async (c, next) => {
  const { id } = c.req.valid("param" as never) as { id: string };
  const key = (c.req.valid("header" as never) as Row)[
    "idempotency-key"
  ] as string;
  const body = c.req.valid("json" as never) as CreatePayment;
  const db = c.env.DB;
  // Ruta solo de admin: siempre hay sesión.
  const user = c.var.user as User;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const payment = await register(db, id, key, body, user);
    if (!payment) continue;
    const { results } = await db
      .prepare(
        "select * from installments where payment_id = ? order by due_date",
      )
      .bind(payment.id)
      .all<Row>();
    c.set("payment", { ...payment, installments: results });
    return next();
  }
  throw conflict("Inténtalo de nuevo.");
});

export const service = { factory, pay };
