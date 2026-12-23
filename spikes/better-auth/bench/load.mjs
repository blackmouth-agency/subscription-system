// Registra o inicia sesión con N usuarios `bench-<run>-<i>@economia.test`
// contra un Worker (local o desplegado). Uso:
//   node bench/load.mjs <base-url> sign-up|sign-in <run> [n] [pausa-ms]
// Entre `sign-up` y `sign-in` hay que confirmar los correos por SQL (ver
// README). La pausa evita el rate limit: el Worker cuenta por IP real
// (`cf-connecting-ip`), 3 por 10 s en registro y 5 por minuto en inicio.
const [base, phase, run, n = "10", pause = "0"] = process.argv.slice(2);
if (!base || !["sign-up", "sign-in"].includes(phase) || !run) {
  console.error("uso: load.mjs <base-url> sign-up|sign-in <run> [n] [ms]");
  process.exit(2);
}

const password = "clave-larga-de-prueba-1";
const statuses = {};
for (let i = 0; i < Number(n); i++) {
  const email = `bench-${run}-${i}@economia.test`;
  const body = phase === "sign-up"
    ? { name: "Bench", email, password }
    : { email, password };
  const response = await fetch(`${base}/api/auth/${phase}/email`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: base,
      // Solo cuenta en local: Cloudflare la reemplaza por la IP real.
      "cf-connecting-ip": `10.9.${Math.floor(i / 256)}.${i % 256}`,
    },
    body: JSON.stringify(body),
  });
  await response.arrayBuffer();
  statuses[response.status] = (statuses[response.status] ?? 0) + 1;
  if (Number(pause)) await new Promise((r) => setTimeout(r, Number(pause)));
}
console.log(JSON.stringify({ phase, run, n: Number(n), statuses }));
