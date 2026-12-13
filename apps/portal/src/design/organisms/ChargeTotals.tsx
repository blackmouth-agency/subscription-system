import type { ChargeStatus } from "../types";
import StatusTotals, {
  type Total as StatusTotal,
  type TotalCard,
} from "./StatusTotals";

export type ChargeTotal = StatusTotal<ChargeStatus>;

const unit: [string, string] = ["cobro", "cobros"];
const cards: TotalCard<ChargeStatus>[] = [
  { status: "paid", name: "Pagados", stroke: "stroke-hecho", unit },
  { status: "pending", name: "Pendientes", stroke: "stroke-azul", unit },
  { status: "review", name: "En revisión", stroke: "stroke-oxido", unit },
];

// Pagados · Pendientes · En revisión: anillo, cifra y cantidad de cobros.
export default function ChargeTotals({
  totals,
  loading,
}: {
  totals: ChargeTotal[];
  loading?: boolean;
}) {
  return <StatusTotals cards={cards} totals={totals} loading={loading} />;
}
