import { useId, useState, type ComponentProps } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover } from "radix-ui";
import { Input } from "@/components/ui/input";
import { cx } from "../lib/cx";
import { normalizeText } from "../lib/format";

type Option = { value: string; label: string };

// Autocomplete de selección única para listas de cientos de opciones: se
// escribe para filtrar (sin acentos ni mayúsculas) y se elige una. La lista
// flota sobre el contenido (Popover en un portal) sin mover lo de abajo; el
// foco se queda en el input.
// shortcut: filtra en el cliente; con miles de opciones, buscar en el servidor.
export default function Combobox({
  options,
  value,
  allLabel = "Todos",
  onChange,
  ...props
}: Omit<ComponentProps<typeof Input>, "value" | "onChange"> & {
  options: Option[];
  value: string;
  // Texto de la opción que quita la selección (valor "").
  allLabel?: string;
  onChange: (value: string) => void;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const selected = options.find((o) => o.value === value);
  const q = normalizeText(query);
  const items = [
    { value: "", label: allLabel },
    ...options.filter((o) => normalizeText(o.label).includes(q)),
  ];
  const close = () => {
    setOpen(false);
    setQuery("");
  };
  const pick = (v: string) => {
    onChange(v);
    close();
  };
  const move = (step: number) => {
    setOpen(true);
    setActive((a) => (a + step + items.length) % items.length);
  };
  return (
    <Popover.Root open={open} onOpenChange={(o) => !o && close()}>
      <Popover.Anchor asChild>
        <div className="relative">
          <Input
            {...props}
            role="combobox"
            autoComplete="off"
            aria-expanded={open}
            aria-controls={listId}
            aria-activedescendant={open ? `${listId}-${active}` : undefined}
            value={open ? query : (selected?.label ?? "")}
            placeholder={open && selected ? selected.label : allLabel}
            className="pr-10"
            onFocus={() => setOpen(true)}
            onBlur={close}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
              setOpen(true);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") move(1);
              else if (e.key === "ArrowUp") move(-1);
              else if (e.key === "Enter" && open) {
                pick(items[active]?.value ?? "");
              } else return;
              e.preventDefault();
            }}
          />
          <ChevronDown
            aria-hidden="true"
            strokeWidth={1.6}
            className={cx(
              "pointer-events-none absolute top-3 right-3 size-4 text-tenue",
              "movil:top-3.5",
            )}
          />
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          data-design
          align="start"
          sideOffset={4}
          // El foco se queda en el input; el cierre lo hace su onBlur.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) => e.preventDefault()}
          className={cx(
            "z-60 w-(--radix-popper-anchor-width) rounded-control border",
            "border-input bg-card py-1 shadow-modal outline-none",
          )}
        >
          <ul
            id={listId}
            role="listbox"
            // El bloqueo de scroll del modal frenaría la rueda y el tacto.
            onWheel={(e) => e.stopPropagation()}
            onTouchMove={(e) => e.stopPropagation()}
            className="max-h-48 overflow-y-auto overscroll-contain"
          >
            {items.map((o, i) => (
              <li
                key={o.value}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={o.value === value}
                // Evita que el input pierda el foco y cierre la lista.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => pick(o.value)}
                onMouseEnter={() => setActive(i)}
                className={cx(
                  "flex cursor-pointer items-center justify-between gap-2",
                  "px-3 py-2 movil:py-3",
                  i === active && "bg-activo",
                )}
              >
                <span className="truncate">{o.label}</span>
                {o.value === value && (
                  <Check aria-hidden="true" className="size-4 flex-none" />
                )}
              </li>
            ))}
            {items.length === 1 && q && (
              <li className="px-3 py-2 text-tenue">Sin resultados</li>
            )}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
