# Spike: Better Auth en el Worker con D1 (#69)

Prototipo aislado de Hono + Better Auth 1.7.31 + D1 local que cubre lo que
hoy hace Supabase Auth para Economía. No se despliega, no envía correos y
no toca Supabase ni Wompi. Corre en workerd con D1 local (Miniflare)
mediante `@cloudflare/vitest-plugin`, igual que `spikes/d1-local`.

```sh
cd spikes/better-auth
npm ci
npm test        # pruebas
npm run check   # tipos (genera worker-configuration.d.ts)
npm run bench   # CPU local (Linux; levanta `wrangler dev` local)
```

## Qué cubre

Las pruebas hablan con el Worker por HTTP (`worker.fetch`). Fuera de eso
solo usan dos cosas: el doble del binding `EMAIL` (la misma firma `send()`
de Cloudflare Email Service, que guarda los correos en memoria) y SQL
directo en D1 para asignar roles, porque así se asignan.

- **Registro y confirmación** (`test/auth.test.ts`):
  `POST /api/auth/sign-up/email` manda «Confirma tu correo». Antes de
  confirmar, el inicio de sesión da 403. El enlace del correo confirma.
  Después `sign-in` da la cookie, `get-session` devuelve al usuario y
  `sign-out` invalida la sesión.
- **Recuperación de clave**: `request-password-reset` manda «Recupera tu
  clave». El enlace redirige al portal con `?token=`. `reset-password` cambia
  la clave y revoca las sesiones abiertas. La clave vieja da 401 y la nueva
  entra. Con un correo que no existe responde igual, 200, sin enviar nada.
- **Roles** (`test/roles.test.ts`): las tablas `admins` y `managers` se
  escriben solo por SQL; ninguna ruta las toca. `requireRole` responde 401
  sin sesión y 403 sin el rol. `GET /api/charges` es para admin o manager.
  Emitir claves es solo para el admin.
- **Lazefore con clave de API** (`test/lazefore.test.ts`): el admin emite
  la clave (`POST /api/admin/api-keys`) para un usuario de servicio con rol
  manager. Lazefore crea el Cobro único con `x-api-key`
  (`POST /api/charges`), con un cobro por pedido. Responde 401 a una clave
  inventada, a una revocada (`POST /api/admin/api-keys/:id/revoke`) o si
  no hay clave, aunque haya sesión. Responde 403 si el dueño de la clave no
  tiene rol. Un usuario no puede crearse claves con las rutas HTTP del
  plugin: dan 404 porque están en `disabledPaths`. Cada clave admite 60
  usos por minuto; el siguiente da 429.
- **Rate limit persistente** (`test/rate-limit.test.ts`): se guarda en la
  tabla `rateLimit` de D1 (`storage: "database"`). El sexto intento de
  inicio de sesión de una IP en un minuto da 429 con `X-Retry-After`. Un
  contador que otra instancia dejó en D1 frena también a esta. Con
  `storage: "memory"`, esta última prueba falla (comprobado).

Mutaciones comprobadas: sin la revocación, sin `disabledPaths` o con el
rate limit en memoria, falla la prueba correspondiente.

## CPU

### Local (`npm run bench`, n = 20–50, Ryzen 7 250, 2026-12-22)

| Medición | ms de CPU por petición |
|---|---|
| scrypt de Better Auth en Node, hash (p50) | 95–207 (varía con la frecuencia de la CPU) |
| scrypt en Node, verificación (p50) | 92–96 |
| `sign-up` completo en workerd (`wrangler dev` local) | 86–90 |
| `sign-in` completo en workerd | 78–85 |
| `get-session` sin cookie (sin hash) | 12 |

La medición en workerd suma la CPU (`/proc`) de los procesos `workerd` de
`wrangler dev` y la divide por las peticiones. Incluye la D1 local, que corre
en el mismo proceso, así que es una cota superior. Conclusión: registro e
inicio de sesión cuestan unas 8 o 9 veces el límite de 10 ms del plan Free.
Incluso una petición sin hash anda cerca de ese límite. Hace falta Workers
Paid, como se acordó (Q20). Tamaño del Worker: 2,9 MiB, 494 KiB en gzip
(`wrangler deploy --dry-run`).

### Desplegada (preparada, no ejecutada)

Necesita la cuenta del ensayo (Q21) y la corre una persona.
`bench/cpu-deployed.sh` explica los pasos: crear la D1, aplicar las
migraciones, poner el secreto, desplegar, medir y borrar. Lanza
`wrangler tail --format json`, que trae `cpuTime` y `outcome` por
petición, y hace N registros y N inicios de sesión con pausas para no
chocar con el rate limit. Entre registro e inicio confirma los correos por
SQL. `bench/summary.mjs` da p50, p90 y máximo por ruta. En Free se espera
que `outcome` sea `exceededCpu` en registro e inicio de sesión; ese
resultado también responde la pregunta.

## Hallazgos

- D1 nativo: `database: env.DB`, sin adaptador. El esquema
  (`migrations/0001_auth.sql`) sale de `getMigrations` con las mismas
  opciones que usa `src/auth.ts`. Al cambiar plugins u opciones hay que
  regenerarlo.
- `scrypt` usa el `node:crypto` nativo de workerd (`@better-auth/utils`
  0.5.3, condición `workerd`). No es el JS puro del bug de 4–5 s. Requiere
  `nodejs_compat`.
- Better Auth se crea por petición, porque los bindings llegan en `env`. El
  costo queda dentro de los 12 ms de `get-session`.
- Correos: se envían en `ctx.waitUntil` sin esperar respuesta, como
  recomiendan los docs para no filtrar por tiempo si el correo existe. Si
  el envío falla, solo queda en el log.
- El plugin de claves de API trae por defecto **10 usos por clave al día**.
  Lazefore se quedaría sin cobros a media mañana. Aquí se configuraron 60
  por minuto. El contador vive en la fila de la clave en D1.
- El plugin expone rutas HTTP para que cualquier usuario con sesión cree,
  liste o borre sus claves. Se cierran con `disabledPaths` y las claves las
  emite solo el admin desde una ruta propia. La clave en claro se devuelve
  una sola vez; D1 guarda su hash.
- Una clave hereda el rol de su dueño, que se consulta en cada petición.
  Quitarle el rol al usuario de servicio corta la clave sin revocarla.
  Solo `POST /api/charges` acepta claves: las rutas del portal no las
  aceptan, aunque el dueño sea admin.
- Rate limit en D1: es atómico con `update … where count < max`, pero
  cada petición a `/api/auth/*` escribe en D1, incluida `get-session`. Esto
  suma escrituras facturables y latencia.
- La IP sale de `cf-connecting-ip`. En Cloudflare la pone la red y no se
  puede falsificar. En `wrangler dev` sí la manda el cliente: la carga
  local la usa para no chocar con el límite.

## Riesgos

- **CPU:** registro e inicio de sesión necesitan Workers Paid. En Free
  fallarían o dependerían de la reserva de CPU de las peticiones baratas.
  Falta confirmarlo con la medición desplegada.
- **Correo:** Email Sending está en beta y en Free solo envía a direcciones
  verificadas. Sin un outbox, un correo de confirmación o de recuperación
  que falle se pierde: el usuario tiene que pedirlo de nuevo
  (`send-verification-email` o `request-password-reset`). Plantillas solo
  en texto.
- **Seguridad operativa nuestra:** hay que seguir los advisories de Better
  Auth, rotar `BETTER_AUTH_SECRET` (invalida las sesiones) y actualizar.
  Aquí no se usa caché de sesión en cookie ni almacenamiento secundario, que
  son la condición de `GHSA-fvxx-76fc-893x`: cada `get-session` lee D1.
- **Acoplamiento al esquema del plugin:** la revocación busca al dueño con
  SQL sobre `apikey`. La prueba de persistencia siembra el contador con el
  formato de clave `<ip>|<ruta>` de la 1.7. Una actualización mayor puede
  romper los dos.
- **Sin RLS:** cada ruta nueva debe montar `requireRole` o
  `requireApiKey`. Nada en D1 lo impide si se olvida.
- **No cubierto:** cambio de correo y de clave con la clave actual,
  borrado de cuenta, aceptación de documentos legales al registrarse, MFA,
  CORS y `trustedOrigins` si el portal va en otro origen, y migración de
  hashes bcrypt (no hace falta: el arranque es limpio, sin migrar cuentas).
