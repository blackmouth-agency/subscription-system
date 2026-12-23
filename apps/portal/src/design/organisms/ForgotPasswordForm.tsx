import { useState, type FormEvent } from "react";

// Pide el enlace para elegir una contraseña nueva. `onSubmit` devuelve el
// aviso a mostrar.
export default function ForgotPasswordForm({
  onSubmit,
  onBack,
}: {
  onSubmit: (email: string) => Promise<string>;
  onBack: () => void;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      setMessage(await onSubmit(String(form.get("email"))));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form method="post" onSubmit={submit}>
        <label htmlFor="email">Correo</label>
        <input
          id="email"
          name="email"
          type="email"
          autoComplete="username"
          spellCheck={false}
          required
        />
        <button type="submit" disabled={busy}>
          Enviar enlace
        </button>
      </form>
      <button type="button" className="enlace" onClick={onBack}>
        Volver a iniciar sesión
      </button>
      <p role="status">{message}</p>
    </>
  );
}
