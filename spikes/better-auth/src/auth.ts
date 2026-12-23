import { apiKey } from "@better-auth/api-key";
import { betterAuth } from "better-auth";
import type { Bindings } from "./env.ts";

// Better Auth por petición: los bindings de D1 y correo llegan en `env`.
// Los correos no se esperan (lo piden los docs de Better Auth para no
// filtrar por tiempo si el correo existe): van a `waitUntil`.
export function createAuth(
  env: Bindings,
  ctx: { waitUntil(promise: Promise<unknown>): void },
) {
  const send = (to: string, subject: string, text: string) =>
    ctx.waitUntil(
      env.EMAIL.send({ to, from: env.MAIL_FROM, subject, text })
        .catch((err) => console.error("Correo no enviado", err)),
    );

  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: 8,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, url }) {
        send(
          user.email,
          "Recupera tu clave",
          `Abre este enlace para elegir una clave nueva:\n${url}`,
        );
      },
    },
    emailVerification: {
      sendOnSignUp: true,
      async sendVerificationEmail({ user, url }) {
        send(
          user.email,
          "Confirma tu correo",
          `Abre este enlace para confirmar tu correo:\n${url}`,
        );
      },
    },
    // Las claves solo las emite el admin desde /api/admin/api-keys: se
    // cierran las rutas HTTP del plugin para que nadie cree las suyas.
    // Uso por clave contado en su fila de D1. El plugin trae 10 al día.
    plugins: [
      apiKey({
        apiKeyHeaders: "x-api-key",
        rateLimit: { timeWindow: 60_000, maxRequests: 60 },
      }),
    ],
    disabledPaths: [
      "/api-key/create",
      "/api-key/update",
      "/api-key/delete",
      "/api-key/list",
      "/api-key/get",
      "/api-key/verify",
      "/api-key/delete-all-expired-api-keys",
    ],
    // En memoria no sirve: cada isolate tendría su propio contador. En D1
    // lo comparten todas las instancias (una escritura por petición).
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: { "/sign-in/email": { window: 60, max: 5 } },
    },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
  });
}
