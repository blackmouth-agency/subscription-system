import { z } from "zod";

// Clave de API para un servicio (Lazefore). El dueño es un usuario con rol
// asignado por SQL; la clave hereda ese rol.
export const issueKey = z.object({
  userId: z.string().min(1),
  name: z.string().trim().min(1).max(64),
});

export const keyParam = z.object({ id: z.string().min(1) });
