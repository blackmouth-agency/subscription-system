import { Handshake } from "lucide-react";
import { Controller, useForm } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { text } from "../../forms";
import type { Partner } from "../../resources";
import CheckboxField from "../molecules/CheckboxField";
import ContactFields, { type ContactData } from "../molecules/ContactFields";
import FormField from "../molecules/FormField";
import FormFooter from "../molecules/FormFooter";
import Modal from "./Modal";

export type PartnerData = ContactData & {
  receiving_account: string;
  is_active: boolean;
};

function PartnerForm({
  partner,
  onSubmit,
  error,
  onClose,
}: {
  partner?: Partner;
  onSubmit: (data: PartnerData) => Promise<boolean>;
  error: string;
  onClose: () => void;
}) {
  const {
    register,
    control,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<PartnerData>({ defaultValues: partner ?? { is_active: true } });
  return (
    <form
      noValidate
      className="grid gap-5 bg-transparent! p-0!"
      onSubmit={handleSubmit(async (data) => {
        if (await onSubmit(data)) onClose();
      })}
    >
      <ContactFields register={register} errors={errors} />
      <FormField
        label="Cuenta receptora"
        error={errors.receiving_account?.message}
      >
        {(p) => <Input {...p} {...register("receiving_account", text(200))} />}
      </FormField>
      <Controller
        control={control}
        name="is_active"
        render={({ field }) => (
          <CheckboxField
            label="Activo"
            checked={field.value}
            onCheckedChange={(checked) => field.onChange(checked === true)}
          />
        )}
      />
      <FormFooter
        submitLabel={partner ? "Guardar socio" : "Crear socio"}
        busy={isSubmitting}
        error={error}
        onCancel={onClose}
      />
    </form>
  );
}

// Crea (sin `partner`) o edita (con el socio). Se cierra al guardar.
export default function PartnerModal({
  open,
  ...props
}: { open: boolean } & React.ComponentProps<typeof PartnerForm>) {
  return (
    <Modal
      open={open}
      title={props.partner ? "Editar socio" : "Nuevo socio"}
      icon={Handshake}
      className="gap-6"
      onClose={props.onClose}
    >
      <PartnerForm {...props} />
    </Modal>
  );
}
