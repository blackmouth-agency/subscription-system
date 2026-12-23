import { crudRoutes } from "../../shared/crud.ts";
import { createPartner, updatePartner } from "./schemas.ts";
import { service } from "./service.ts";

export const partners = crudRoutes(service, {
  create: createPartner,
  update: updatePartner,
});
