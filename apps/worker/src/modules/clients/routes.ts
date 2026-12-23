import { crudRoutes } from "../../shared/crud.ts";
import { createClient, updateClient } from "./schemas.ts";
import { service } from "./service.ts";

export const clients = crudRoutes(service, {
  create: createClient,
  update: updateClient,
});
