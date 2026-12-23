// Estados de DATOS.md. La interfaz muestra los textos en español.
export type InstallmentStatus = "paid" | "pending" | "overdue" | "none";

export type BadgeStatus =
  | "active"
  | "paused"
  | "cancelled"
  | "paid"
  | "pending"
  | "overdue"
  | "inactive";

// Una mensualidad en el listado de cobros. `none` solo existe en el mapa.
export type CollectionStatus = Exclude<InstallmentStatus, "none">;

export type Collection = {
  id: string;
  subscriptionId: string;
  clientId: string;
  productId: string;
  client: string;
  product: string;
  // YYYY-MM-DD
  dueDate: string;
  amount: number;
  status: CollectionStatus;
  paidAt: string | null;
};

export type Filters = {
  status: "" | CollectionStatus;
  productId: string;
  clientId: string;
  from: string;
  to: string;
};

export type View = "list" | "map";

// Cobros únicos (LACRE-1): un pedido externo, sin cliente ni suscripción.
export type ChargeStatus = "pending" | "paid" | "review";
export type ReviewReason =
  "amount_mismatch" | "currency_mismatch" | "double_payment";

export type ClientType = "commercial" | "natural";

// Cliente del cobro único; null en los que no tienen (los anteriores a
// LACRE-11).
export type ChargeClient = {
  name: string;
  email: string;
  type: ClientType;
};

export type Charge = {
  id: string;
  source: string;
  orderId: string;
  concept: string;
  amount: number;
  currency: string;
  status: ChargeStatus;
  reviewReason: ReviewReason | null;
  client: ChargeClient | null;
  // ISO con hora
  createdAt: string;
};

export type ChargeFilters = {
  status: "" | ChargeStatus;
  source: string;
  from: string;
  to: string;
};

// Enlace de pago de Wompi: vigente, vencido o retirado antes de vencer.
export type ChargeLink = {
  id: string;
  url: string;
  state: "current" | "expired" | "inactive";
  expiresAt: string;
  createdAt: string;
};

export type ChargeAttemptStatus =
  "PENDING" | "APPROVED" | "DECLINED" | "VOIDED" | "ERROR";

// Un intento de pago: una transacción de Wompi.
export type ChargeAttempt = {
  id: string;
  transactionId: string;
  status: ChargeAttemptStatus;
  amount: number;
  currency: string;
  method: string | null;
  createdAt: string;
};

// Un aviso de pago a Lazefore que falló y ya no se reintenta.
export type FailedNotification = {
  id: string;
  orderId: string;
  amount: number;
  error: string | null;
  failedAt: string;
};
