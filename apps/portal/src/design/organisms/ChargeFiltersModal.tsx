import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import FormField from "../molecules/FormField";
import {
  chargeStatusLabels,
  noChargeFilters,
  sourceLabels,
} from "../lib/charges";
import type { ChargeFilters } from "../types";
import Modal from "./Modal";

// «Filtrar cobros únicos». Los cambios se aplican al instante; el botón
// principal solo cierra. Las fechas son las de creación del cobro.
export default function ChargeFiltersModal({
  open,
  filters,
  matches,
  onChange,
  onClose,
}: {
  open: boolean;
  filters: ChargeFilters;
  // Cobros que dejan los filtros actuales.
  matches: number;
  onChange: (filters: ChargeFilters) => void;
  onClose: () => void;
}) {
  const set = (patch: Partial<ChargeFilters>) =>
    onChange({ ...filters, ...patch });
  const none = (Object.keys(noChargeFilters) as (keyof ChargeFilters)[]).every(
    (k) => !filters[k],
  );
  return (
    <Modal open={open} title="Filtrar cobros únicos" onClose={onClose}>
      <div className="grid grid-cols-2 gap-4">
        <div className="col-span-2">
          <FormField label="Estado">
            {(p) => (
              <NativeSelect
                {...p}
                value={filters.status}
                onChange={(e) => set({ status: e.target.value as never })}
              >
                <option value="">Todos</option>
                {(["pending", "paid", "review"] as const).map((s) => (
                  <option key={s} value={s}>
                    {chargeStatusLabels[s]}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>
        <div className="col-span-2">
          <FormField label="Origen">
            {(p) => (
              <NativeSelect
                {...p}
                value={filters.source}
                onChange={(e) => set({ source: e.target.value })}
              >
                <option value="">Todos</option>
                {Object.entries(sourceLabels).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </div>
        <FormField label="Desde">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={filters.from}
              max={filters.to || undefined}
              onChange={(e) => set({ from: e.target.value })}
            />
          )}
        </FormField>
        <FormField label="Hasta">
          {(p) => (
            <Input
              {...p}
              type="date"
              value={filters.to}
              min={filters.from || undefined}
              onChange={(e) => set({ to: e.target.value })}
            />
          )}
        </FormField>
      </div>
      <footer className="flex items-center justify-between gap-3">
        <Button
          variant="ghost"
          disabled={none}
          onClick={() => onChange({ ...noChargeFilters })}
        >
          Quitar filtros
        </Button>
        <Button onClick={onClose}>
          Ver <span className="num">{matches}</span>{" "}
          {matches === 1 ? "cobro" : "cobros"}
        </Button>
      </footer>
    </Modal>
  );
}
