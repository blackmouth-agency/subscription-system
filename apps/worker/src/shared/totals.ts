type Sum = { status?: unknown; amount?: unknown; count?: unknown };

// Totales por estado de una lista: monto, cantidad y porcentaje del monto
// de todas las filas (redondeado), siempre los de `statuses` y en ese
// orden. `sums` son las filas de un `group by status`.
export function statusTotals<S extends string>(
  statuses: readonly S[],
  sums: Sum[],
) {
  const all = sums.reduce((total, s) => total + Number(s.amount), 0);
  return statuses.map((status) => {
    const found = sums.find((s) => s.status === status);
    const amount = Number(found?.amount ?? 0);
    const count = Number(found?.count ?? 0);
    const percent = all ? Math.round((100 * amount) / all) : 0;
    return { status, amount, count, percent };
  });
}
