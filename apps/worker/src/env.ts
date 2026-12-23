// Bindings del Worker. `EMAIL` es Cloudflare Email Service (`send_email`).
export type Bindings = {
  DB: D1Database;
  EMAIL: { send(message: Message): Promise<{ messageId: string }> };
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  MAIL_FROM: string;
};

type Message = { to: string; from: string; subject: string; text: string };
