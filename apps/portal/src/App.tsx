import { useEffect, useState } from "react";
import { changePassword, fetchMe, signOut, type Me } from "./auth";
import ChangePasswordModal from "./design/organisms/ChangePasswordModal";
import NoAccessPanel from "./design/organisms/NoAccessPanel";
import AccessTemplate from "./design/templates/AccessTemplate";
import AccessPage from "./pages/AccessPage";
import ChargesPage from "./pages/ChargesPage";
import ClientsPage from "./pages/ClientsPage";
import PartnersPage from "./pages/PartnersPage";
import PaymentsPage from "./pages/PaymentsPage";
import ProductsPage from "./pages/ProductsPage";
import SubscriptionsPage from "./pages/SubscriptionsPage";
import AdminTemplate from "./templates/AdminTemplate";

const pages: Record<string, () => React.ReactNode> = {
  "/admin/products": () => <ProductsPage />,
  "/admin/clients": () => <ClientsPage />,
  "/admin/subscriptions": () => (
    <SubscriptionsPage
      clientId={
        new URLSearchParams(window.location.search).get("client_id") ??
        undefined
      }
    />
  ),
  "/admin/payments": () => <PaymentsPage />,
  "/admin/charges": () => <ChargesPage />,
  "/admin/partners": () => <PartnersPage />,
};

async function handleChangePassword(current: string, next: string) {
  const code = await changePassword(current, next);
  if (code === "INVALID_PASSWORD")
    return "Tu contraseña actual no es correcta.";
  if (code === "PASSWORD_TOO_SHORT")
    return "La contraseña debe tener al menos 8 caracteres.";
  if (code) return "No pudimos cambiar la contraseña. Intenta de nuevo.";
  return "";
}

// Al abrir, el Worker dice quién tiene la sesión (cookie): nadie, una
// cuenta sin el rol o el admin. Mientras responde no se pinta nada.
export default function App() {
  const [me, setMe] = useState<Me | "forbidden" | null>();
  const [changing, setChanging] = useState(false);
  const resetting = window.location.pathname === "/nueva-contrasena";

  const refresh = () =>
    fetchMe()
      .catch(() => null)
      .then(setMe);
  useEffect(() => {
    if (!resetting) refresh();
  }, [resetting]);

  async function handleSignOut() {
    await signOut();
    setMe(null);
  }

  if (resetting || me === null) return <AccessPage onSignedIn={refresh} />;
  if (me === undefined) return null;
  if (me === "forbidden") {
    return (
      <AccessTemplate>
        <NoAccessPanel onSignOut={handleSignOut} />
      </AccessTemplate>
    );
  }
  return (
    <main className="contenido">
      <AdminTemplate
        email={me.email}
        onAccount={() => setChanging(true)}
        onSignOut={handleSignOut}
      >
        {pages[window.location.pathname]?.()}
      </AdminTemplate>
      <ChangePasswordModal
        open={changing}
        onSubmit={handleChangePassword}
        onClose={() => setChanging(false)}
      />
    </main>
  );
}
