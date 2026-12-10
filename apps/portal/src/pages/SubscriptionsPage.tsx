import axios from "axios";
import { Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { createApi } from "../api";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatCop, formatDate } from "../design/lib/format";
import { uuid } from "../design/lib/uuid";
import Link from "../design/atoms/Link";
import ActionAlert from "../design/molecules/ActionAlert";
import RowMenu, { type RowAction } from "../design/molecules/RowMenu";
import ClientModal from "../design/organisms/ClientModal";
import HistoryModal from "../design/organisms/HistoryModal";
import InstallmentsModal, {
  type NewPayment,
} from "../design/organisms/InstallmentsModal";
import ResourceList from "../design/organisms/ResourceList";
import SubscriptionModal, {
  type NewSubscription,
} from "../design/organisms/SubscriptionModal";
import CollectionsTemplate from "../design/templates/CollectionsTemplate";
import { useAdminResource } from "../hooks/useAdminResource";
import { useWhatsAppReminder } from "../hooks/useWhatsAppReminder";
import type {
  Client,
  HistoryEntry,
  Installment,
  Partner,
  Product,
  Subscription,
} from "../resources";
import { statuses } from "../subscriptionLabels";

// Acciones válidas por estado actual (espejo de la API, que es quien decide).
const transitions: Record<string, [string, string][]> = {
  pending: [
    ["active", "Activar"],
    ["cancelled", "Cancelar"],
  ],
  active: [
    ["suspended", "Suspender"],
    ["cancelled", "Cancelar"],
  ],
  suspended: [
    ["active", "Reactivar"],
    ["cancelled", "Cancelar"],
  ],
  cancelled: [],
};

const statusBadge = {
  pending: "pending",
  active: "active",
  suspended: "paused",
  cancelled: "cancelled",
} as const;

const duration = (s: Subscription) =>
  s.commission_type === "months"
    ? `${s.commission_months} mensualidades`
    : s.commission_type === "once"
      ? "Única"
      : "Indefinida";

// Más recientes primero, como las devuelve la API.
const newestFirst = (a: Subscription, b: Subscription) =>
  b.created_at.localeCompare(a.created_at);

export default function SubscriptionsPage({
  accessToken,
  clientId = "",
}: {
  accessToken: string;
  clientId?: string;
}) {
  const {
    rows,
    status,
    editing,
    setEditing,
    save,
    act,
    reload,
    retry,
    error,
    setError,
  } = useAdminResource<Subscription, NewSubscription>(
    clientId ? `/subscriptions?client_id=${clientId}` : "/subscriptions",
    accessToken,
    { saveError: "No pudimos guardar la suscripción." },
    newestFirst,
  );
  const api = useMemo(() => createApi(accessToken), [accessToken]);
  const { rows: clients } = useAdminResource<Client, never>(
    "/clients",
    accessToken,
    { saveError: "" },
  );
  const { rows: partners } = useAdminResource<Partner, never>(
    "/partners",
    accessToken,
    { saveError: "" },
  );
  const { rows: products } = useAdminResource<Product, never>(
    "/products",
    accessToken,
    { saveError: "" },
  );
  const reminder = useWhatsAppReminder(api);
  const [creating, setCreating] = useState(false);
  const [notice, setNotice] = useState("");
  const [history, setHistory] = useState<HistoryEntry[]>();
  const [installments, setInstallments] = useState<Installment[]>();
  const [installmentsOf, setInstallmentsOf] = useState("");
  // Una clave por intento de pago: reintentar no cobra dos veces.
  const [paymentKey, setPaymentKey] = useState(() => uuid());
  const [paymentError, setPaymentError] = useState("");

  async function showHistory({ id }: Subscription) {
    try {
      const { data } = await api.get<HistoryEntry[]>(
        `/subscriptions/${id}/history`,
      );
      setNotice("");
      setHistory(data);
    } catch {
      setNotice("No pudimos cargar el historial.");
    }
  }

  async function showInstallments({ id }: { id: string }) {
    try {
      const { data } = await api.get<Installment[]>(
        `/subscriptions/${id}/installments`,
      );
      setInstallmentsOf(id);
      setInstallments(data);
      setNotice("");
    } catch {
      setNotice("No pudimos cargar las mensualidades.");
    }
  }

  async function pay(payment: NewPayment) {
    try {
      await api.post(`/subscriptions/${installmentsOf}/payments`, payment, {
        headers: { "Idempotency-Key": paymentKey },
      });
      setPaymentKey(uuid());
      setPaymentError("");
      reload();
      await showInstallments({ id: installmentsOf });
      return true;
    } catch (e) {
      // Los 409 traen la regla de negocio en español.
      setPaymentError(
        axios.isAxiosError(e) && e.response?.status === 409
          ? e.response.data.message
          : "No pudimos registrar el pago.",
      );
      return false;
    }
  }

  const create = () => {
    setError("");
    setCreating(true);
  };
  const newButton = (
    <Button onClick={create}>
      <Plus aria-hidden="true" strokeWidth={1.6} className="size-4.5" />
      Nueva suscripción
    </Button>
  );
  const menu = (s: Subscription) => {
    const actions: RowAction[] = [
      {
        label: "Editar",
        onSelect: () => {
          setError("");
          setEditing(s);
        },
      },
      { label: "Historial", onSelect: () => showHistory(s) },
      {
        label: "Mensualidades",
        onSelect: () => {
          setPaymentError("");
          showInstallments(s);
        },
      },
      ...(s.status === "cancelled"
        ? []
        : [
            {
              label: "Avisar por WhatsApp",
              onSelect: () => {
                setNotice("");
                reminder.remind(s.id, s.client_id);
              },
            },
          ]),
      ...transitions[s.status].map(([next, label]) => ({
        label,
        danger: next === "cancelled",
        onSelect: () => {
          if (
            next !== "cancelled" ||
            window.confirm("¿Cancelar la suscripción?")
          ) {
            act(s.id, "status", { status: next });
          }
        },
      })),
    ];
    return (
      <RowMenu
        label={`${s.client.name} · ${s.product.name}`}
        actions={actions}
      />
    );
  };

  const filtered = clientId
    ? clients.find((c) => c.id === clientId)?.name
    : undefined;

  return (
    <CollectionsTemplate
      title="Suscripciones"
      action={status === "ready" && rows.length > 0 ? newButton : undefined}
      notice={
        notice ? (
          <Alert variant="destructive">{notice}</Alert>
        ) : reminder.notice ? (
          <ActionAlert {...reminder.notice} />
        ) : clientId ? (
          <Alert>
            Suscripciones de {filtered ?? "un cliente"}.{" "}
            <Link href="/admin/subscriptions">Ver todas</Link>
          </Alert>
        ) : undefined
      }
    >
      <ResourceList
        noun="suscripciones"
        caption="Suscripciones"
        rows={rows}
        status={status}
        onRetry={retry}
        searchOf={(s) =>
          `${s.client.name} ${s.product.name} ${s.partner?.name ?? ""}`
        }
        columns={[
          {
            header: "Cliente",
            cell: (s) => (
              <>
                {s.client.name}
                <small className="block text-minimo text-muted-foreground">
                  {s.product.name}
                </small>
              </>
            ),
          },
          {
            header: "Precio",
            cell: (s) => (
              <span className="num whitespace-nowrap">
                {formatCop(s.price)}
              </span>
            ),
          },
          {
            header: "Fecha del ciclo",
            cell: (s) => (
              <span className="num whitespace-nowrap">
                {formatDate(s.cycle_date)}
              </span>
            ),
          },
          {
            header: "Estado",
            cell: (s) => (
              <Badge
                variant={statusBadge[s.status as keyof typeof statusBadge]}
                className="w-28 justify-center"
              >
                {statuses[s.status]}
              </Badge>
            ),
          },
          {
            header: "Socio",
            cell: (s) =>
              s.partner ? (
                <>
                  {s.partner.name}
                  <small className="block text-minimo text-muted-foreground">
                    {formatCop(s.commission)} · {duration(s)}
                  </small>
                </>
              ) : (
                "Venta directa"
              ),
          },
        ]}
        actions={menu}
        empty={{
          title: "Todavía no hay suscripciones",
          text: "Crea la primera para empezar a generar mensualidades.",
          action: newButton,
        }}
      />
      <SubscriptionModal
        open={creating || !!editing}
        subscription={editing}
        clients={clients}
        products={products}
        partners={partners.filter(
          (p) => p.is_active || p.id === editing?.partner_id,
        )}
        clientId={clientId}
        error={error}
        onSubmit={save}
        onClose={() => {
          setCreating(false);
          setEditing(undefined);
        }}
      />
      <HistoryModal entries={history} onClose={() => setHistory(undefined)} />
      <InstallmentsModal
        installments={installments}
        paymentError={paymentError}
        onPay={pay}
        onClose={() => setInstallments(undefined)}
      />
      <ClientModal
        open={reminder.client !== undefined}
        client={reminder.client}
        error={reminder.clientError}
        onSubmit={reminder.saveClient}
        onClose={reminder.closeClient}
      />
    </CollectionsTemplate>
  );
}
