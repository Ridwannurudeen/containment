import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
const cliRequire = createRequire(path.join(globalRoot, "@forge/cli/package.json"));
const { version: cliVersion } = cliRequire("./package.json");
const manifestEntry = cliRequire.resolve("@forge/manifest");
const { version: schemaVersion } = cliRequire(path.resolve(manifestEntry, "../../package.json"));
const { SchemaValidator } = cliRequire("@forge/manifest");
const schema = cliRequire("@forge/manifest/schema.json");
const bytes = await readFile(new URL("../manifest.yml", import.meta.url));
const hash = createHash("sha256").update(bytes).digest("hex");
const source = bytes.toString("utf8");

console.log(`Forge CLI ${cliVersion}, @forge/manifest ${schemaVersion}, manifest.yml SHA-256 ${hash}`);
const result = await new SchemaValidator(schema).validate({
  yamlContent: cliRequire("yaml").parse(source),
  yamlContentByLine: source.split("\n"),
});
for (const { line, column, level, message } of result.errors ?? [])
  console.error(`manifest.yml:${line}:${column} ${level}: ${message}`);
if (result.success) console.log("Direct Forge schema validation passed.");
else process.exitCode = 1;
