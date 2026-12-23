// Lazefore simulado para las pruebas e2e: el Worker de `serve:e2e` le manda
// los avisos `charge.paid` (`LAZEFORE_EVENTS_URL`) en vez de al real.
// Guarda cada aviso con su firma y responde 200, o el estado que una prueba
// pidió para su pedido (`POST /__test/responses`). Las pruebas leen lo
// recibido con `GET /__test/deliveries?order=<pedido>`.
// Uso: node fake-lazefore.ts (puerto 8791).
import { createServer } from "node:http";

const fakeLazeforeUrl = "http://localhost:8791";

type Delivery = { signature: string | undefined; raw: string; body: any };
const deliveries: Delivery[] = [];
const responses = new Map<string, number>();

const server = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const url = new URL(req.url ?? "/", fakeLazeforeUrl);
  const json = (status: number, data: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(data));
  };

  if (url.pathname === "/health") return json(200, { ok: true });
  if (url.pathname === "/__test/responses" && req.method === "POST") {
    const { order, status } = JSON.parse(raw);
    responses.set(order, status);
    return json(201, { order, status });
  }
  if (url.pathname === "/__test/deliveries" && req.method === "GET") {
    const order = url.searchParams.get("order");
    return json(200, deliveries.filter(
      (d) => d.body.data?.external_order_id === order,
    ));
  }
  if (url.pathname === "/api/payments/events" && req.method === "POST") {
    const body = JSON.parse(raw);
    const signature = req.headers["x-economia-signature"];
    deliveries.push({ signature: signature as string | undefined, raw, body });
    const status = responses.get(body.data?.external_order_id) ?? 200;
    return json(status, { received: status === 200 });
  }
  json(404, { error: "not found" });
});

server.listen(8791);
