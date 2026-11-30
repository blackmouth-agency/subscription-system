import { History } from "lucide-react";
import type { HistoryEntry } from "../../resources";
import { receivers, statuses } from "../../subscriptionLabels";
import { formatCop } from "../lib/format";
import Modal from "./Modal";
import ResourceTable from "./ResourceTable";

const durations: Record<string, string> = {
  indefinite: "Indefinida",
  months: "Mensualidades",
  once: "Única",
};

const fields: Record<string, [string, (v: string) => string]> = {
  price: ["Precio", (v) => formatCop(Number(v))],
  commission: ["Comisión", (v) => formatCop(Number(v))],
  receiver: ["Receptor", (v) => receivers[v]],
  status: ["Estado", (v) => statuses[v]],
  partner_id: ["Socio", (v) => v || "Sin socio"],
  commission_type: ["Duración", (v) => durations[v]],
  commission_months: ["Mensualidades", (v) => v || "Ninguna"],
};

// «Historial» de cambios de una suscripción. `entries` undefined = cerrado.
export default function HistoryModal({
  entries,
  onClose,
}: {
  entries?: HistoryEntry[];
  onClose: () => void;
}) {
  return (
    <Modal
      open={entries !== undefined}
      title="Historial"
      icon={History}
      className="w-190 gap-5"
      onClose={onClose}
    >
      {entries?.length === 0 ? (
        <p className="text-tenue">Sin cambios registrados</p>
      ) : (
        <ResourceTable
          caption="Historial de cambios"
          rows={entries ?? []}
          columns={[
            {
              header: "Fecha",
              cell: (e) => new Date(e.changed_at).toLocaleString("es-CO"),
            },
            { header: "Quién", cell: (e) => e.changed_by_email },
            { header: "Campo", cell: (e) => fields[e.field][0] },
            {
              header: "Anterior",
              cell: (e) => fields[e.field][1](e.old_value),
            },
            { header: "Nuevo", cell: (e) => fields[e.field][1](e.new_value) },
          ]}
        />
      )}
    </Modal>
  );
}
