import { cx } from "../lib/cx";
import FiltersButton from "../molecules/FiltersButton";
import SearchBox from "../molecules/SearchBox";

// `[buscador][filtros]` de la lista de cobros únicos.
export default function ChargesToolbar({
  query,
  applied,
  onQuery,
  onFilters,
}: {
  query: string;
  applied: number;
  onQuery: (query: string) => void;
  onFilters: () => void;
}) {
  return (
    <header
      className={cx(
        "flex min-h-15 flex-wrap items-center gap-x-4 gap-y-3",
        "px-5 py-3",
      )}
    >
      <div className="flex min-w-0 items-center gap-2 @max-movil/app:w-full">
        <SearchBox
          label="Buscar cobros únicos"
          placeholder="Buscar pedido o concepto"
          value={query}
          onChange={onQuery}
        />
        <FiltersButton applied={applied} onClick={onFilters} />
      </div>
    </header>
  );
}
