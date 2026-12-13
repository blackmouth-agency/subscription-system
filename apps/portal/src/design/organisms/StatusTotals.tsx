import { Skeleton } from "@/components/ui/skeleton";
import { cx } from "../lib/cx";
import { formatCop } from "../lib/format";

export type Total<S extends string = string> = {
  status: S;
  amount: number;
  count: number;
  percent: number;
};

// Cómo se muestra cada estado: nombre, color del anillo y la unidad que se
// cuenta (singular y plural).
export type TotalCard<S extends string = string> = {
  status: S;
  name: string;
  stroke: string;
  unit: [string, string];
};

// Anillo con el porcentaje; pathLength=100 evita calcular la circunferencia.
function Ring({ stroke, percent }: { stroke: string; percent: number }) {
  return (
    <div className="relative size-14 flex-none">
      <svg
        viewBox="0 0 36 36"
        aria-hidden="true"
        className="size-full -rotate-90 fill-none"
        strokeWidth="3.5"
      >
        <circle cx="18" cy="18" r="15.9" className="stroke-realce" />
        <circle
          cx="18"
          cy="18"
          r="15.9"
          pathLength="100"
          strokeDasharray={`${percent} 100`}
          strokeLinecap="round"
          className={stroke}
        />
      </svg>
      <span
        className={cx(
          "num absolute inset-0 grid place-items-center text-pequeno",
        )}
      >
        {percent}%
      </span>
    </div>
  );
}

// Tres tarjetas de totales por estado: anillo, cifra y cantidad.
export default function StatusTotals<S extends string>({
  cards,
  totals,
  loading,
}: {
  cards: TotalCard<S>[];
  totals: Total<S>[];
  loading?: boolean;
}) {
  return (
    <section
      aria-label="Totales"
      aria-busy={loading || undefined}
      className="grid grid-cols-1 gap-4 min-[861px]:grid-cols-3"
    >
      {cards.map(({ status, name, stroke, unit }) => {
        const t = totals.find((x) => x.status === status);
        return (
          <div
            key={status}
            className={cx(
              "flex items-center gap-4 rounded-tarjeta bg-superficie px-4 py-3",
            )}
          >
            {loading || !t ? (
              <Skeleton className="size-14 flex-none rounded-full" />
            ) : (
              <Ring stroke={stroke} percent={t.percent} />
            )}
            <div
              className={cx(
                "grid content-center gap-0.5 border-l pl-4 border-realce",
              )}
            >
              <p className="text-tenue">{name}</p>
              {loading || !t ? (
                <>
                  <Skeleton className="h-6.5 w-32" />
                  <Skeleton className="w-24" />
                </>
              ) : (
                <>
                  <p className="num text-cifra">{formatCop(t.amount)}</p>
                  <p className="text-pequeno text-tenue">
                    <span className="num">{t.count}</span>{" "}
                    {t.count === 1 ? unit[0] : unit[1]}
                  </p>
                </>
              )}
            </div>
          </div>
        );
      })}
    </section>
  );
}
