import type { FieldErrors, UseFormRegister } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { requiredName, text, trim } from "../../forms";
import FormField from "./FormField";

export type ContactData = {
  name: string;
  contact_name: string;
  email: string;
  phone: string;
};

// Nombre, contacto, correo y teléfono: comunes a clientes y socios.
export default function ContactFields<T extends ContactData>({
  register,
  errors,
}: {
  register: UseFormRegister<T>;
  errors: FieldErrors<T>;
}) {
  // Los nombres de campo de T no se resuelven en genérico: un solo cast.
  const reg = register as unknown as UseFormRegister<ContactData>;
  const err = errors as FieldErrors<ContactData>;
  return (
    <>
      <FormField label="Nombre o razón social" error={err.name?.message}>
        {(p) => <Input {...p} {...reg("name", requiredName)} />}
      </FormField>
      <FormField label="Contacto" error={err.contact_name?.message}>
        {(p) => <Input {...p} {...reg("contact_name", text(100))} />}
      </FormField>
      <div className="grid grid-cols-2 gap-4 movil:grid-cols-1">
        <FormField label="Correo" error={err.email?.message}>
          {(p) => (
            <Input
              {...p}
              type="email"
              {...reg("email", { setValueAs: trim })}
            />
          )}
        </FormField>
        <FormField label="Teléfono / WhatsApp" error={err.phone?.message}>
          {(p) => <Input {...p} type="tel" {...reg("phone", text(30))} />}
        </FormField>
      </div>
    </>
  );
}
