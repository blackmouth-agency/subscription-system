import { Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { clientTypeLabels } from "../design/lib/clients";
import RowMenu from "../design/molecules/RowMenu";
import ClientModal, { type ClientData } from "../design/organisms/ClientModal";
import ResourceList from "../design/organisms/ResourceList";
import CollectionsTemplate from "../design/templates/CollectionsTemplate";
import { useAdminResource } from "../hooks/useAdminResource";
import type { Client } from "../resources";

export default function ClientsPage({ accessToken }: { accessToken: string }) {
  const { rows, status, editing, setEditing, save, error, setError, retry } =
    useAdminResource<Client, ClientData>("/clients", accessToken, {
      saveError: "No pudimos guardar el cliente.",
    });
  const [creating, setCreating] = useState(false);
  const create = () => {
    setError("");
    setCreating(true);
  };
  const newButton = (
    <Button onClick={create}>
      <Plus aria-hidden="true" strokeWidth={1.6} className="size-4.5" />
      Nuevo cliente
    </Button>
  );

  return (
    <CollectionsTemplate
      title="Clientes"
      action={status === "ready" && rows.length > 0 ? newButton : undefined}
    >
      <ResourceList
        noun="clientes"
        caption="Clientes"
        rows={rows}
        status={status}
        onRetry={retry}
        searchOf={(c) => `${c.name} ${c.contact_name} ${c.email} ${c.phone}`}
        columns={[
          { header: "Nombre", cell: (c) => c.name },
          { header: "Tipo", cell: (c) => clientTypeLabels[c.type] },
          { header: "Contacto", cell: (c) => c.contact_name },
          { header: "Correo", cell: (c) => c.email },
          { header: "Teléfono", cell: (c) => c.phone },
        ]}
        actions={(c) => (
          <RowMenu
            label={c.name}
            actions={[
              {
                label: "Editar",
                onSelect: () => {
                  setError("");
                  setEditing(c);
                },
              },
              {
                label: "Ver suscripciones",
                onSelect: () =>
                  window.location.assign(
                    `/admin/subscriptions?client_id=${c.id}`,
                  ),
              },
            ]}
          />
        )}
        empty={{
          title: "Todavía no hay clientes",
          text: "Agrega el primero para poder crearle suscripciones.",
          action: newButton,
        }}
      />
      <ClientModal
        open={creating || !!editing}
        client={editing}
        error={error}
        onSubmit={save}
        onClose={() => {
          setCreating(false);
          setEditing(undefined);
        }}
      />
    </CollectionsTemplate>
  );
}
