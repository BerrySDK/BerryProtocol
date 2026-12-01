// Cross-platform replacement for the old PowerShell clean script:
// removes every packages/*/dist folder and .tsbuildinfo file.
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

const packagesDir = new URL("../packages/", import.meta.url);
const entries = await readdir(packagesDir, { withFileTypes: true });

await Promise.all(
  entries
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => {
      const packageDir = join(packagesDir.pathname, entry.name);
      return [
        rm(join(packageDir, "dist"), { recursive: true, force: true }),
        rm(join(packageDir, ".tsbuildinfo"), { force: true }),
        rm(join(packageDir, "tsconfig.tsbuildinfo"), { force: true }),
      ];
    }),
);

console.log("Cleaned build output of", entries.length, "packages.");
