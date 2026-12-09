import { CalendarDays } from "lucide-react";
import { useForm } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { positiveInt, text, today } from "../../forms";
import type { Installment } from "../../resources";
import { installmentStatuses, paymentMethods } from "../../subscriptionLabels";
import { formatCop, formatDate } from "../lib/format";
import FormField from "../molecules/FormField";
import FormFooter from "../molecules/FormFooter";
import Modal from "./Modal";
import ResourceTable from "./ResourceTable";

export type NewPayment = {
  amount: number;
  paid_at: string;
  method: string;
  reference: string;
};

function PaymentForm({
  onSubmit,
  error,
}: {
  onSubmit: (payment: NewPayment) => Promise<boolean>;
  error: string;
}) {
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<NewPayment>({
    defaultValues: { paid_at: today(), method: "transfer" },
  });
  return (
    <form
      noValidate
      className="grid grid-cols-2 gap-5 bg-transparent! p-0! movil:grid-cols-1"
      onSubmit={handleSubmit(async (payment) => {
        if (await onSubmit(payment)) reset();
      })}
    >
      <h3 className="col-span-2 text-panel movil:col-span-1">Registrar pago</h3>
      <FormField label="Importe recibido (COP)" error={errors.amount?.message}>
        {(p) => (
          <Input
            {...p}
            type="number"
            inputMode="numeric"
            {...register(
              "amount",
              positiveInt("El importe debe ser un entero mayor a 0."),
            )}
          />
        )}
      </FormField>
      <FormField label="Fecha del pago" error={errors.paid_at?.message}>
        {(p) => (
          <Input
            {...p}
            type="date"
            max={today()}
            {...register("paid_at", {
              required: "Elige la fecha.",
              validate: (date) =>
                date <= today() || "La fecha no puede ser futura.",
            })}
          />
        )}
      </FormField>
      <FormField label="Medio">
        {(p) => (
          <NativeSelect {...p} {...register("method")}>
            {Object.entries(paymentMethods).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </NativeSelect>
        )}
      </FormField>
      <FormField
        label="Referencia (opcional)"
        error={errors.reference?.message}
      >
        {(p) => <Input {...p} {...register("reference", text(200))} />}
      </FormField>
      <div className="col-span-2 grid gap-5 movil:col-span-1">
        <FormFooter
          submitLabel="Registrar pago"
          busy={isSubmitting}
          error={error}
          onCancel={() => reset()}
        />
      </div>
    </form>
  );
}

// «Mensualidades» de una suscripción y su formulario de pago. La
// primera mensualidad (`to_activate`) solo se paga desde aquí.
// `installments` undefined = cerrado.
export default function InstallmentsModal({
  installments,
  paymentError,
  onPay,
  onClose,
}: {
  installments?: Installment[];
  paymentError: string;
  onPay: (payment: NewPayment) => Promise<boolean>;
  onClose: () => void;
}) {
  return (
    <Modal
      open={installments !== undefined}
      title="Mensualidades"
      icon={CalendarDays}
      className="w-190 gap-6"
      onClose={onClose}
    >
      {installments?.length === 0 ? (
        <p className="text-tenue">Sin mensualidades</p>
      ) : (
        <ResourceTable
          caption="Mensualidades"
          rows={installments ?? []}
          columns={[
            { header: "Periodo", cell: (i) => formatDate(i.due_date) },
            { header: "Monto", cell: (i) => formatCop(i.amount) },
            {
              header: "Estado",
              cell: (i) => installmentStatuses[i.display_status],
            },
          ]}
        />
      )}
      <PaymentForm onSubmit={onPay} error={paymentError} />
    </Modal>
  );
}
