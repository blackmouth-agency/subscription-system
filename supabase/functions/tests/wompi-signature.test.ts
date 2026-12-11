import { assert, assertEquals } from "@std/assert";
import { verifyWompiEvent, wompiChecksum } from "../_shared/wompi-signature.ts";

const event = {
  data: {
    transaction: {
      id: "1234-1610641025-49201",
      status: "APPROVED",
      amount_in_cents: 4490000,
    },
  },
  signature: {
    properties: [
      "transaction.id",
      "transaction.status",
      "transaction.amount_in_cents",
    ],
    checksum: "",
  },
  timestamp: 1530291411,
};
const secret = "test_events_x";

Deno.test("checksum concatena propiedades, timestamp y secreto", async () => {
  const hex = await wompiChecksum(event, secret);
  assertEquals(hex.length, 64);
  assert(
    await verifyWompiEvent({
      ...event,
      signature: { ...event.signature, checksum: hex.toLowerCase() },
    }, secret),
  );
});

Deno.test("rechaza monto alterado o secreto distinto", async () => {
  const checksum = await wompiChecksum(event, secret);
  const signed = { ...event, signature: { ...event.signature, checksum } };
  const tampered = structuredClone(signed);
  (tampered.data.transaction as { amount_in_cents: number })
    .amount_in_cents = 1;
  assert(!(await verifyWompiEvent(tampered, secret)));
  assert(!(await verifyWompiEvent(signed, "otro")));
});
