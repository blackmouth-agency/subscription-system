# Economía usa D1 y la lógica del dinero vive en el Worker

Economía deja Supabase y pasa a Cloudflare con D1 como base de datos. D1 no
tiene transacciones interactivas ni `select … for update`, así que la lógica
del dinero deja las RPC `plpgsql` y vive en el Worker: cada registro de dinero
se escribe en un solo `batch` (se aplica completo o no se aplica), con
condiciones de estado en las sentencias (`where status = 'pending'`) y
restricciones `unique` que hacen idempotentes los reintentos. Se eligió así
porque el spike lo demostró en local (#60) y contra D1 remota (#68, 5/5
corridas): un reintento, dos confirmaciones simultáneas o un fallo a mitad no
duplican un Pago ni dejan un Reparto parcial.

## Considered Options

- **Postgres fuera de Supabase (Neon u otro, vía Hyperdrive):** conserva las
  RPC y `for update`, pero agrega un proveedor y un costo que no hacen falta
  si D1 cumple.
- **Serializar por entidad con Durable Objects:** más control de la
  concurrencia, pero más piezas; queda como opción si un flujo necesita leer y
  decidir entre sentencias dentro de la misma operación.

## Consequences

- Un flujo de dinero no puede leer un valor y decidir a mitad de la
  operación: las lecturas van antes del `batch` y el `batch` revalida con
  condiciones y `unique`.
- Cada flujo de dinero lleva pruebas de reintento, concurrencia y fallo a
  mitad, como las del spike.
- Sin RLS: la autorización pasa a middlewares de Hono, y los permisos se
  prueban por ruta.
- La regla de `AGENTS.md` «Dinero: la lógica va en una RPC plpgsql» se
  reemplazó por esta ADR en el corte a Workers (#81).
