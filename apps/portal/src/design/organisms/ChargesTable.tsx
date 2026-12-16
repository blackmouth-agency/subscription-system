import { Eye } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  chargeStatusBadges,
  chargeStatusLabels,
  noClientLabel,
  reviewReasonLabels,
  sourceLabels,
} from "../lib/charges";
import { formatCop, formatDateTime } from "../lib/format";
import type { Charge } from "../types";
import ResourceTable from "./ResourceTable";

const hint = "block text-minimo text-muted-foreground";

// Tabla de cobros únicos: pedido y concepto, Cliente, origen, fecha, importe
// y estado (con el motivo si está en revisión). «Ver detalle» abre enlaces e
// intentos.
export default function ChargesTable({
  rows,
  loading,
  onOpen,
}: {
  rows: Charge[];
  loading?: boolean;
  onOpen: (charge: Charge) => void;
}) {
  return (
    <ResourceTable
      caption="Cobros únicos, el más reciente primero"
      rows={rows}
      loading={loading}
      columns={[
        {
          header: "Pedido",
          cell: (c) => (
            <>
              <span className="font-medium">{c.orderId}</span>
              <small className={hint}>{c.concept}</small>
            </>
          ),
        },
        {
          header: "Cliente",
          cell: (c) =>
            c.client ? (
              <>
                <span>{c.client.name}</span>
                <small className={hint}>{c.client.email}</small>
              </>
            ) : (
              <span className="text-tenue">{noClientLabel}</span>
            ),
        },
        { header: "Origen", cell: (c) => sourceLabels[c.source] ?? c.source },
        {
          header: "Creado",
          cell: (c) => (
            <span className="num">{formatDateTime(c.createdAt)}</span>
          ),
        },
        {
          header: "Importe",
          cell: (c) => (
            <span className="num">
              {formatCop(c.amount)} {c.currency}
            </span>
          ),
        },
        {
          header: "Estado",
          cell: (c) => (
            <>
              <Badge variant={chargeStatusBadges[c.status]}>
                {chargeStatusLabels[c.status]}
              </Badge>
              {c.reviewReason && (
                <small className={hint}>
                  {reviewReasonLabels[c.reviewReason]}
                </small>
              )}
            </>
          ),
        },
      ]}
      actions={(c) => (
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Ver detalle de ${c.orderId}`}
          onClick={() => onOpen(c)}
        >
          <Eye aria-hidden="true" strokeWidth={1.6} className="size-4.5" />
        </Button>
      )}
    />
  );
}
