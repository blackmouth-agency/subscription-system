import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { Button } from "@/components/ui/button";
import { appliedChargeFilters, noChargeFilters } from "../design/lib/charges";
import { useFitRows } from "../design/lib/useFitRows";
import ChargeActivityModal, {
  type ChargeActivity,
} from "../design/organisms/ChargeActivityModal";
import ChargeFiltersModal from "../design/organisms/ChargeFiltersModal";
import ChargeTotals, {
  type ChargeTotal,
} from "../design/organisms/ChargeTotals";
import ChargesTable from "../design/organisms/ChargesTable";
import ChargesToolbar from "../design/organisms/ChargesToolbar";
import FailedNoticesModal from "../design/organisms/FailedNoticesModal";
import ActionAlert from "../design/molecules/ActionAlert";
import PaginationFooter from "../design/organisms/PaginationFooter";
import StatePanel from "../design/organisms/StatePanel";
import CollectionsTemplate from "../design/templates/CollectionsTemplate";
import type {
  Charge,
  ChargeAttempt,
  ChargeFilters,
  ChargeLink,
  FailedNotification,
} from "../design/types";

// La API filtra, ordena, pagina y suma; aquí solo se pide y se pinta.
type ListRow = {
  id: string;
  source: string;
  external_order_id: string;
  concept: string;
  amount: number;
  currency: string;
  status: Charge["status"];
  review_reason: Charge["reviewReason"];
  client: Charge["client"];
  created_at: string;
};

type ListPage = {
  any: boolean;
  total: number;
  totals: ChargeTotal[];
  rows: ListRow[];
};

type ActivityResponse = {
  links: {
    id: string;
    url: string;
    state: ChargeLink["state"];
    expires_at: string;
    created_at: string;
  }[];
  attempts: {
    id: string;
    wompi_transaction_id: string;
    status: ChargeAttempt["status"];
    amount: number;
    currency: string;
    payment_method_type: string | null;
    created_at: string;
  }[];
};

const toCharge = (r: ListRow): Charge => ({
  id: r.id,
  source: r.source,
  orderId: r.external_order_id,
  concept: r.concept,
  amount: r.amount,
  currency: r.currency,
  status: r.status,
  reviewReason: r.review_reason,
  client: r.client && {
    name: r.client.name,
    email: r.client.email,
    type: r.client.type,
  },
  createdAt: r.created_at,
});

const toActivity = (d: ActivityResponse): ChargeActivity => ({
  state: "ready",
  links: d.links.map((l) => ({
    id: l.id,
    url: l.url,
    state: l.state,
    expiresAt: l.expires_at,
    createdAt: l.created_at,
  })),
  attempts: d.attempts.map((a) => ({
    id: a.id,
    transactionId: a.wompi_transaction_id,
    status: a.status,
    amount: a.amount,
    currency: a.currency,
    method: a.payment_method_type,
    createdAt: a.created_at,
  })),
});

type NotificationRow = {
  id: string;
  external_order_id: string;
  amount: number;
  last_error: string | null;
  failed_at: string;
};

const toFailed = (n: NotificationRow): FailedNotification => ({
  id: n.id,
  orderId: n.external_order_id,
  amount: n.amount,
  error: n.last_error,
  failedAt: n.failed_at,
});

const searchDelay = 300;

type Loaded =
  | { state: "loading" }
  | { state: "error" }
  | {
      state: "ready";
      any: boolean;
      total: number;
      totals: ChargeTotal[];
      rows: Charge[];
    };

export default function ChargesPage() {
  const [data, setData] = useState<Loaded>({ state: "loading" });
  const [version, setVersion] = useState(0);
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<ChargeFilters>(noChargeFilters);
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(10);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [open, setOpen] = useState<Charge>();
  const [failed, setFailed] = useState<FailedNotification[]>([]);
  const [failedOpen, setFailedOpen] = useState(false);
  const [activity, setActivity] = useState<ChargeActivity>({
    state: "loading",
  });
  // El detalle que se pidió último: uno anterior que llegue tarde se ignora.
  const requested = useRef<string>(undefined);

  // La búsqueda espera a que se deje de escribir antes de pedir.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(query);
      setPage(1);
    }, searchDelay);
    return () => clearTimeout(timer);
  }, [query]);

  // En escritorio las filas por página las dicta la altura disponible.
  const fit = useFitRows();
  // La API acepta como máximo 100 por página.
  const pageSize = Math.min(fit.rows ?? size, 100);

  useEffect(() => {
    const controller = new AbortController();
    const params = {
      status: filters.status || undefined,
      source: filters.source || undefined,
      q: search.trim() || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined,
      page,
      size: pageSize,
    };
    api
      .get<ListPage>("/charges", { params, signal: controller.signal })
      .then(({ data: d }) => {
        // Una página que ya no existe (p. ej. tras filtrar) vuelve a la última.
        if (d.rows.length === 0 && d.total > 0) {
          return setPage(Math.ceil(d.total / pageSize));
        }
        setData({
          state: "ready",
          any: d.any,
          total: d.total,
          totals: d.totals,
          rows: d.rows.map(toCharge),
        });
      })
      .catch((e) => {
        if (!controller.signal.aborted && e?.code !== "ERR_CANCELED") {
          setData({ state: "error" });
        }
      });
    return () => controller.abort();
  }, [filters, search, page, pageSize, version]);

  // Avisos a Lazefore que ya no se reintentan: el admin debe enterarse.
  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ rows: NotificationRow[] }>("/charge-notifications", {
        params: { status: "failed" },
        signal: controller.signal,
      })
      .then(({ data: d }) => setFailed(d.rows.map(toFailed)))
      .catch(() => {});
    return () => controller.abort();
  }, [version]);

  const retry = () => {
    setData({ state: "loading" });
    setVersion((v) => v + 1);
  };

  const changeFilters = (next: ChargeFilters) => {
    setFilters(next);
    setPage(1);
  };

  // «Quitar filtros» del estado sin resultados: también borra la búsqueda.
  const clearAll = () => {
    setFilters({ ...noChargeFilters });
    setQuery("");
    setSearch("");
    setPage(1);
  };

  const changeSize = (next: number) => {
    setSize(next);
    setPage(1);
  };

  // Enlaces e intentos se piden al abrir: siempre al día.
  const loadActivity = useCallback(async (charge: Charge) => {
    requested.current = charge.id;
    setActivity({ state: "loading" });
    try {
      const { data: d } = await api.get<ActivityResponse>(
        `/charges/${charge.id}/activity`,
      );
      if (requested.current === charge.id) setActivity(toActivity(d));
    } catch {
      if (requested.current === charge.id) setActivity({ state: "error" });
    }
  }, []);

  const openCharge = (charge: Charge) => {
    setOpen(charge);
    loadActivity(charge);
  };

  const closeCharge = () => {
    requested.current = undefined;
    setOpen(undefined);
  };

  const ready = data.state === "ready" ? data : undefined;
  const total = ready?.total ?? 0;
  const matches = ready ? ready.totals.reduce((n, t) => n + t.count, 0) : 0;
  const current = Math.min(page, Math.max(1, Math.ceil(total / pageSize)));

  let card;
  if (data.state === "loading") {
    card = <ChargesTable loading rows={[]} onOpen={() => {}} />;
  } else if (data.state === "error") {
    card = (
      <div className="flex flex-1 items-center justify-center">
        <StatePanel
          kind="error"
          title="No pudimos cargar los cobros únicos"
          text="Revisa tu conexión. No se perdió ningún dato."
          action={
            <Button variant="secondary" onClick={retry}>
              Reintentar
            </Button>
          }
        />
      </div>
    );
  } else if (!data.any) {
    card = (
      <StatePanel
        kind="empty"
        title="Todavía no hay cobros únicos"
        text="Aparecen cuando Lazefore crea el cobro de un pedido."
      />
    );
  } else {
    card = (
      <>
        <ChargesToolbar
          query={query}
          applied={appliedChargeFilters(filters)}
          onQuery={setQuery}
          onFilters={() => setFiltersOpen(true)}
        />
        {total === 0 ? (
          <StatePanel
            kind="empty"
            title="Sin cobros con estos filtros"
            text="Prueba con otra búsqueda o quita los filtros."
            action={
              <Button variant="secondary" onClick={clearAll}>
                Quitar filtros
              </Button>
            }
          />
        ) : (
          <div
            ref={fit.ref}
            className="min-h-0 flex-1 min-[861px]:overflow-hidden"
          >
            <ChargesTable rows={data.rows} onOpen={openCharge} />
          </div>
        )}
        {total > 0 && (
          <PaginationFooter
            page={current}
            size={pageSize}
            total={total}
            onPage={setPage}
            onSize={fit.rows ? undefined : changeSize}
          />
        )}
      </>
    );
  }

  return (
    <CollectionsTemplate
      title="Cobros únicos"
      notice={
        failed.length > 0 && (
          <ActionAlert
            destructive
            message={
              failed.length === 1
                ? "1 aviso de pago a Lazefore falló."
                : `${failed.length} avisos de pago a Lazefore fallaron.`
            }
            action={{
              label: "Ver avisos",
              onClick: () => setFailedOpen(true),
            }}
          />
        )
      }
      totals={
        data.state === "error" ? undefined : (
          <ChargeTotals
            totals={ready?.totals ?? []}
            loading={data.state === "loading"}
          />
        )
      }
    >
      {card}
      <ChargeFiltersModal
        open={filtersOpen}
        filters={filters}
        matches={matches}
        onChange={changeFilters}
        onClose={() => setFiltersOpen(false)}
      />
      <FailedNoticesModal
        open={failedOpen}
        rows={failed}
        onClose={() => setFailedOpen(false)}
      />
      <ChargeActivityModal
        charge={open}
        activity={activity}
        onRetry={() => open && loadActivity(open)}
        onClose={closeCharge}
      />
    </CollectionsTemplate>
  );
}
