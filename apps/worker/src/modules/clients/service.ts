import { crudService } from "../../shared/crud.ts";

export const service = crudService({
  table: "clients",
  notFound: "Cliente no encontrado",
});
