import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

const mediaDir = mkdtempSync(join(tmpdir(), "berry-media-"));
mkdirSync(join(mediaDir, "sub"));
writeFileSync(join(mediaDir, "sub", "logo.png"), "png");
const outside = mkdtempSync(join(tmpdir(), "berry-secret-"));
writeFileSync(join(outside, ".env"), "API_KEY=secret");
symlinkSync(join(outside, ".env"), join(mediaDir, "link-to-env"));
process.env.BERRY_MEDIA_DIR = mediaDir;

const { resolveMediaPath, toMediaPayload } = await import("../src/utils/media-input.js");

describe("media path guard", () => {
  it("allows files inside BERRY_MEDIA_DIR", async () => {
    assert.ok((await resolveMediaPath("sub/logo.png")).endsWith(join("sub", "logo.png")));
  });

  it("blocks traversal, absolute paths and symlinks escaping the folder", async () => {
    await assert.rejects(resolveMediaPath("../" + join(outside.split("/").pop()!, ".env")), /BERRY_MEDIA_DIR|not found/);
    await assert.rejects(resolveMediaPath(join(outside, ".env")), /BERRY_MEDIA_DIR/);
    await assert.rejects(resolveMediaPath("/etc/passwd"), /BERRY_MEDIA_DIR|not found/);
    await assert.rejects(resolveMediaPath("link-to-env"), /BERRY_MEDIA_DIR/);
    await assert.rejects(resolveMediaPath("."), /BERRY_MEDIA_DIR/);
  });

  it("converts API media inputs", async () => {
    assert.deepEqual(await toMediaPayload({ base64: "aGk=" }), { base64: "aGk=", mimetype: undefined, fileName: undefined });
    assert.equal((await toMediaPayload({ url: "https://x.dev/a.png" })).url, "https://x.dev/a.png");
    await assert.rejects(toMediaPayload({}), /required/);
  });
});
