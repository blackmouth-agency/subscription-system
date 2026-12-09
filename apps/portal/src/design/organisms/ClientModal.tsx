import { Users } from "lucide-react";
import { useForm } from "react-hook-form";
import type { Client } from "../../resources";
import ContactFields, { type ContactData } from "../molecules/ContactFields";
import FormFooter from "../molecules/FormFooter";
import Modal from "./Modal";

export type ClientData = ContactData;

function ClientForm({
  client,
  onSubmit,
  error,
  onClose,
}: {
  client?: Client;
  onSubmit: (data: ClientData) => Promise<boolean>;
  error: string;
  onClose: () => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<ClientData>({ defaultValues: client });
  return (
    <form
      noValidate
      className="grid gap-5 bg-transparent! p-0!"
      onSubmit={handleSubmit(async (data) => {
        if (await onSubmit(data)) onClose();
      })}
    >
      <ContactFields register={register} errors={errors} />
      <FormFooter
        submitLabel={client ? "Guardar cliente" : "Crear cliente"}
        busy={isSubmitting}
        error={error}
        onCancel={onClose}
      />
    </form>
  );
}

// Crea (sin `client`) o edita (con el cliente). Se cierra al guardar.
export default function ClientModal({
  open,
  ...props
}: { open: boolean } & React.ComponentProps<typeof ClientForm>) {
  return (
    <Modal
      open={open}
      title={props.client ? "Editar cliente" : "Nuevo cliente"}
      icon={Users}
      className="gap-6"
      onClose={props.onClose}
    >
      <ClientForm {...props} />
    </Modal>
  );
}
