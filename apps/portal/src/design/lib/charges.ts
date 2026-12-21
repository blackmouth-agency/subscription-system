import type {
  BadgeStatus,
  ChargeAttemptStatus,
  ChargeFilters,
  ChargeLink,
  ChargeStatus,
  ReviewReason,
} from "../types";

// Textos y variantes de insignia de los cobros únicos.
export const chargeStatusLabels: Record<ChargeStatus, string> = {
  pending: "Pendiente",
  paid: "Pagado",
  review: "En revisión",
};

// En revisión pide atención: usa la insignia de alerta.
export const chargeStatusBadges: Record<ChargeStatus, BadgeStatus> = {
  pending: "pending",
  paid: "paid",
  review: "overdue",
};

export const reviewReasonLabels: Record<ReviewReason, string> = {
  amount_mismatch: "Importe no coincide",
  currency_mismatch: "Moneda no coincide",
  double_payment: "Pago doble",
};

export const noClientLabel = "Sin cliente";

export const sourceLabels: Record<string, string> = { lazefore: "Lazefore" };

export const linkStateLabels: Record<ChargeLink["state"], string> = {
  current: "Vigente",
  expired: "Vencido",
  inactive: "Retirado",
};

export const linkStateBadges: Record<ChargeLink["state"], BadgeStatus> = {
  current: "active",
  expired: "inactive",
  inactive: "cancelled",
};

export const attemptLabels: Record<ChargeAttemptStatus, string> = {
  PENDING: "Pendiente",
  APPROVED: "Aprobado",
  DECLINED: "Rechazado",
  VOIDED: "Anulado",
  ERROR: "Error",
};

export const attemptBadges: Record<ChargeAttemptStatus, BadgeStatus> = {
  PENDING: "pending",
  APPROVED: "paid",
  DECLINED: "overdue",
  VOIDED: "cancelled",
  ERROR: "overdue",
};

// Medios de pago de Wompi; uno desconocido se muestra tal cual.
export const methodLabels: Record<string, string> = {
  CARD: "Tarjeta",
  NEQUI: "Nequi",
  PSE: "PSE",
  BANCOLOMBIA_TRANSFER: "Bancolombia",
  BANCOLOMBIA_QR: "QR Bancolombia",
  DAVIPLATA: "Daviplata",
};

export const noChargeFilters: ChargeFilters = {
  status: "",
  source: "",
  from: "",
  to: "",
};

// Filtros aplicados: el rango de fechas cuenta como uno.
export const appliedChargeFilters = (f: ChargeFilters) =>
  [f.status, f.source].filter(Boolean).length + (f.from || f.to ? 1 : 0);
