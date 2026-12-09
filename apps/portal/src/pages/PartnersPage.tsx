import { Plus } from "lucide-react";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import RowMenu from "../design/molecules/RowMenu";
import PartnerModal, {
  type PartnerData,
} from "../design/organisms/PartnerModal";
import ResourceList from "../design/organisms/ResourceList";
import CollectionsTemplate from "../design/templates/CollectionsTemplate";
import { useAdminResource } from "../hooks/useAdminResource";
import type { Partner } from "../resources";

export default function PartnersPage({ accessToken }: { accessToken: string }) {
  const { rows, status, editing, setEditing, save, error, setError, retry } =
    useAdminResource<Partner, PartnerData>("/partners", accessToken, {
      saveError: "No pudimos guardar el socio.",
    });
  const [creating, setCreating] = useState(false);
  const create = () => {
    setError("");
    setCreating(true);
  };
  const newButton = (
    <Button onClick={create}>
      <Plus aria-hidden="true" strokeWidth={1.6} className="size-4.5" />
      Nuevo socio
    </Button>
  );

  return (
    <CollectionsTemplate
      title="Socios"
      action={status === "ready" && rows.length > 0 ? newButton : undefined}
    >
      <ResourceList
        noun="socios"
        caption="Socios"
        rows={rows}
        status={status}
        onRetry={retry}
        searchOf={(p) => `${p.name} ${p.contact_name} ${p.email} ${p.phone}`}
        columns={[
          { header: "Nombre", cell: (p) => p.name },
          { header: "Contacto", cell: (p) => p.contact_name },
          { header: "Correo", cell: (p) => p.email },
          { header: "Teléfono", cell: (p) => p.phone },
          {
            header: "Estado",
            cell: (p) => (
              <Badge
                variant={p.is_active ? "active" : "inactive"}
                className="w-24 justify-center"
              >
                {p.is_active ? "Activo" : "Inactivo"}
              </Badge>
            ),
          },
        ]}
        actions={(p) => (
          <RowMenu
            label={p.name}
            actions={[
              {
                label: "Editar",
                onSelect: () => {
                  setError("");
                  setEditing(p);
                },
              },
            ]}
          />
        )}
        empty={{
          title: "Todavía no hay socios",
          text: "Agrega el primero para asignarle comisiones.",
          action: newButton,
        }}
      />
      <PartnerModal
        open={creating || !!editing}
        partner={editing}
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
