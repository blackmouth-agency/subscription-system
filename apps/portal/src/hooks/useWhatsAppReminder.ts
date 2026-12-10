import axios, { type AxiosInstance } from "axios";
import { useState } from "react";
import type { ClientData } from "../design/organisms/ClientModal";
import type { Client } from "../resources";

type Failure = { message: string; clientId?: string };

// Aviso de cobro por WhatsApp (historia 14): la API arma el mensaje y el
// enlace `wa.me`; aquí se abre en otra pestaña. Si el teléfono del cliente
// no sirve, se ofrece editarlo sin salir de la página.
export function useWhatsAppReminder(api: AxiosInstance) {
  const [failure, setFailure] = useState<Failure>();
  const [client, setClient] = useState<Client>();
  const [clientError, setClientError] = useState("");
  const [saved, setSaved] = useState(false);

  async function remind(subscriptionId: string, clientId: string) {
    // La pestaña se abre en el mismo clic: abrirla después de la respuesta
    // la expone al bloqueador de ventanas emergentes.
    const tab = window.open("", "_blank");
    setSaved(false);
    try {
      const { data } = await api.get<{ url: string }>(
        `/subscriptions/${subscriptionId}/reminder`,
      );
      setFailure(undefined);
      if (tab) {
        tab.opener = null;
        tab.location.href = data.url;
      } else {
        window.open(data.url, "_blank", "noopener");
      }
    } catch (e) {
      tab?.close();
      const status = axios.isAxiosError(e) ? e.response?.status : undefined;
      // 409 y 422 traen la regla de negocio en español.
      setFailure({
        message:
          axios.isAxiosError(e) && (status === 409 || status === 422)
            ? e.response?.data.message
            : "No pudimos preparar el aviso. Intenta de nuevo.",
        clientId: status === 422 ? clientId : undefined,
      });
    }
  }

  async function editClient() {
    try {
      const { data } = await api.get<Client[]>("/clients");
      const found = data.find((c) => c.id === failure?.clientId);
      if (!found) throw new Error("not found");
      setClientError("");
      setClient(found);
    } catch {
      setFailure({ message: "No pudimos cargar el cliente." });
    }
  }

  async function saveClient(body: ClientData) {
    if (!client) return false;
    try {
      await api.patch(`/clients/${client.id}`, body);
      setFailure(undefined);
      setSaved(true);
      return true;
    } catch {
      setClientError("No pudimos guardar el cliente.");
      return false;
    }
  }

  return {
    remind,
    // Aviso para la página: error (con «Editar cliente» si aplica) o el
    // cliente recién guardado.
    notice: failure
      ? {
          message: failure.message,
          destructive: true,
          action: failure.clientId
            ? { label: "Editar cliente", onClick: editClient }
            : undefined,
        }
      : saved
        ? { message: "Guardamos el cliente. Ya puedes volver a avisar." }
        : undefined,
    dismiss: () => {
      setFailure(undefined);
      setSaved(false);
    },
    client,
    clientError,
    saveClient,
    closeClient: () => setClient(undefined),
  };
}
