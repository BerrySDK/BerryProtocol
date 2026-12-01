import { z } from "zod";
import { BERRY_API_EVENT_NAMES } from "../../types/index.js";
import { instanceNameParamsSchema } from "../instance/instance.validators.js";

export { instanceNameParamsSchema };

const eventNameSchema = z.enum(BERRY_API_EVENT_NAMES);

export const setSettingsBodySchema = z.object({
  rejectCall: z.boolean().optional(),
  readMessages: z.boolean().optional(),
  syncFullHistory: z.boolean().optional(),
  alwaysOnline: z.boolean().optional(),
  webhookByEvents: z.boolean().optional(),
  events: z.array(eventNameSchema).optional(),
});
