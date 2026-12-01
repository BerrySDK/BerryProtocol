import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { env } from "../config/env.js";
import { HttpError } from "../utils/http-error.js";

const digest = (value: string) => createHash("sha256").update(value).digest();
const expectedKeyDigest = digest(env.API_KEY);

/** Constant-time comparison so the key cannot be guessed through response timing. */
const isValidApiKey = (token: string): boolean => timingSafeEqual(digest(token), expectedKeyDigest);

const publicPrefixes = ["/info", "/docs", "/documentation", "/docs/json", env.BERRY_WS_PATH];

export const authMiddleware = async (request: FastifyRequest, _reply: FastifyReply) => {
  const requestPath = request.url.split("?", 1)[0];
  const studioPageOrAsset =
    (requestPath === "/studio" || requestPath.startsWith("/studio/"))
    && !requestPath.startsWith("/studio/api/");

  if (
    requestPath === "/"
    || requestPath === "/favicon.ico"
    || studioPageOrAsset
    || publicPrefixes.some((prefix) => requestPath === prefix || requestPath.startsWith(`${prefix}/`))
  ) {
    return;
  }

  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    throw new HttpError(401, "Missing bearer token.");
  }

  const token = header.slice("Bearer ".length).trim();
  if (!isValidApiKey(token)) {
    throw new HttpError(401, "Invalid API key.");
  }
};
