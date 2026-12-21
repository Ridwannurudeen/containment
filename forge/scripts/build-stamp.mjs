import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const BUILD_STAMP_PLACEHOLDER = "unstamped";
const STAMP_MODULE = "forge/src/build-stamp.js";

/**
 * Hashes the generated backend and shared modules that make up the backend
 * bundle, then writes the hash into the generated build stamp module.
 */
export async function stampBuild(directory) {
  const root = path.join(directory, "src/generated");
  const files = [];
  for (const folder of ["forge/src", "shared"]) {
    for (const name of (await readdir(path.join(root, folder))).sort()) {
      if (name.endsWith(".js") && !(folder === "forge/src" && name === "build-stamp.js"))
        files.push(`${folder}/${name}`);
    }
  }
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(file);
    hash.update("\0");
    hash.update(await readFile(path.join(root, file)));
  }
  const stamp = hash.digest("hex");
  const stampFile = path.join(root, STAMP_MODULE);
  const emitted = await readFile(stampFile, "utf8");
  const placeholder = `"${BUILD_STAMP_PLACEHOLDER}"`;
  if (!emitted.includes(placeholder))
    throw new Error("Generated build stamp module has no placeholder to replace.");
  await writeFile(stampFile, emitted.replace(placeholder, `"${stamp}"`));
  return stamp;
}
