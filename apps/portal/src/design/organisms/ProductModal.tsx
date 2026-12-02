import { Package } from "lucide-react";
import { useForm } from "react-hook-form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { maxLength, positiveInt, requiredName } from "../../forms";
import FormField from "../molecules/FormField";
import FormFooter from "../molecules/FormFooter";
import Modal from "./Modal";

export type NewProduct = {
  name: string;
  description: string;
  price: number;
};

function ProductForm({
  onSubmit,
  error,
  onClose,
}: {
  onSubmit: (product: NewProduct) => Promise<boolean>;
  error: string;
  onClose: () => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<NewProduct>();
  return (
    <form
      noValidate
      className="grid gap-5 bg-transparent! p-0!"
      onSubmit={handleSubmit(async (product) => {
        if (await onSubmit(product)) onClose();
      })}
    >
      <FormField label="Nombre" error={errors.name?.message}>
        {(p) => <Input {...p} {...register("name", requiredName)} />}
      </FormField>
      <FormField label="Descripción" error={errors.description?.message}>
        {(p) => (
          <Textarea
            {...p}
            {...register("description", { maxLength: maxLength(500) })}
          />
        )}
      </FormField>
      <FormField label="Precio (COP)" error={errors.price?.message}>
        {(p) => (
          <Input
            {...p}
            type="number"
            inputMode="numeric"
            {...register(
              "price",
              positiveInt("El precio debe ser un entero mayor a 0."),
            )}
          />
        )}
      </FormField>
      <FormFooter
        submitLabel="Crear producto"
        busy={isSubmitting}
        error={error}
        onCancel={onClose}
      />
    </form>
  );
}

// «Nuevo producto». `onSubmit` devuelve true si guardó y el modal se cierra.
export default function ProductModal({
  open,
  ...props
}: { open: boolean } & React.ComponentProps<typeof ProductForm>) {
  return (
    <Modal
      open={open}
      title="Nuevo producto"
      icon={Package}
      className="gap-6"
      onClose={props.onClose}
    >
      <ProductForm {...props} />
    </Modal>
  );
}
