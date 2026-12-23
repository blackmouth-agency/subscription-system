import { Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatCop } from "../design/lib/format";
import RowMenu from "../design/molecules/RowMenu";
import ProductModal, {
  type NewProduct,
} from "../design/organisms/ProductModal";
import ResourceList from "../design/organisms/ResourceList";
import CollectionsTemplate from "../design/templates/CollectionsTemplate";
import { useAdminResource } from "../hooks/useAdminResource";
import type { Product } from "../resources";

export default function ProductsPage() {
  const { rows, status, editing, setEditing, save, error, setError, retry } =
    useAdminResource<Product, NewProduct>("/products", {
      saveError: "No pudimos guardar el producto.",
    });
  const [creating, setCreating] = useState(false);
  const create = () => {
    setError("");
    setCreating(true);
  };
  const newButton = (
    <Button onClick={create}>
      <Plus aria-hidden="true" strokeWidth={1.6} className="size-4.5" />
      Nuevo producto
    </Button>
  );

  return (
    <CollectionsTemplate
      title="Productos"
      action={status === "ready" && rows.length > 0 ? newButton : undefined}
    >
      <ResourceList
        noun="productos"
        caption="Productos"
        rows={rows}
        status={status}
        onRetry={retry}
        searchOf={(p) => `${p.name} ${p.description}`}
        columns={[
          { header: "Nombre", cell: (p) => p.name },
          { header: "Descripción", cell: (p) => p.description },
          {
            header: "Precio",
            cell: (p) => (
              <span className="num whitespace-nowrap">
                {formatCop(p.price)}
              </span>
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
          title: "Todavía no hay productos",
          text: "Crea el primero para poder suscribir clientes.",
          action: newButton,
        }}
      />
      <ProductModal
        open={creating || !!editing}
        product={editing}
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
