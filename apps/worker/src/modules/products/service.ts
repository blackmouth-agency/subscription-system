import { crudService } from "../../shared/crud.ts";

export const service = crudService({
  table: "products",
  notFound: "Producto no encontrado",
  booleans: ["is_active"],
});
