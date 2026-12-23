# Lazefore usa una clave de API propia, no el plugin de Better Auth

Lazefore crea y consulta Cobros únicos con `x-api-key`. La clave vive en una
tabla propia (`api_keys`): se da de alta y se revoca solo por SQL, como los
roles, y la base guarda solo su SHA-256. `requireRole` la acepta si su rol
está entre los de la ruta y cuenta las peticiones en D1 (`api_key_usage`,
60 por minuto, decisión Q30). Se eligió así porque es una sola clave de
servicio, sin usuario ni sesión: el plugin `@better-auth/api-key` traía
expiración, «sesión desde la clave» y su propio esquema, que no hacían
falta, y ataba la credencial de Lazefore a las migraciones de Better Auth.

## Considered Options

- **Plugin `@better-auth/api-key`:** verificación y rate limit hechos, pero
  más esquema y superficie; la clave quedaría ligada a un usuario.
- **Usuario y clave de Lazefore con sesión o `bearer`:** lo que había en
  Supabase; mezcla una máquina con los usuarios y el doc de `bearer` pide
  usarlo con cuidado.

## Consequences

- Alta (`npm run api-key:create -w worker`) y revocación por SQL; sin
  rotación automática ni expiración.
- El límite es una ventana fija por minuto: en el cambio de minuto pueden
  pasar hasta 120 en pocos segundos y cuentan también las respuestas 403.
- Con `x-api-key`, `GET /api/charges/:id` solo devuelve los cobros que creó
  esa clave.
