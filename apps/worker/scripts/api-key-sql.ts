import { keyHash } from "../src/shared/key-hash.ts";

// SQL del alta de una clave de API de Lazefore. La clave se muestra una
// sola vez; la base guarda solo su SHA-256 (`keyHash`). Lo usan
// scripts/create-api-key.ts y las pruebas.

export async function createApiKeySql({ name }: { name: string }) {
  if (!name.trim()) throw new Error("Falta el nombre de la clave");
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const key = `eco_${btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}`;
  const id = crypto.randomUUID();
  const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const sql = `insert into api_keys (id, name, role, key_hash) values (${
    literal(id)
  }, ${literal(name.trim())}, 'lazefore', ${literal(await keyHash(key))});`;
  return { id, key, sql };
}
