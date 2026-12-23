import { z } from "zod";

// Filtro de la lista del admin: pendientes (aún se reintentan), entregados
// o fallidos (Lazefore los rechazó). Sin filtro, todos.
export const listNotifications = z.object({
  status: z.enum(["pending", "delivered", "failed"]).optional(),
});
export type ListNotifications = z.infer<typeof listNotifications>;
