import assert from "node:assert/strict";
import { test } from "node:test";
import { deployConfig } from "./deploy-config.ts";

const base = {
  name: "economia",
  main: "src/index.ts",
  assets: { directory: "../portal/dist" },
  d1_databases: [
    {
      binding: "DB",
      database_name: "economia",
      database_id: "00000000-0000-0000-0000-000000000000",
      migrations_dir: "migrations",
    },
  ],
  send_email: [{ name: "EMAIL" }],
  vars: { BETTER_AUTH_URL: "http://localhost:8787", MAIL_FROM: "x@y.test" },
};

const variables = {
  D1_DATABASE_ID: "11111111-2222-3333-4444-555555555555",
  BETTER_AUTH_URL: "https://economia-dev.example.workers.dev",
  MAIL_FROM: "no-responder@example.com",
  WOMPI_API_URL: "https://sandbox.wompi.co/v1",
  LAZEFORE_EVENTS_URL: "https://panel.example.com/api/payments/events",
};

test("desarrollo: Worker y D1 propios, variables del ambiente", () => {
  const config = deployConfig(base, "development", variables);

  assert.equal(config.name, "economia-dev");
  assert.deepEqual(config.d1_databases, [
    {
      binding: "DB",
      database_name: "economia-dev",
      database_id: "11111111-2222-3333-4444-555555555555",
      migrations_dir: "migrations",
    },
  ]);
  assert.deepEqual(config.vars, {
    BETTER_AUTH_URL: "https://economia-dev.example.workers.dev",
    MAIL_FROM: "no-responder@example.com",
    WOMPI_API_URL: "https://sandbox.wompi.co/v1",
    LAZEFORE_EVENTS_URL: "https://panel.example.com/api/payments/events",
  });
  assert.deepEqual(config.secrets, {
    required: [
      "BETTER_AUTH_SECRET",
      "WOMPI_PRIVATE_KEY",
      "WOMPI_EVENTS_SECRET",
      "LAZEFORE_EVENTS_SECRET",
    ],
  });
  assert.equal(config.main, "src/index.ts");
  assert.deepEqual(config.assets, { directory: "../portal/dist" });
  assert.deepEqual(config.send_email, [{ name: "EMAIL" }]);
});

test("producción: Worker y D1 «economia»", () => {
  const config = deployConfig(base, "production", variables);

  assert.equal(config.name, "economia");
  assert.equal(config.d1_databases[0].database_name, "economia");
});

test("ambiente desconocido: error", () => {
  assert.throws(
    () => deployConfig(base, "staging", variables),
    /Ambiente desconocido: staging/,
  );
});

test("variables faltantes: error con todas sus nombres", () => {
  assert.throws(
    () =>
      deployConfig(base, "development", {
        BETTER_AUTH_URL: "https://economia-dev.example.workers.dev",
        MAIL_FROM: "",
      }),
    /Faltan variables: D1_DATABASE_ID, MAIL_FROM, WOMPI_API_URL, LAZEFORE_EVENTS_URL/,
  );
});
