import { BellOff } from "lucide-react";
import { formatCop, formatDateTime } from "../lib/format";
import type { FailedNotification } from "../types";
import Modal from "./Modal";
import ResourceTable from "./ResourceTable";

// Avisos de pago a Lazefore que fallaron sin más reintentos: pedido,
// importe, error y cuándo. Solo muestra; se resuelven a mano con Lazefore.
export default function FailedNoticesModal({
  open,
  rows,
  onClose,
}: {
  open: boolean;
  rows: FailedNotification[];
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      title="Avisos fallidos"
      description="Lazefore no recibió estos pagos. Resuélvelos con Lazefore."
      icon={BellOff}
      className="w-190 gap-5"
      onClose={onClose}
    >
      <ResourceTable
        caption="Avisos de pago fallidos"
        rows={rows}
        columns={[
          { header: "Pedido", cell: (n) => n.orderId },
          {
            header: "Importe",
            cell: (n) => <span className="num">{formatCop(n.amount)}</span>,
          },
          { header: "Error", cell: (n) => n.error },
          {
            header: "Fecha",
            cell: (n) => (
              <span className="num">{formatDateTime(n.failedAt)}</span>
            ),
          },
        ]}
      />
    </Modal>
  );
}
