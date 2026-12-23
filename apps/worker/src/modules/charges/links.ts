import { HTTPException } from "hono/http-exception";
import type { Bindings } from "../../env.ts";
import { isoNow } from "../../shared/dates.ts";
import {
  createPaymentLink,
  deactivatePaymentLink,
} from "../../shared/wompi.ts";

// Enlaces de pago de Wompi de un cobro único (`charge_links`).

type Reserved = {
  id: string;
  amount: number;
  currency: string;
  expires_at: string;
  redirect_url: string | null;
};

type ChargeRef = { id: string; concept: string; external_order_id: string };

// Deja el cobro con un enlace vigente si sigue pending. Lo decide la base
// en un `batch` de sentencias condicionales (ADR 0001), así que dos
// solicitudes a la vez no crean dos enlaces:
// - retira los vigentes que ya vencieron y da por fallidas las reservas
//   `creating` de más de 2 minutos (una solicitud que murió a mitad);
// - reserva uno nuevo que vence en dos horas si el cobro está pending y no
//   tiene uno en curso ni vigente (el índice único parcial lo respalda);
// - `busy`: otra solicitud lo está creando en este momento;
// - `deactivate`: retirados que falta desactivar en Wompi.
// Luego desactiva esos en Wompi (si falla, se reintenta en la próxima
// solicitud) y crea el reservado: queda `active`, o `failed` y 502 si Wompi
// falló (reintentar con la misma clave es seguro).
export async function ensureLink(env: Bindings, charge: ChargeRef) {
  const db = env.DB;
  const id = crypto.randomUUID();
  const [, , , reserved, busy, deactivate] = await db.batch<
    Record<string, unknown>
  >([
    db.prepare(`update charge_links set status = 'inactive'
      where charge_id = ?1 and status = 'active' and expires_at <= ${isoNow}`)
      .bind(charge.id),
    db.prepare(`update charge_links set status = 'failed'
      where charge_id = ?1 and status = 'creating'
        and created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-2 minutes')`)
      .bind(charge.id),
    db.prepare(`insert into charge_links (id, charge_id, amount, currency,
        expires_at, redirect_url)
      select ?1, c.id, c.amount, c.currency,
        strftime('%Y-%m-%dT%H:%M:%S.000Z', 'now', '+2 hours'), c.redirect_url
      from charges c
      where c.id = ?2 and c.status = 'pending'
        and not exists (select 1 from charge_links
          where charge_id = c.id and status in ('creating', 'active'))
      on conflict do nothing`).bind(id, charge.id),
    db.prepare(`select id, amount, currency, expires_at, redirect_url
      from charge_links where id = ?1`).bind(id),
    db.prepare(`select 1 from charge_links
      where charge_id = ?1 and status = 'creating' and id <> ?2`)
      .bind(charge.id, id),
    db.prepare(`select id, wompi_link_id from charge_links
      where charge_id = ?1 and status = 'inactive'
        and wompi_deactivated_at is null
      order by created_at`).bind(charge.id),
  ]);

  await deactivateLinks(
    env,
    deactivate.results as { id: string; wompi_link_id: string }[],
  );

  const link = reserved.results[0] as Reserved | undefined;
  if (link) {
    await createLink(env, charge, link);
  } else if (busy.results.length > 0) {
    await waitForLink(db, charge.id);
  }
}

async function deactivateLinks(
  env: Bindings,
  links: { id: string; wompi_link_id: string }[],
) {
  const done = await Promise.all(
    links.map(async ({ id, wompi_link_id }) => {
      try {
        await deactivatePaymentLink(env, wompi_link_id);
        return id;
      } catch (error) {
        console.error(error);
        return null;
      }
    }),
  );
  const ids = done.filter((id) => id !== null);
  if (ids.length === 0) return;
  await env.DB.prepare(`update charge_links set wompi_deactivated_at = ${isoNow}
    where id in (select value from json_each(?1)) and status = 'inactive'
      and wompi_deactivated_at is null`)
    .bind(JSON.stringify(ids)).run();
}

async function createLink(env: Bindings, charge: ChargeRef, link: Reserved) {
  let created: { id: string; url: string } | null = null;
  try {
    created = await createPaymentLink(env, {
      name: charge.concept,
      description: `Pedido ${charge.external_order_id}`,
      amountInCents: link.amount * 100,
      currency: link.currency,
      expiresAt: link.expires_at,
      sku: charge.id,
      redirectUrl: link.redirect_url,
    });
  } catch (error) {
    console.error(error);
  }
  await finishLink(env.DB, link.id, created);
  if (!created) {
    throw new HTTPException(502, {
      message: "No se pudo generar el enlace de pago. Intenta de nuevo.",
    });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Otra solicitud está creando el enlace: se espera (hasta 5 s) a que
// termine.
async function waitForLink(db: D1Database, chargeId: string) {
  for (let i = 0; i < 20; i++) {
    await sleep(250);
    const creating = await db.prepare(`select 1 from charge_links
      where charge_id = ?1 and status = 'creating'`).bind(chargeId).first();
    if (!creating) return;
  }
}

// Registra lo que respondió Wompi para un enlace reservado: con id, queda
// vigente; sin id, fallido. Si la reserva ya se dio por abandonada
// (`failed`), el enlace que Wompi sí creó queda retirado para desactivarlo.
async function finishLink(
  db: D1Database,
  id: string,
  created: { id: string; url: string } | null,
) {
  if (!created) {
    await db.prepare(`update charge_links set status = 'failed'
      where id = ?1 and status = 'creating'`).bind(id).run();
    return;
  }
  await db.prepare(`update charge_links
    set status = case status when 'creating' then 'active' else 'inactive' end,
      wompi_link_id = ?2, url = ?3
    where id = ?1 and status in ('creating', 'failed')`)
    .bind(id, created.id, created.url).run();
}

// Enlace vigente del cobro (sin vencer y con el cobro pending) o null.
export const currentLinkSql = `(select json_object('id', l.id, 'url', l.url,
    'expires_at', l.expires_at)
  from charge_links l
  where l.charge_id = c.id and l.status = 'active'
    and l.expires_at > ${isoNow} and c.status = 'pending')`;
