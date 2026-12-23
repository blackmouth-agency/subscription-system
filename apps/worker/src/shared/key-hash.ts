// SHA-256 en hex de una clave de API: la base guarda solo esto. Lo usan el
// Worker al verificar la clave y scripts/api-key-sql.ts al darla de alta.
// Web Crypto: corre igual en Node y en workerd.
export async function keyHash(key: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(key),
  );
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
