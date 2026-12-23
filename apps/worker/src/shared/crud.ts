import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { createFactory } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { z, type ZodType } from "zod";
import { isoNow } from "./dates.ts";
import { type Env, requireRole } from "./roles.ts";

type Row = Record<string, unknown>;
type CrudEnv = Env & { Variables: { rows: Row[]; row: Row } };

export const idParam = z.object({ id: z.uuid() });

// D1 guarda los booleanos como 0/1; la API los devuelve como booleanos.
const fromDb = (booleans: string[]) => (row: Row) => {
  for (const column of booleans) row[column] = row[column] === 1;
  return row;
};
const toDb = (body: Row) =>
  Object.values(body).map((v) => (typeof v === "boolean" ? +v : v));

// Un `check` de la tabla que zod dejó pasar: 400 como los de zod.
export async function write<T>(query: Promise<T>) {
  try {
    return await query;
  } catch (error) {
    if (String(error).includes("CHECK constraint failed")) {
      throw new HTTPException(400, { message: "Datos inválidos." });
    }
    throw error;
  }
}

// `execute` de una tabla del catálogo: lista (por nombre), crea y edita.
// `notFound` es el mensaje del 404 al editar; `booleans`, las columnas 0/1.
// Las columnas que se escriben son las claves del cuerpo ya validado por zod.
export function crudService(
  { table, notFound, booleans = [] }: {
    table: string;
    notFound: string;
    booleans?: string[];
  },
) {
  const factory = createFactory<CrudEnv>();
  const toJson = fromDb(booleans);

  const list = factory.createMiddleware(async (c, next) => {
    const { results } = await c.env.DB
      .prepare(`select * from ${table} order by name collate nocase, id`)
      .all<Row>();
    c.set("rows", results.map(toJson));
    await next();
  });

  const create = factory.createMiddleware(async (c, next) => {
    const fields = c.req.valid("json" as never) as Row;
    const body = { id: crypto.randomUUID(), ...fields };
    const columns = Object.keys(body);
    const row = await write(
      c.env.DB.prepare(
        `insert into ${table} (${columns.join(", ")})
         values (${columns.map(() => "?").join(", ")}) returning *`,
      ).bind(...toDb(body)).first<Row>(),
    );
    c.set("row", toJson(row!));
    await next();
  });

  const update = factory.createMiddleware(async (c, next) => {
    const { id } = c.req.valid("param" as never) as { id: string };
    const body = c.req.valid("json" as never) as Row;
    const sets = Object.keys(body).map((column) => `${column} = ?`);
    const row = await write(
      c.env.DB.prepare(
        `update ${table}
         set ${sets.join(", ")},
           updated_at = ${isoNow}
         where id = ? returning *`,
      ).bind(...toDb(body), id).first<Row>(),
    );
    if (!row) throw new HTTPException(404, { message: notFound });
    c.set("row", toJson(row));
    await next();
  });

  return { factory, list, create, update };
}

// `GET /`, `POST /` y `PATCH /:id`, solo admins:
// validate -> requireRole -> execute -> respond.
export function crudRoutes(
  service: ReturnType<typeof crudService>,
  schemas: { create: ZodType; update: ZodType },
) {
  const { factory } = service;
  const admin = requireRole("admin");
  return new Hono<CrudEnv>()
    .get(
      "/",
      admin,
      service.list,
      ...factory.createHandlers((c) => c.json(c.var.rows)),
    )
    .post(
      "/",
      zValidator("json", schemas.create),
      admin,
      service.create,
      ...factory.createHandlers((c) => c.json(c.var.row, 201)),
    )
    .patch(
      "/:id",
      zValidator("param", idParam),
      zValidator("json", schemas.update),
      admin,
      service.update,
      ...factory.createHandlers((c) => c.json(c.var.row)),
    );
}
