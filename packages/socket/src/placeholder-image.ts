/**
 * @module socket/placeholder-image
 * @description Tiny dependency-free PNG generator. WhatsApp only renders
 * copy-code (cta_copy) buttons in messages whose header has an image, so Berry
 * uses this neutral banner when the caller does not provide one.
 * @license Apache-2.0
 */
import { deflateSync } from "node:zlib";

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

const crc32 = (buffer: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Buffer): Buffer => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

export type RGB = [number, number, number];

/** Diagonal two-colour gradient PNG. */
export const createGradientPng = (
  from: RGB,
  to: RGB,
  width = 800,
  height = 418,
): Buffer => {
  const rowLength = width * 3 + 1;
  const raw = Buffer.alloc(rowLength * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * rowLength;
    raw[row] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const t = (x + y) / (width + height);
      const offset = row + 1 + x * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        raw[offset + channel] = Math.round(from[channel] + (to[channel] - from[channel]) * t);
      }
    }
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

let defaultCopyHeaderImage: Buffer | undefined;

/** Neutral banner used as header image for copy-button messages (cached). */
export const getDefaultCopyHeaderImage = (): Buffer => {
  defaultCopyHeaderImage ??= createGradientPng([124, 58, 237], [56, 189, 248]);
  return defaultCopyHeaderImage;
};
