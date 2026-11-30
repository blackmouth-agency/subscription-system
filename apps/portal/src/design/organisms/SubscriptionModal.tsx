import { Repeat } from "lucide-react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { positiveInt, toOptions, today } from "../../forms";
import type { Subscription } from "../../resources";
import { receivers } from "../../subscriptionLabels";
import Combobox from "../molecules/Combobox";
import FormField from "../molecules/FormField";
import FormFooter from "../molecules/FormFooter";
import Modal from "./Modal";

export type NewSubscription = {
  client_id: string;
  product_id: string;
  price: number;
  cycle_date: string;
  partner_id: string | null;
  commission: number;
  commission_type: string;
  commission_months: number | null;
  receiver: string;
};

// `partner_id` vacío = venta directa.
type FormData = Omit<NewSubscription, "partner_id"> & { partner_id: string };

type Row = { id: string; name: string };

const durations = [
  ["indefinite", "Indefinida"],
  ["months", "N mensualidades"],
  ["once", "Única"],
];

const direct = {
  commission: 0,
  commission_type: "indefinite",
  commission_months: null,
  receiver: "agency",
};

function SubscriptionForm({
  subscription,
  clients,
  products,
  partners,
  clientId = "",
  onSubmit,
  error,
  onClose,
}: {
  subscription?: Subscription;
  clients: Row[];
  products: (Row & { price: number })[];
  partners: Row[];
  clientId?: string;
  onSubmit: (subscription: NewSubscription) => Promise<boolean>;
  error: string;
  onClose: () => void;
}) {
  const {
    register,
    handleSubmit,
    setValue,
    control,
    formState: { errors, isSubmitting },
  } = useForm<FormData>({
    defaultValues: subscription
      ? { ...subscription, partner_id: subscription.partner_id ?? "" }
      : {
          client_id: clientId,
          product_id: "",
          price: NaN,
          cycle_date: today(),
          partner_id: "",
          ...direct,
        },
  });
  const hasPartner = useWatch({ control, name: "partner_id" }) !== "";
  const isMonths = useWatch({ control, name: "commission_type" }) === "months";
  const locked = !!subscription;

  return (
    <form
      noValidate
      className="grid grid-cols-2 gap-5 bg-transparent! p-0! movil:grid-cols-1"
      onSubmit={handleSubmit(async ({ partner_id, ...data }) => {
        const body: NewSubscription = partner_id
          ? { ...data, partner_id }
          : { ...data, ...direct, partner_id: null };
        if (body.commission_type !== "months") body.commission_months = null;
        if (await onSubmit(body)) onClose();
      })}
    >
      <FormField label="Cliente" error={errors.client_id?.message}>
        {(p) => (
          <Controller
            control={control}
            name="client_id"
            rules={{ required: "Elige el cliente." }}
            render={({ field }) => (
              <Combobox
                {...p}
                disabled={locked}
                allLabel="Elige un cliente"
                options={toOptions(clients)}
                value={field.value}
                onChange={field.onChange}
              />
            )}
          />
        )}
      </FormField>
      <FormField label="Producto" error={errors.product_id?.message}>
        {(p) => (
          <Controller
            control={control}
            name="product_id"
            rules={{ required: "Elige el producto." }}
            render={({ field }) => (
              <Combobox
                {...p}
                disabled={locked}
                allLabel="Elige un producto"
                options={toOptions(products)}
                value={field.value}
                onChange={(id) => {
                  field.onChange(id);
                  const product = products.find((x) => x.id === id);
                  if (product) setValue("price", product.price);
                }}
              />
            )}
          />
        )}
      </FormField>
      <FormField label="Precio (COP)" error={errors.price?.message}>
        {(p) => (
          <Input
            {...p}
            type="number"
            inputMode="numeric"
            disabled={locked}
            {...register(
              "price",
              positiveInt("El precio debe ser un entero mayor a 0."),
            )}
          />
        )}
      </FormField>
      <FormField label="Fecha del ciclo" error={errors.cycle_date?.message}>
        {(p) => (
          <Input
            {...p}
            type="date"
            disabled={locked}
            {...register("cycle_date", {
              required: "Elige la fecha del ciclo.",
            })}
          />
        )}
      </FormField>
      <div className="col-span-2 movil:col-span-1">
        <FormField label="Socio">
          {(p) => (
            <Controller
              control={control}
              name="partner_id"
              render={({ field }) => (
                <Combobox
                  {...p}
                  allLabel="Sin socio (venta directa)"
                  options={toOptions(partners)}
                  value={field.value}
                  onChange={field.onChange}
                />
              )}
            />
          )}
        </FormField>
      </div>
      {hasPartner && (
        <>
          <FormField label="Comisión (COP)" error={errors.commission?.message}>
            {(p) => (
              <Input
                {...p}
                type="number"
                inputMode="numeric"
                {...register("commission", {
                  valueAsNumber: true,
                  validate: (commission, { price }) =>
                    (Number.isInteger(commission) &&
                      commission >= 0 &&
                      // En edición el precio está deshabilitado: la API lo
                      // valida.
                      !(price > 0 && commission > price)) ||
                    "La comisión debe ser un entero entre 0 y el precio.",
                })}
              />
            )}
          </FormField>
          <FormField label="Duración">
            {(p) => (
              <NativeSelect {...p} {...register("commission_type")}>
                {durations.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
          {isMonths && (
            <FormField
              label="Mensualidades"
              error={errors.commission_months?.message}
            >
              {(p) => (
                <Input
                  {...p}
                  type="number"
                  inputMode="numeric"
                  {...register(
                    "commission_months",
                    positiveInt(
                      "Las mensualidades deben ser un entero mayor a 0.",
                    ),
                  )}
                />
              )}
            </FormField>
          )}
          <FormField label="Receptor">
            {(p) => (
              <NativeSelect {...p} {...register("receiver")}>
                {Object.entries(receivers).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </NativeSelect>
            )}
          </FormField>
        </>
      )}
      <div className="col-span-2 grid gap-5 movil:col-span-1">
        <FormFooter
          submitLabel={locked ? "Guardar suscripción" : "Crear suscripción"}
          busy={isSubmitting}
          error={error}
          onCancel={onClose}
        />
      </div>
    </form>
  );
}

// Crea (sin `subscription`) o edita solo el socio, la comisión, la duración
// y el receptor (con la suscripción). Se cierra al guardar.
export default function SubscriptionModal({
  open,
  ...props
}: { open: boolean } & React.ComponentProps<typeof SubscriptionForm>) {
  return (
    <Modal
      open={open}
      title={props.subscription ? "Editar suscripción" : "Nueva suscripción"}
      icon={Repeat}
      className="w-160 gap-6"
      onClose={props.onClose}
    >
      <SubscriptionForm {...props} />
    </Modal>
  );
}
