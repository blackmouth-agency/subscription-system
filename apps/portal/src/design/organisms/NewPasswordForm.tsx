import { useState, type FormEvent } from "react";

// Contraseña nueva desde el enlace del correo. `onSubmit` devuelve el
// aviso a mostrar ("" si la guardó).
export default function NewPasswordForm({
  onSubmit,
}: {
  onSubmit: (password: string) => Promise<string>;
}) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      setMessage(await onSubmit(String(form.get("password"))));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form method="post" onSubmit={submit}>
        <label htmlFor="new-password">Contraseña nueva</label>
        <input
          id="new-password"
          name="password"
          type="password"
          autoComplete="new-password"
          enterKeyHint="done"
          required
        />
        <button type="submit" disabled={busy}>
          Guardar contraseña
        </button>
      </form>
      <p role="status">{message}</p>
    </>
  );
}
