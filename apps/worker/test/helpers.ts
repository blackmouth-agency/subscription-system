import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { createAdminSql } from "../scripts/admin-sql.ts";
import worker from "../src/index.ts";

export type Mail = { to: string; subject: string; text: string };

// Doble del binding `send_email` de Cloudflare Email Service: misma firma
// `send()`, pero guarda los correos en memoria.
export function mailbox() {
  const sent: Mail[] = [];
  const binding = {
    async send({ to, subject, text }: Mail) {
      sent.push({ to, subject, text });
      return { messageId: crypto.randomUUID() };
    },
  };
  // Último enlace enviado a `to`.
  const linkTo = (to: string) => {
    const mail = sent.findLast((m) => m.to === to);
    const url = mail?.text.match(/https?:\/\/\S+/)?.[0];
    if (!url) throw new Error(`sin enlace para ${to}`);
    return url;
  };
  return { sent, binding, linkTo };
}

export type Mailbox = ReturnType<typeof mailbox>;

// Una IP distinta por prueba: el rate limit cuenta por IP.
export const newIp = () => `10.${rand()}.${rand()}.${rand()}`;
const rand = () => Math.floor(Math.random() * 256);

export const newEmail = () => `u-${crypto.randomUUID()}@economia.test`;

// Una petición al Worker como la haría el portal (mismo origen, salvo otro
// `origin`; null = sin cabecera). Espera también lo que el Worker deja en
// `waitUntil` (los correos).
export async function call(
  mail: Mailbox,
  path: string,
  init: RequestInit & {
    ip?: string;
    json?: unknown;
    cookie?: string;
    origin?: string | null;
    vars?: Record<string, string>;
  } = {},
) {
  const headers = new Headers(init.headers);
  const origin = init.origin === undefined ? "http://localhost" : init.origin;
  if (origin !== null) headers.set("origin", origin);
  headers.set("cf-connecting-ip", init.ip ?? "10.0.0.1");
  if (init.cookie) headers.set("cookie", init.cookie);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  const request = new Request(new URL(path, "http://localhost"), {
    method: init.method ?? (body ? "POST" : "GET"),
    headers,
    body,
    redirect: "manual",
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    request,
    { ...env, ...init.vars, EMAIL: mail.binding },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return response;
}

// Cookie de sesión para reenviarla en las siguientes peticiones.
export function sessionCookie(response: Response) {
  const cookie = response.headers.getSetCookie()
    .find((c) => c.includes("session_token="));
  if (!cookie) throw new Error("sin cookie de sesión");
  return cookie.split(";")[0];
}

export const password = "clave-larga-1";

// Admin dado de alta por el script SQL que eligió su contraseña con el
// enlace de recuperación, igual que en el portal, y con sesión iniciada.
export async function signedInAdmin(mail: Mailbox, ip: string) {
  const email = newEmail();
  await env.DB.exec(createAdminSql({ email, name: "Ana" }));
  await call(mail, "/api/auth/request-password-reset", {
    ip,
    json: { email, redirectTo: "http://localhost/nueva-contrasena" },
  });
  const link = await call(mail, mail.linkTo(email), { ip });
  const token = new URL(link.headers.get("location")!).searchParams
    .get("token");
  await call(mail, "/api/auth/reset-password", {
    ip,
    json: { token, newPassword: password },
  });
  const signIn = await call(mail, "/api/auth/sign-in/email", {
    ip,
    json: { email, password },
  });
  const { user } = await signIn.json<{ user: { id: string } }>();
  return { email, userId: user.id, cookie: sessionCookie(signIn) };
}
