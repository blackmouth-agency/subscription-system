import type { ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type Column<T> = { header: string; cell: (row: T) => ReactNode };

const blank = (value: ReactNode) =>
  value === null || value === undefined || value === "" ? "—" : value;

// Tabla de una lista. La primera columna es el nombre de la fila; `actions`
// va al final, sin cabecera visible. En un contenedor de 600 px o menos cada
// fila es una tarjeta con su etiqueta por dato. `loading` dibuja 6 filas de
// huesos.
export default function ResourceTable<T extends { id: string }>({
  caption,
  columns,
  rows,
  loading,
  actions,
}: {
  caption: string;
  columns: Column<T>[];
  rows: T[];
  loading?: boolean;
  actions?: (row: T) => ReactNode;
}) {
  const items = loading
    ? Array.from({ length: 6 }, (_, i) => ({ id: `s${i}` }) as T)
    : rows;
  const [first, ...rest] = columns;
  return (
    <div className="@container/tabla" aria-busy={loading || undefined}>
      <Table className="@max-tarjetas/tabla:hidden">
        <TableCaption>{caption}</TableCaption>
        <TableHeader>
          <TableRow>
            {columns.map((c) => (
              <TableHead key={c.header} scope="col">
                {c.header}
              </TableHead>
            ))}
            {actions && (
              <TableHead scope="col" className="w-14">
                <span className="sr-only">Acciones</span>
              </TableHead>
            )}
          </TableRow>
        </TableHeader>
        <TableBody className="[&_tr]:h-(--row-h)">
          {items.map((r) => (
            <TableRow key={r.id}>
              {columns.map((c) => (
                <TableCell key={c.header}>
                  {loading ? <Skeleton className="w-24" /> : blank(c.cell(r))}
                </TableCell>
              ))}
              {actions && (
                <TableCell className="text-right">
                  {!loading && actions(r)}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>

      <ul className="m-0 hidden list-none gap-3 p-3 @max-tarjetas/tabla:grid">
        {items.map((r) => (
          <li
            key={r.id}
            className="grid gap-3 overflow-hidden rounded-tarjeta border p-4"
          >
            {loading ? (
              <>
                <Skeleton className="w-40" />
                <Skeleton className="w-24" />
              </>
            ) : (
              <>
                <div className="flex items-start justify-between gap-2">
                  <strong className="font-semibold">{first.cell(r)}</strong>
                  {actions?.(r)}
                </div>
                <dl className="m-0 grid gap-2">
                  {rest.map((c) => (
                    <div
                      key={c.header}
                      className="flex justify-between gap-4 text-pequeno"
                    >
                      <dt className="text-muted-foreground">{c.header}</dt>
                      <dd className="m-0 text-right">{blank(c.cell(r))}</dd>
                    </div>
                  ))}
                </dl>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
