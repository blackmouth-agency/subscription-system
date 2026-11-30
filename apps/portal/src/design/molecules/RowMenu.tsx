import { Ellipsis } from "lucide-react";
import { DropdownMenu } from "radix-ui";
import { Button } from "@/components/ui/button";
import { cx } from "../lib/cx";

export type RowAction = {
  label: string;
  onSelect: () => void;
  // Acción que cuesta deshacer (cancelar, eliminar): va en óxido.
  danger?: boolean;
};

// Menú «⋯» de una fila. `label` dice de qué fila es, para lectores de
// pantalla: «Acciones de Acme».
export default function RowMenu({
  label,
  actions,
}: {
  label: string;
  actions: RowAction[];
}) {
  if (actions.length === 0) return null;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={`Acciones de ${label}`}
          className="movil:size-11"
        >
          <Ellipsis aria-hidden="true" strokeWidth={1.6} className="size-4.5" />
        </Button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          data-design
          align="end"
          sideOffset={4}
          className={cx(
            "z-60 min-w-40 rounded-control border border-input bg-card p-1",
            "shadow-modal",
          )}
        >
          {actions.map((a) => (
            <DropdownMenu.Item
              key={a.label}
              onSelect={a.onSelect}
              className={cx(
                "flex cursor-pointer items-center rounded-chico px-3 py-2",
                "outline-none data-highlighted:bg-activo movil:py-3",
                a.danger && "text-oxido",
              )}
            >
              {a.label}
            </DropdownMenu.Item>
          ))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
