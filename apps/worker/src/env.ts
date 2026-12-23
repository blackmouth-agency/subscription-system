// Bindings del Worker. `EMAIL` es Cloudflare Email Service (`send_email`).
export type Bindings = {
  DB: D1Database;
  EMAIL: { send(message: Message): Promise<{ messageId: string }> };
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  MAIL_FROM: string;
  // Orígenes extra, separados por comas (p. ej. Vite en desarrollo). En
  // producción no hace falta: portal y API comparten origen.
  TRUSTED_ORIGINS?: string;
  // Wompi: API (sandbox o producción), llave privada y secreto de eventos
  // (firma del webhook). La URL del checkout tiene valor por defecto.
  WOMPI_API_URL: string;
  WOMPI_PRIVATE_KEY?: string;
  WOMPI_EVENTS_SECRET?: string;
  WOMPI_CHECKOUT_URL?: string;
};

type Message = { to: string; from: string; subject: string; text: string };
