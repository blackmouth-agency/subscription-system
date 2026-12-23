import { useState, type FormEvent } from "react";

// Correo y contraseña. `onSubmit` devuelve el aviso a mostrar ("" si entró).
export default function SignInForm({
  notice = "",
  onSubmit,
  onForgot,
}: {
  notice?: string;
  onSubmit: (email: string, password: string) => Promise<string>;
  onForgot: () => void;
}) {
  const [message, setMessage] = useState(notice);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      setMessage(
        await onSubmit(String(form.get("email")), String(form.get("password"))),
      );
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
        <label htmlFor="password">Contraseña</label>
        <input
          id="password"
          name="password"
          type="password"
          autoComplete="current-password"
          enterKeyHint="done"
          required
        />
        <button type="submit" disabled={busy}>
          Iniciar sesión
        </button>
      </form>
      <button type="button" className="enlace" onClick={onForgot}>
        ¿Olvidaste tu contraseña?
      </button>
      <p role="status">{message}</p>
    </>
  );
}
