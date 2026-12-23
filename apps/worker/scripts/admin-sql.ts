// SQL del alta de un admin: crea el usuario con el correo ya confirmado y
// le da el rol. Sin contraseña: el admin la elige con «¿Olvidaste tu
// contraseña?» en el portal, que es también como la recupera.
// Lo usan scripts/create-admin.ts y las pruebas.
export function createAdminSql({ email, name }: { email: string; name: string }) {
  if (!/^[^\s@']+@[^\s@']+\.[^\s@']+$/.test(email)) {
    throw new Error(`Correo inválido: ${email}`);
  }
  const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
  const now = `strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`;
  return [
    `insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") values (lower(hex(randomblob(16))), ${literal(name)}, ${literal(email.toLowerCase())}, 1, ${now}, ${now}) on conflict (email) do nothing;`,
    `insert into admins (user_id) select id from "user" where email = ${literal(email.toLowerCase())} on conflict do nothing;`,
  ].join("\n");
}
