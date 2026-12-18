import type { ClientType } from "../types";

// Cliente comercial (empresa) o natural (persona), como en el glosario
// general de blackmouth-agency/blackmouth (el de Economía remite a él).
export const clientTypeLabels: Record<ClientType, string> = {
  commercial: "Comercial",
  natural: "Natural",
};
