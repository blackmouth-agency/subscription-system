import { z } from "zod";
import { updateBody } from "../../shared/schemas.ts";

const productFields = {
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500),
  price: z.number().int().positive(),
};

export const createProduct = z.object({
  ...productFields,
  description: productFields.description.default(""),
});

export const updateProduct = updateBody(productFields);
