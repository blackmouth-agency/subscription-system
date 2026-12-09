// Spike HU 13: solo verifica la firma y registra. Se borra al terminar.
import { verifyWompiEvent } from "./signature.ts";

Deno.serve(async (req) => {
  const secret = Deno.env.get("WOMPI_EVENTS_SECRET");
  if (!secret) return new Response("sin secreto", { status: 500 });
  try {
    const event = await req.json();
    const ok = await verifyWompiEvent(event, secret);
    const tx = event?.data?.transaction;
    console.log(JSON.stringify({
      ok,
      event: event?.event,
      id: tx?.id,
      status: tx?.status,
      link: tx?.payment_link_id,
    }));
    return new Response(ok ? "ok" : "bad signature", { status: ok ? 200 : 401 });
  } catch {
    return new Response("bad request", { status: 400 });
  }
});
