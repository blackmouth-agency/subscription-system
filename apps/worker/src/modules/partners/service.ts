import { crudService } from "../../shared/crud.ts";

export const service = crudService({
  table: "partners",
  notFound: "Socio no encontrado",
  booleans: ["is_active"],
});
