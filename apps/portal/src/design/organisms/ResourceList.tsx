import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { normalizeText } from "../lib/format";
import { useFitRows } from "../lib/useFitRows";
import SearchBox from "../molecules/SearchBox";
import PaginationFooter from "./PaginationFooter";
import ResourceTable, { type Column } from "./ResourceTable";
import StatePanel from "./StatePanel";

// Tarjeta de una lista completa en el cliente: buscador, tabla ajustada a la
// altura, pie con paginación y los estados de carga, error y vacío.
// `rows` ya viene entero; aquí solo se busca y se pagina.
// shortcut: busca y pagina en el cliente; con miles de filas, pasarlo al
// servidor como Cobros.
export default function ResourceList<T extends { id: string }>({
  noun,
  caption,
  rows,
  status,
  columns,
  searchOf,
  actions,
  empty,
  onRetry,
}: {
  // Plural en minúscula: «clientes».
  noun: string;
  caption: string;
  rows: T[];
  status: "loading" | "ready" | "error";
  columns: Column<T>[];
  // Texto donde busca el buscador; ignora acentos y mayúsculas.
  searchOf: (row: T) => string;
  actions?: (row: T) => ReactNode;
  empty: { title: string; text: string; action?: ReactNode };
  onRetry: () => void;
}) {
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const fit = useFitRows(status);
  const pageSize = fit.rows ?? size;

  if (status === "error") {
    return (
      <div className="flex flex-1 items-center justify-center">
        <StatePanel
          kind="error"
          title={`No pudimos cargar los ${noun}`}
          text="Revisa tu conexión. No se perdió ningún dato."
          action={
            <Button variant="secondary" onClick={onRetry}>
              Reintentar
            </Button>
          }
        />
      </div>
    );
  }
  if (status === "ready" && rows.length === 0) {
    return <StatePanel kind="empty" {...empty} />;
  }

  const q = normalizeText(query.trim());
  const found = rows.filter((r) => normalizeText(searchOf(r)).includes(q));
  const count = Math.max(1, Math.ceil(found.length / pageSize));
  const current = Math.min(page, count);
  const shown = found.slice((current - 1) * pageSize, current * pageSize);
  return (
    <>
      <header className="flex min-h-15 items-center px-5 py-3">
        <SearchBox
          label={`Buscar ${noun}`}
          placeholder={`Buscar ${noun}`}
          value={query}
          onChange={(v) => {
            setQuery(v);
            setPage(1);
          }}
        />
      </header>
      {status === "ready" && found.length === 0 ? (
        <StatePanel
          kind="empty"
          title={`Sin ${noun} con esta búsqueda`}
          text="Prueba con otro texto."
          action={
            <Button variant="secondary" onClick={() => setQuery("")}>
              Borrar búsqueda
            </Button>
          }
        />
      ) : (
        <div
          ref={fit.ref}
          className="min-h-0 flex-1 min-[861px]:overflow-hidden"
        >
          <ResourceTable
            caption={caption}
            columns={columns}
            rows={shown}
            loading={status === "loading"}
            actions={actions}
          />
        </div>
      )}
      {found.length > 0 && (
        <PaginationFooter
          page={current}
          size={pageSize}
          total={found.length}
          onPage={setPage}
          onSize={
            fit.rows
              ? undefined
              : (s) => {
                  setSize(s);
                  setPage(1);
                }
          }
        />
      )}
    </>
  );
}
