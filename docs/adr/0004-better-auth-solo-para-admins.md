# Better Auth solo para los administradores

Better Auth corre en el Worker sobre D1 y atiende solo a los administradores
(decisión Q32): inicio y cierre de sesión, recuperación y cambio de clave,
con cookie en el mismo origen. No hay registro público: el alta es por SQL
(`npm run admin:create -w worker`) y el admin elige su contraseña con el
enlace de recuperación. Solo se montan las rutas de `authRoutes`; el resto
da 404. Se eligió así porque los usuarios quedan en la misma base que los
datos, sin costo por usuario ni lock-in, y el rol sigue asignándose solo
por SQL (tabla `admins`).

## Considered Options

- **Clerk o Auth0:** menos código de auth, pero usuarios fuera de la base,
  roles por metadata y lock-in.
- **Cloudflare Access:** cubre el acceso, no la recuperación ni el cambio
  de clave; sirve como complemento, no como reemplazo.

## Consequences

- Lazefore no es un usuario de Better Auth: usa una clave de API propia
  (ADR 0002).
- Colaboradores y portal de Clientes, cuando lleguen, necesitan su propio
  diseño de roles y quizá más rutas de Better Auth.
- Si cambian plugins u opciones de Better Auth, su esquema se regenera en
  una migración nueva.
- Las mutaciones con cookie exigen el `Origin` del portal además de
  `SameSite=Lax`.
