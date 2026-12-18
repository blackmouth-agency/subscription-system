import { ReceiptText } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import Link from "../atoms/Link";
import {
  attemptBadges,
  attemptLabels,
  chargeStatusBadges,
  chargeStatusLabels,
  linkStateBadges,
  linkStateLabels,
  methodLabels,
  noClientLabel,
  reviewReasonLabels,
  sourceLabels,
} from "../lib/charges";
import { clientTypeLabels } from "../lib/clients";
import { formatCop, formatDateTime } from "../lib/format";
import DataList from "../molecules/DataList";
import type { Charge, ChargeAttempt, ChargeLink } from "../types";
import Modal from "./Modal";
import ResourceTable from "./ResourceTable";
import StatePanel from "./StatePanel";

export type ChargeActivity =
  | { state: "loading" }
  | { state: "error" }
  | { state: "ready"; links: ChargeLink[]; attempts: ChargeAttempt[] };

const heading = "text-sm font-semibold";

function Links({ links }: { links: ChargeLink[] }) {
  if (links.length === 0) {
    return <p className="text-tenue">Sin enlaces de pago</p>;
  }
  return (
    <ul aria-label="Enlaces de pago" className="m-0 grid list-none gap-2 p-0">
      {links.map((l) => (
        <li
          key={l.id}
          className="flex flex-wrap items-center justify-between gap-2"
        >
          <span className="grid min-w-0">
            <Link
              href={l.url}
              target="_blank"
              rel="noreferrer"
              className="truncate"
            >
              {l.url}
            </Link>
            <small className="text-minimo text-muted-foreground">
              Vence <span className="num">{formatDateTime(l.expiresAt)}</span>
            </small>
          </span>
          <Badge variant={linkStateBadges[l.state]}>
            {linkStateLabels[l.state]}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

function Attempts({ attempts }: { attempts: ChargeAttempt[] }) {
  if (attempts.length === 0) {
    return <p className="text-tenue">Sin intentos de pago</p>;
  }
  return (
    <ResourceTable
      caption="Intentos de pago"
      rows={attempts}
      columns={[
        {
          header: "Fecha",
          cell: (a) => (
            <span className="num">{formatDateTime(a.createdAt)}</span>
          ),
        },
        {
          header: "Estado",
          cell: (a) => (
            <Badge variant={attemptBadges[a.status]}>
              {attemptLabels[a.status]}
            </Badge>
          ),
        },
        {
          header: "Importe",
          cell: (a) => (
            <span className="num">
              {formatCop(a.amount)} {a.currency}
            </span>
          ),
        },
        {
          header: "Medio",
          cell: (a) => a.method && (methodLabels[a.method] ?? a.method),
        },
        {
          header: "Transacción",
          cell: (a) => (
            <span
              title={a.transactionId}
              className="num block max-w-36 truncate"
            >
              {a.transactionId}
            </span>
          ),
        },
      ]}
    />
  );
}

// «Cobro único»: datos del cobro, sus enlaces de Wompi y sus intentos.
// `charge` undefined = cerrado. Solo muestra; no resuelve revisiones.
export default function ChargeActivityModal({
  charge,
  activity,
  onRetry,
  onClose,
}: {
  charge?: Charge;
  activity: ChargeActivity;
  onRetry: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={charge !== undefined}
      title="Cobro único"
      description={charge?.orderId}
      icon={ReceiptText}
      className="w-190 gap-5"
      onClose={onClose}
    >
      {charge && (
        <DataList
          items={[
            { term: "Concepto", value: charge.concept },
            ...(charge.client
              ? [
                  { term: "Cliente", value: charge.client.name },
                  { term: "Correo", value: charge.client.email },
                  {
                    term: "Tipo de cliente",
                    value: clientTypeLabels[charge.client.type],
                  },
                ]
              : [{ term: "Cliente", value: noClientLabel }]),
            {
              term: "Origen",
              value: sourceLabels[charge.source] ?? charge.source,
            },
            {
              term: "Importe",
              value: (
                <span className="num">
                  {formatCop(charge.amount)} {charge.currency}
                </span>
              ),
            },
            {
              term: "Estado",
              value: (
                <Badge variant={chargeStatusBadges[charge.status]}>
                  {chargeStatusLabels[charge.status]}
                </Badge>
              ),
            },
            ...(charge.reviewReason
              ? [
                  {
                    term: "Motivo de revisión",
                    value: reviewReasonLabels[charge.reviewReason],
                  },
                ]
              : []),
          ]}
        />
      )}
      {activity.state === "error" ? (
        <StatePanel
          kind="error"
          title="No pudimos cargar el detalle"
          text="Revisa tu conexión e intenta de nuevo."
          action={
            <Button variant="secondary" onClick={onRetry}>
              Reintentar
            </Button>
          }
        />
      ) : activity.state === "loading" ? (
        <div aria-busy="true" className="grid gap-3">
          <Skeleton className="w-48" />
          <Skeleton className="w-full" />
          <Skeleton className="w-full" />
        </div>
      ) : (
        <>
          <section className="grid gap-2">
            <h3 className={heading}>Enlaces de pago</h3>
            <Links links={activity.links} />
          </section>
          <section className="grid gap-2">
            <h3 className={heading}>Intentos de pago</h3>
            <Attempts attempts={activity.attempts} />
          </section>
        </>
      )}
    </Modal>
  );
}
