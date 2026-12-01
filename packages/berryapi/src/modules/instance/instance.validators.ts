import { z } from "zod";
import { BERRY_API_EVENT_NAMES } from "../../types/index.js";

const eventNameSchema = z.enum(BERRY_API_EVENT_NAMES);

export const instanceNameParamsSchema = z.object({
  instanceName: z.string().min(1),
});

export const createInstanceBodySchema = z.object({
  instanceName: z.string().min(1),
  authMethod: z.enum(["qr", "pairing_code", "link"]).default("qr"),
  phoneNumber: z.string().optional(),
  webhook: z
    .object({
      url: z.string().url().optional(),
      events: z.array(eventNameSchema).optional(),
    })
    .optional(),
  settings: z
    .object({
      rejectCall: z.boolean().optional(),
      readMessages: z.boolean().optional(),
      syncFullHistory: z.boolean().optional(),
    })
    .optional(),
});

export const setPresenceBodySchema = z.object({
  presence: z.enum(["available", "composing", "recording", "paused", "unavailable"]),
  jid: z.string().optional(),
});
