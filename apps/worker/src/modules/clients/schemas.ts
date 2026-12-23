import { z } from "zod";
import {
  contactCreate,
  contactFields,
  updateBody,
} from "../../shared/schemas.ts";

export const createClient = z.object(contactCreate);

export const updateClient = updateBody(contactFields);
