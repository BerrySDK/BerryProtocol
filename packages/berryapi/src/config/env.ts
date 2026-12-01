import { config as loadEnv } from "dotenv";
import { z } from "zod";

loadEnv();

export const DEV_API_KEY = "berryapi_dev_key";
const MIN_PRODUCTION_API_KEY_LENGTH = 24;

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().default(3000),
  HOST: z.string().default("0.0.0.0"),
  API_KEY: z.string().default(DEV_API_KEY),
  LOG_LEVEL: z.string().default("info"),
  DATABASE_URL: z.string().default("file:./berryapi.sqlite"),
  BERRY_SQLITE_PATH: z.string().default("berrysdk.db"),
  BERRY_AUTH_FOLDER: z.string().default(".berry-sessions"),
  BERRY_WEBHOOK_TIMEOUT_MS: z.coerce.number().default(5000),
  BERRY_WS_PATH: z.string().default("/ws"),
  /** Only files inside this folder can be sent/read through the "path" field. */
  BERRY_MEDIA_DIR: z.string().default("./media"),
}).superRefine((value, ctx) => {
  if (value.NODE_ENV !== "production") {
    return;
  }

  if (value.API_KEY === DEV_API_KEY || value.API_KEY.length < MIN_PRODUCTION_API_KEY_LENGTH) {
    ctx.addIssue({
      code: "custom",
      path: ["API_KEY"],
      message:
        `API_KEY must be set to a secret of at least ${MIN_PRODUCTION_API_KEY_LENGTH} characters in production `
        + "(generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\").",
    });
  }
});

export const env = envSchema.parse(process.env);
export const isUsingDevApiKey = env.API_KEY === DEV_API_KEY;
export type Env = typeof env;
