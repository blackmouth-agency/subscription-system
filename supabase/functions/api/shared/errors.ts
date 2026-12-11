import { HTTPException } from "hono/http-exception";

export const internalError = () =>
  new HTTPException(500, { message: "Error interno." });

// Errores de las RPC: 42501 sin acceso, P0002 no existe, P0001 regla de
// negocio (conflicto) y 23514 viola un check. Otro código es un 500.
const statusByCode: Record<string, 400 | 403 | 404 | 409> = {
  "42501": 403,
  P0002: 404,
  P0001: 409,
  "23514": 400,
};

export function rpcError(error: { code?: string; message: string }) {
  const status = statusByCode[error.code ?? ""];
  if (!status) {
    console.error(error);
    return internalError();
  }
  return new HTTPException(status, {
    message: status === 400 ? "Datos inválidos." : error.message,
  });
}
