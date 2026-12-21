import assert from "node:assert/strict";
import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rmdir } from "node:fs/promises";
import Module, { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { build as buildUi } from "vite";
import { stampBuild } from "./build-stamp.mjs";

const directory = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
process.chdir(directory);
const localRequire = createRequire(import.meta.url);
execFileSync(
  process.execPath,
  [
    localRequire.resolve("typescript/bin/tsc"),
    "--project",
    "tsconfig.backend.json",
  ],
  { stdio: "inherit" },
);
for (const name of ["engine", "units", "sample-lab"]) {
  const original = await readFile(`../shared/${name}.ts`, "utf8");
  const map = JSON.parse(
    await readFile(`src/generated/shared/${name}.js.map`, "utf8"),
  );
  assert.equal(
    map.sources.length,
    1,
    `Unexpected source map for shared ${name}`,
  );
  assert.equal(
    createHash("sha256").update(map.sourcesContent[0]).digest("hex"),
    createHash("sha256").update(original).digest("hex"),
    `Generated shared ${name} is stale`,
  );
}
const buildStamp = await stampBuild(directory);
await mkdir("static/build", { recursive: true });
await buildUi({ configFile: "ui/vite.config.ts" });
const adminBuild = {
  bundle: true,
  minify: true,
  target: "es2023",
  legalComments: "none",
};
await Promise.all([
  build({
    ...adminBuild,
    entryPoints: ["static/admin.ts"],
    outfile: "static/build/admin.js",
    format: "iife",
    plugins: [{
      name: "admin-reply-chunk",
      setup(plugin) {
        plugin.onResolve({ filter: /\/admin-replies\.ts$/ }, () => ({
          path: "./admin-replies.js",
          external: true,
        }));
      },
    }],
  }),
  build({
    ...adminBuild,
    entryPoints: ["ui/src/admin-replies.ts"],
    outfile: "static/build/admin-replies.js",
    format: "esm",
  }),
]);
await Promise.all(
  ["index.html", "admin.css"].map((name) =>
    copyFile(`static/${name}`, `static/build/${name}`),
  ),
);

const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
const cliRequire = createRequire(
  path.join(globalRoot, "@forge/cli/package.json"),
);
process.mainModule ??= new Module(fileURLToPath(import.meta.url));
const { getNodeBundler } = cliRequire("@forge/bundler");
const manifest = cliRequire("yaml").parse(
  await readFile("manifest.yml", "utf8"),
);
const logger = {
  info() {},
  debug() {},
  warn: console.warn,
  error: console.error,
};
const noWrapper = () => {
  throw new Error(
    "Runtime wrapper packaging is outside this local compile check.",
  );
};
const configured = getNodeBundler(
  logger,
  { getNodeRuntimeWrapper: noWrapper, getNodeRuntimeLoader: noWrapper },
  {
    async readConfig() {
      return manifest;
    },
  },
);
const bundler = await configured.getBundler();
const getConfigs = bundler.getConfigs.bind(bundler);
bundler.getConfigs = async (args) => {
  const configs = await getConfigs(args);
  for (const config of configs) {
    await rmdir(config.output.path);
    config.output.path = path.join(directory, "dist/forge-bundle");
  }
  return configs;
};
// Run the installed NodeBundler compiler without fetching deployment runtime wrappers.
bundler.getOutput = async (_args, config, stats) => {
  const modules = JSON.stringify(
    stats.toJson({ modules: true, nestedModules: true }).modules,
  );
  for (const name of [
    "shared/engine.js",
    "shared/units.js",
    "shared/sample-lab.js",
  ]) {
    assert(modules.includes(name), `Forge bundler did not include ${name}`);
  }
  return { outputDir: config.output.path };
};
await bundler.bundle({
  appDirectory: directory,
  entryPoints: [
    {
      name: "index",
      path: path.join(directory, "src/generated/forge/src/index.js"),
    },
  ],
});
console.log(
  `Custom UI built; shared source hashes match generated artifacts; @forge/bundler ${cliRequire("@forge/bundler/package.json").version} compiled the generated backend and shared engine; build stamp ${buildStamp}.`,
);
