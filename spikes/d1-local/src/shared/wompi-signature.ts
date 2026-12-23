// La misma verificación de firma que tenía la función `api` de Supabase
// (retirada en #81); el Worker la porta en apps/worker/src/shared/wompi.ts.
type WompiEvent = {
  data: Record<string, unknown>;
  signature: { properties: string[]; checksum: string };
  timestamp: number;
};

const byPath = (data: unknown, path: string) =>
  path.split(".").reduce<unknown>(
    (o, k) => (o as Record<string, unknown> | undefined)?.[k],
    data,
  );

export async function wompiChecksum(event: WompiEvent, secret: string) {
  const raw = event.signature.properties.map((p) => byPath(event.data, p))
    .join("") + event.timestamp + secret;
  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(raw),
  );
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
}

export async function verifyWompiEvent(event: WompiEvent, secret: string) {
  return (await wompiChecksum(event, secret)) ===
    event.signature.checksum.toUpperCase();
}
