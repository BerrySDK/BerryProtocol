import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import type { MediaPayload } from "@berrysdk/core";
import { env } from "../config/env.js";
import { HttpError } from "./http-error.js";

export interface MediaInput {
  url?: string;
  path?: string;
  base64?: string;
  mimetype?: string;
  fileName?: string;
}

/**
 * Resolves a user supplied file path, refusing anything outside BERRY_MEDIA_DIR
 * (prevents reading arbitrary server files such as .env through the API).
 */
export const resolveMediaPath = async (path: string): Promise<string> => {
  const baseDir = resolve(env.BERRY_MEDIA_DIR);
  const candidate = resolve(baseDir, path);

  let realBase: string;
  let realCandidate: string;
  try {
    [realBase, realCandidate] = await Promise.all([realpath(baseDir), realpath(candidate)]);
  } catch {
    throw new HttpError(400, `File not found inside the media folder (${env.BERRY_MEDIA_DIR}).`);
  }

  const rel = relative(realBase, realCandidate);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
    throw new HttpError(
      400,
      `"path" must point to a file inside BERRY_MEDIA_DIR (${env.BERRY_MEDIA_DIR}). Use url or base64 for other sources.`,
    );
  }

  return realCandidate;
};

/** Converts API media fields (url / path / base64) into an SDK MediaPayload. */
export const toMediaPayload = async (input: MediaInput): Promise<MediaPayload> => {
  if (input.base64) {
    return { base64: input.base64, mimetype: input.mimetype, fileName: input.fileName };
  }

  if (input.path) {
    return { path: await resolveMediaPath(input.path), mimetype: input.mimetype, fileName: input.fileName };
  }

  if (input.url) {
    return { url: input.url, mimetype: input.mimetype, fileName: input.fileName };
  }

  throw new HttpError(400, "url, path or base64 is required.");
};
