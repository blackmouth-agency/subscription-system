import {
  createExecutionContext,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import worker from "../src/index.ts";

export type Mail = { to: string; subject: string; text: string };

// Doble del binding `send_email` de Cloudflare Email Service: misma firma
// `send()` que documenta Cloudflare, pero guarda los correos en memoria.
export function mailbox() {
  const sent: Mail[] = [];
  const binding = {
    async send(message: { to: string; subject: string; text: string }) {
      sent.push({ to: message.to, subject: message.subject, text: message.text });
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

// Una IP distinta por prueba: el rate limit cuenta por IP.
export const newIp = () =>
  `10.${rand()}.${rand()}.${rand()}`;
const rand = () => Math.floor(Math.random() * 256);

export const newEmail = () => `u-${crypto.randomUUID()}@economia.test`;

// Una petición al Worker como la haría el portal (mismo origen). Espera
// también lo que el Worker deja en `waitUntil` (los correos).
export async function call(
  mail: ReturnType<typeof mailbox>,
  path: string,
  init: RequestInit & { ip?: string; json?: unknown } = {},
) {
  const headers = new Headers(init.headers);
  headers.set("origin", "http://localhost");
  headers.set("cf-connecting-ip", init.ip ?? "10.0.0.1");
  let body = init.body;
  if (init.json !== undefined) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(init.json);
  }
  const url = new URL(path, "http://localhost").toString();
  const request = new Request(url, {
    method: init.method ?? (body ? "POST" : "GET"),
    headers,
    body,
    redirect: "manual",
  });
  const ctx = createExecutionContext();
  const response = await worker.fetch(
    request,
    { ...env, EMAIL: mail.binding },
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

// Usuario con correo ya confirmado, por el mismo camino que en el portal.
export async function verifiedUser(
  mail: ReturnType<typeof mailbox>,
  ip: string,
) {
  const email = newEmail();
  await call(mail, "/api/auth/sign-up/email", {
    ip,
    json: { name: "Ana", email, password },
  });
  await call(mail, mail.linkTo(email), { ip });
  return email;
}

// Usuario confirmado con sesión iniciada: su id y su cookie.
export async function signedIn(mail: ReturnType<typeof mailbox>, ip: string) {
  const email = await verifiedUser(mail, ip);
  const response = await call(mail, "/api/auth/sign-in/email", {
    ip,
    json: { email, password },
  });
  const { user } = await response.json<{ user: { id: string } }>();
  return { userId: user.id, cookie: sessionCookie(response) };
}

// Asignar un rol es SQL directo, como `wrangler d1 execute`.
export const grant = (role: "admins" | "managers", userId: string) =>
  env.DB.prepare(`insert into ${role} (user_id) values (?1)`)
    .bind(userId).run();
