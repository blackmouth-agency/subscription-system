import type { ClientType } from "../types";

// Cliente comercial (empresa) o natural (persona), como en el glosario.
export const clientTypeLabels: Record<ClientType, string> = {
  commercial: "Comercial",
  natural: "Natural",
};
