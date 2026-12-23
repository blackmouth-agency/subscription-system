import { useState } from "react";
import { requestPasswordReset, resetPassword, signIn } from "../auth";
import ForgotPasswordForm from "../design/organisms/ForgotPasswordForm";
import NewPasswordForm from "../design/organisms/NewPasswordForm";
import SignInForm from "../design/organisms/SignInForm";
import AccessTemplate from "../design/templates/AccessTemplate";

const tooShort = "La contraseña debe tener al menos 8 caracteres.";
const linkExpired = "El enlace venció o ya se usó. Pide uno nuevo.";

// El enlace del correo vuelve a `/nueva-contrasena` con `?token=` o, si
// venció o ya se usó, con `?error=INVALID_TOKEN`.
function fromUrl() {
  const params = new URLSearchParams(window.location.search);
  if (window.location.pathname !== "/nueva-contrasena") return {};
  return { token: params.get("token") ?? "", expired: params.has("error") };
}

// Sin sesión: iniciar sesión, pedir el enlace o elegir la contraseña nueva.
// No hay registro: los admins se dan de alta por SQL.
export default function AccessPage({
  onSignedIn,
}: {
  onSignedIn: () => Promise<void>;
}) {
  const [{ token, expired }] = useState(fromUrl);
  const [mode, setMode] = useState<"signin" | "forgot" | "reset">(
    token ? "reset" : "signin",
  );
  const [notice, setNotice] = useState(expired ? linkExpired : "");

  async function handleSignIn(email: string, password: string) {
    const code = await signIn(email, password);
    if (code === "INVALID_EMAIL_OR_PASSWORD")
      return "Correo o contraseña incorrectos.";
    if (code === "429") return "Demasiados intentos. Espera un minuto.";
    if (code) return "No pudimos iniciar sesión. Intenta de nuevo.";
    await onSignedIn();
    return "";
  }

  async function handleForgot(email: string) {
    const code = await requestPasswordReset(email);
    if (code === "429") return "Demasiados intentos. Espera un minuto.";
    if (code) return "No pudimos enviar el enlace. Intenta de nuevo.";
    return `Te llegará un enlace a ${email} para recuperar tu contraseña.`;
  }

  async function handleReset(password: string) {
    const code = await resetPassword(token!, password);
    if (code === "PASSWORD_TOO_SHORT") return tooShort;
    if (code === "INVALID_TOKEN") return linkExpired;
    if (code) return "No pudimos guardar la contraseña. Intenta de nuevo.";
    window.history.replaceState(null, "", "/");
    setNotice("Guardamos tu contraseña. Inicia sesión.");
    setMode("signin");
    return "";
  }

  return (
    <AccessTemplate>
      {mode === "signin" && (
        <SignInForm
          notice={notice}
          onSubmit={handleSignIn}
          onForgot={() => setMode("forgot")}
        />
      )}
      {mode === "forgot" && (
        <ForgotPasswordForm
          onSubmit={handleForgot}
          onBack={() => setMode("signin")}
        />
      )}
      {mode === "reset" && <NewPasswordForm onSubmit={handleReset} />}
    </AccessTemplate>
  );
}
