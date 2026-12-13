import type { CollectionStatus } from "../types";
import StatusTotals, {
  type Total as StatusTotal,
  type TotalCard,
} from "./StatusTotals";

export type Total = StatusTotal<CollectionStatus>;

const unit: [string, string] = ["mensualidad", "mensualidades"];
const cards: TotalCard<CollectionStatus>[] = [
  { status: "paid", name: "Cobrado", stroke: "stroke-hecho", unit },
  { status: "pending", name: "Pendiente", stroke: "stroke-azul", unit },
  { status: "overdue", name: "Vencido", stroke: "stroke-oxido", unit },
];

// Cobrado · Pendiente · Vencido: anillo, cifra y cantidad de mensualidades.
export default function CollectionTotals({
  totals,
  loading,
}: {
  totals: Total[];
  loading?: boolean;
}) {
  return <StatusTotals cards={cards} totals={totals} loading={loading} />;
}
