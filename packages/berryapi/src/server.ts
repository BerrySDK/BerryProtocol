import { buildApp } from "./app.js";
import { env, isUsingDevApiKey } from "./config/env.js";
import { logger } from "./utils/logger.js";

const start = async () => {
  const app = await buildApp();
  await app.listen({
    host: env.HOST,
    port: env.PORT,
  });
  logger.info({ host: env.HOST, port: env.PORT }, "BerryAPI server started");

  if (isUsingDevApiKey) {
    logger.warn(
      "BerryAPI is using the default development API_KEY. Set a strong API_KEY before exposing this server.",
    );
  }
};

start().catch((error) => {
  logger.error({ err: error }, "failed to start BerryAPI");
  process.exitCode = 1;
});
