import { isAxiosError } from "axios";
import { api } from "./api";

// Acceso contra el Worker: Better Auth en `/api/auth` y el rol en `/api/me`.
// Cada función devuelve el código del error (el de Better Auth o el estado
// HTTP) o "" si salió bien; la page decide el mensaje.

export type Me = { id: string; email: string; name: string };

// Quién tiene la sesión: el admin, "forbidden" (sesión sin el rol) o null
// (sin sesión).
export async function fetchMe(): Promise<Me | "forbidden" | null> {
  try {
    const { data } = await api.get<{ user: Me }>("/me");
    return data.user;
  } catch (error) {
    const status = isAxiosError(error) ? error.response?.status : undefined;
    if (status === 401) return null;
    if (status === 403) return "forbidden";
    throw error;
  }
}

async function post(path: string, body: object = {}): Promise<string> {
  try {
    await api.post(`/auth${path}`, body);
    return "";
  } catch (error) {
    if (!isAxiosError(error)) throw error;
    return error.response?.data?.code ?? String(error.response?.status);
  }
}

export const signIn = (email: string, password: string) =>
  post("/sign-in/email", { email, password });

export const signOut = () => post("/sign-out");

// El correo trae un enlace que vuelve al portal en `/nueva-contrasena`.
export const requestPasswordReset = (email: string) =>
  post("/request-password-reset", {
    email,
    redirectTo: `${window.location.origin}/nueva-contrasena`,
  });

export const resetPassword = (token: string, newPassword: string) =>
  post("/reset-password", { token, newPassword });

// Cierra las demás sesiones abiertas de la cuenta.
export const changePassword = (currentPassword: string, newPassword: string) =>
  post("/change-password", {
    currentPassword,
    newPassword,
    revokeOtherSessions: true,
  });
