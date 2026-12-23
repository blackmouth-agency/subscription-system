import { KeyRound } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import FormField from "../molecules/FormField";
import FormFooter from "../molecules/FormFooter";
import Modal from "./Modal";

type Passwords = { current: string; next: string };

// `onSubmit` devuelve el error a mostrar o "" si cambió la contraseña.
function ChangePasswordForm({
  onSubmit,
  onClose,
}: {
  onSubmit: (current: string, next: string) => Promise<string>;
  onClose: () => void;
}) {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<Passwords>();
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  if (done) {
    return (
      <div className="grid gap-5">
        <Alert>Cambiamos tu contraseña.</Alert>
        <Button onClick={onClose}>Listo</Button>
      </div>
    );
  }
  return (
    <form
      noValidate
      className="grid gap-5 bg-transparent! p-0!"
      onSubmit={handleSubmit(async ({ current, next }) => {
        const failure = await onSubmit(current, next);
        setError(failure);
        if (!failure) setDone(true);
      })}
    >
      <FormField label="Contraseña actual" error={errors.current?.message}>
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="current-password"
            {...register("current", { required: "Escribe tu contraseña." })}
          />
        )}
      </FormField>
      <FormField label="Contraseña nueva" error={errors.next?.message}>
        {(p) => (
          <Input
            {...p}
            type="password"
            autoComplete="new-password"
            {...register("next", { required: "Escribe la nueva." })}
          />
        )}
      </FormField>
      <FormFooter
        submitLabel="Cambiar contraseña"
        busy={isSubmitting}
        error={error}
        onCancel={onClose}
      />
    </form>
  );
}

export default function ChangePasswordModal({
  open,
  ...props
}: { open: boolean } & React.ComponentProps<typeof ChangePasswordForm>) {
  return (
    <Modal
      open={open}
      title="Cambiar contraseña"
      icon={KeyRound}
      onClose={props.onClose}
    >
      <ChangePasswordForm {...props} />
    </Modal>
  );
}
