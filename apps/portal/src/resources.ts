import type { ClientType } from "./design/types";

// Filas que devuelve la API de cada recurso de administración.
export type Product = {
  id: string;
  name: string;
  description: string;
  price: number;
};

// Campos comunes a clientes y socios.
type Contact = {
  id: string;
  name: string;
  contact_name: string;
  email: string;
  phone: string;
};

export type Client = Contact & { type: ClientType };

export type Partner = Contact & {
  receiving_account: string;
  is_active: boolean;
};

export type Subscription = {
  id: string;
  client_id: string;
  product_id: string;
  partner_id: string | null;
  price: number;
  commission: number;
  commission_type: string;
  commission_months: number | null;
  receiver: string;
  cycle_date: string;
  status: string;
  created_at: string;
  client: { name: string };
  product: { name: string };
  partner: { name: string } | null;
};

export type HistoryEntry = {
  id: string;
  field: string;
  old_value: string;
  new_value: string;
  changed_by_email: string;
  changed_at: string;
};

export type Installment = {
  id: string;
  due_date: string;
  amount: number;
  display_status: string;
};
