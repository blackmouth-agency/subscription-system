// Wompi simulado para las pruebas e2e: el Worker de `serve:e2e` le habla en
// vez del sandbox (`WOMPI_API_URL`). Responde como el sandbox
// (docs/wompi.md): `POST /v1/payment_links`, `PATCH /v1/payment_links/<id>`
// y `GET /v1/transactions` paginado. Las pruebas agregan transacciones con
// `POST /__test/transactions` (las que el webhook no avisó).
// Uso: node fake-wompi.ts (puerto 8790).
import { createServer } from "node:http";

const fakeWompiUrl = "http://localhost:8790";

const transactions: Record<string, unknown>[] = [];

const server = createServer(async (req, res) => {
  let text = "";
  for await (const chunk of req) text += chunk;
  const body = text ? JSON.parse(text) : {};
  const url = new URL(req.url ?? "/", fakeWompiUrl);
  const json = (status: number, data: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };

  if (url.pathname === "/health") return json(200, { ok: true });
  if (url.pathname === "/__test/transactions" && req.method === "POST") {
    transactions.push(body);
    return json(201, body);
  }
  if (!req.headers.authorization?.startsWith("Bearer prv_")) {
    return json(401, { error: { type: "INVALID_ACCESS_TOKEN" } });
  }
  if (url.pathname === "/v1/payment_links" && req.method === "POST") {
    const id = `test_${crypto.randomUUID().slice(0, 8)}`;
    return json(201, { data: { id, ...body } });
  }
  if (url.pathname.startsWith("/v1/payment_links/") && req.method === "PATCH") {
    return json(200, { data: body });
  }
  if (url.pathname === "/v1/transactions" && req.method === "GET") {
    const page = Number(url.searchParams.get("page"));
    const size = Number(url.searchParams.get("page_size"));
    return json(200, {
      data: transactions.slice((page - 1) * size, page * size),
      meta: { page, page_size: size, total_results: transactions.length },
    });
  }
  json(404, { error: { type: "NOT_FOUND_ERROR" } });
});

server.listen(8790);
