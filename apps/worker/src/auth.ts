import { betterAuth } from "better-auth";
import type { Bindings } from "./env.ts";

// Better Auth por petición: los bindings de D1 y correo llegan en `env`.
// Solo administradores: sin registro público (el alta es por SQL, ver
// scripts/create-admin.ts). Los correos no se esperan (así lo piden los
// docs de Better Auth para no revelar por tiempo si el correo existe): van
// a `waitUntil`; si fallan, quedan en el log y el usuario los pide de nuevo.
export function createAuth(
  env: Bindings,
  ctx: { waitUntil(promise: Promise<unknown>): void },
) {
  return betterAuth({
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    trustedOrigins: env.TRUSTED_ORIGINS?.split(",") ?? [],
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 8,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, url }) {
        await env.EMAIL.send({
          to: user.email,
          from: env.MAIL_FROM,
          subject: "Recupera tu contraseña",
          text: `Abre este enlace para elegir una contraseña nueva:\n${url}`,
        });
      },
    },
    // En memoria no sirve: cada isolate tendría su propio contador. En D1
    // lo comparten todas las instancias (una escritura por petición).
    rateLimit: {
      enabled: true,
      storage: "database",
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 60, max: 3 },
      },
    },
    advanced: {
      ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] },
      backgroundTasks: { handler: (promise) => ctx.waitUntil(promise) },
    },
  });
}
