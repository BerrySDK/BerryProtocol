import { z } from "zod";
import { BERRY_API_EVENT_NAMES } from "../../types/index.js";
import { instanceNameParamsSchema } from "../instance/instance.validators.js";

export { instanceNameParamsSchema };

const eventNameSchema = z.enum(BERRY_API_EVENT_NAMES);

export const setWebhookBodySchema = z.object({
  enabled: z.boolean().default(true),
  url: z.string().url(),
  events: z.array(eventNameSchema).default([]),
  headers: z.record(z.string(), z.string()).optional(),
});
