import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { checkDomAsserts, selfCheck } from "./check-dom-asserts.mjs";

const directory = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
process.chdir(directory);
let outbound = 0;
function forbiddenNetwork() {
  outbound += 1;
  throw new Error("Network access is forbidden in local manifest validation.");
}
globalThis.fetch = forbiddenNetwork;
http.request = http.get = https.request = https.get = forbiddenNetwork;

const globalRoot = execSync("npm root -g", { encoding: "utf8" }).trim();
const cliRequire = createRequire(
  path.join(globalRoot, "@forge/cli/package.json"),
);
const { CachedConf, FileSystemReader, listGitIgnoreFiles } =
  cliRequire("@forge/cli-shared");
CachedConf.getCache = () => CachedConf.memoryCache();
const { getClientSideLintersOnly, problemCount } = cliRequire("@forge/lint");
const { tsParser } = cliRequire("@forge/lint/out/parse");
const manifest = cliRequire("yaml").parse(
  await readFile("manifest.yml", "utf8"),
);
assert(manifest.modules["rovo:agent"]?.length, "The native Rovo agent is missing");
assert(manifest.modules["rovo:mcp"]?.length, "The native MCP module is missing");
for (const action of manifest.modules.action)
  assert(
    action.description.length <= 255,
    `Forge rejects action descriptions over 255 characters: ${action.key} has ${action.description.length}`,
  );
assert(
  manifest.permissions.scopes.includes("report:personal-data") &&
    manifest.modules.scheduledTrigger?.some((trigger) =>
      trigger.function === "lab-privacy" && trigger.interval === "hour"),
  "The native release requires scheduled personal-data reporting",
);
assert(
  !["rovo:agentConnector", "endpoint"].some((key) => Object.hasOwn(manifest.modules, key)) &&
    !Object.hasOwn(manifest, "remotes") &&
    !manifest.permissions.scopes.some((scope) => /^read:app-(?:user|system)-token$/.test(scope)),
  "The native release declares a remote module, endpoint, host or token scope",
);
const remoteRuntime = /asfound\.[a-z0-9-]+\.xyz|\b(?:invokeRemote|invokeRemoteResolver|withAgentSync|agentSync|publishNotebook|notebookExport|registerNotebook|retryNotebookSync|publishOnset|remoteRegister|remoteEvidence|queueNotebookSync|completeNotebookSync)\b|\/(?:notebook-trust|a2a\/json-rpc)|["']\/evidence-receipts["']|["'][^"']*\/remote\/src\//;
const config = ts.readConfigFile("tsconfig.backend.json", ts.sys.readFile);
assert(!config.error, "Could not read the backend compiler configuration");
const backend = ts.parseJsonConfigFileContent(config.config, ts.sys, directory);
assert.equal(
  backend.errors.length,
  0,
  "Invalid backend compiler configuration",
);
for (const filename of backend.fileNames) {
  const generated = path.join(
    directory,
    "src/generated",
    path
      .relative(path.dirname(directory), filename)
      .replace(/\.ts$/, ".js.map"),
  );
  const map = JSON.parse(await readFile(generated, "utf8"));
  const sourceHash = createHash("sha256")
    .update(await readFile(filename))
    .digest("hex");
  assert.equal(
    createHash("sha256").update(map.sourcesContent[0]).digest("hex"),
    sourceHash,
    `Generated backend is stale for ${path.relative(directory, filename)}. Run npm run build.`,
  );
}
const snapshot = JSON.parse(
  await readFile("scripts/jira-openapi.json", "utf8"),
);
assert.equal(
  snapshot.provenance.source,
  "https://developer.atlassian.com/cloud/jira/platform/swagger-v3.v3.json",
);
assert.match(snapshot.provenance.sourceSha256, /^[a-f0-9]{64}$/);
process.env.USE_LOCAL_SWAGGER = "true";
for (const name of [
  "LOCAL_JIRA_SWAGGER",
  "LOCAL_JSM_SWAGGER",
  "LOCAL_JSW_SWAGGER",
  "LOCAL_CONF_SWAGGER",
  "LOCAL_CONF_V2_SWAGGER",
  "LOCAL_BB_SWAGGER",
]) {
  process.env[name] = path.join(
    directory,
    name === "LOCAL_JIRA_SWAGGER"
      ? "scripts/jira-openapi.json"
      : "scripts/unused-openapi.json",
  );
}

const source = (
  await Promise.all(
    ["src/jira.ts", "src/workflow.ts", "src/database.ts"].map((file) =>
      readFile(file, "utf8"),
    ),
  )
).join("\n");
const tree = ts.createSourceFile(
  "src/jira.ts",
  source,
  ts.ScriptTarget.Latest,
  true,
);
const transportCalls = [];
function visit(node) {
  if (
    ts.isCallExpression(node) &&
    ((ts.isPropertyAccessExpression(node.expression) &&
      node.expression.expression.kind === ts.SyntaxKind.ThisKeyword &&
      node.expression.name.text === "json") ||
      (ts.isIdentifier(node.expression) && node.expression.text === "requestProperty"))
  ) {
    const [url, method] = node.arguments;
    let route;
    if (ts.isStringLiteral(url) || ts.isNoSubstitutionTemplateLiteral(url))
      route = url.text;
    else if (ts.isTemplateExpression(url))
      route =
        url.head.text +
        url.templateSpans.map((span) => `1${span.literal.text}`).join("");
    else
      throw new Error(
        "Jira transport has a dynamic endpoint that local scope validation cannot inspect.",
      );
    if (method && !ts.isStringLiteral(method))
      throw new Error("Jira transport has a dynamic HTTP method.");
    const verb = method?.text ?? "GET";
    const pathname = route.split("?")[0];
    const match = Object.keys(snapshot.paths).find((candidate) =>
      new RegExp(`^${candidate.replace(/\{[^}]+\}/g, "[^/]+")}$`).test(
        pathname,
      ),
    );
    assert(
      match && snapshot.paths[match][verb.toLowerCase()],
      `No official scope metadata for ${verb} ${pathname}`,
    );
    transportCalls.push(
      `requestJira(${JSON.stringify(route)}, { method: ${JSON.stringify(verb)} });`,
    );
  }
  ts.forEachChild(node, visit);
}
visit(tree);
assert(
  transportCalls.length > 0,
  "No Jira transport operations were inspected",
);
const files = (await readdir("src"))
  .filter((name) => name.endsWith(".ts"))
  .map((name) => `src/${name}`);
files.push("static/admin.ts");
assert.doesNotMatch(
  await readFile("static/index.html", "utf8"),
  remoteRuntime,
  "The admin page includes retired remote runtime code",
);
files.push(
  ...(await readdir("ui/src", { recursive: true }))
    .filter((name) => /\.tsx?$/.test(name))
    .map((name) => path.join("ui/src", name)),
);
// Select JavaScript the way forge lint does: src minus the cwd's .gitignore entries.
const reader = new FileSystemReader();
const linted = (
  await reader.recursiveReadDir("./src", [
    ...(await listGitIgnoreFiles(reader)),
    ".git",
    "node_modules",
  ])
)
  .filter((name) => /jsx?$/.test(path.extname(name)))
  .map((name) => name.split(path.sep).join("/"));
assert(
  linted.includes("src/generated/forge/src/index.js"),
  "Forge lint would not inspect the generated handler file",
);
files.push(...linted);
const inputs = await Promise.all(
  files.map(async (filepath) => {
    const code = await readFile(filepath, "utf8");
    assert.doesNotMatch(code, remoteRuntime, `${filepath} includes retired remote runtime code`);
    const inspected =
      filepath === "src/jira.ts"
        ? `${code}\n${transportCalls.join("\n")}`
        : code;
    return {
      filepath,
      ast: await tsParser(inspected, filepath),
    };
  }),
);
const logger = {
  info: console.log,
  debug() {},
  warn: console.warn,
  error: console.error,
};
const linters = await getClientSideLintersOnly(
  manifest,
  "development",
  logger,
  {
    async getDeprecatedRuntimes() {
      return [];
    },
  },
);
const results = [];
for (const linter of linters) {
  await linter.bootstrap();
  // The CLI's batchExecute catches internal failures; use the same implementation with errors propagated.
  results.push(...(await linter.batchExecuteImpl(inputs)));
}
for (const result of results) {
  for (const entry of [
    ...result.errors,
    ...result.warnings,
    ...result.approvals,
  ])
    console.log(
      `${result.file}:${entry.line}:${entry.column} ${entry.message}`,
    );
}
const count = problemCount(results);
assert.equal(outbound, 0, "Local validation attempted an outbound request");
assert.equal(
  count.errors + count.warnings + count.approvals,
  0,
  `${count.errors} local lint errors, ${count.warnings} warnings and ${count.approvals} approvals required`,
);
// Self-check: a missing handler export is only a lint warning, so prove each one is reported.
const handlerFile = "src/generated/forge/src/index.js";
const methods = manifest.modules.function.map(
  (entry) => entry.handler.split(".")[1],
);
let renamed = await readFile(handlerFile, "utf8");
for (const method of methods) {
  const declaration = new RegExp(
    `^(export (?:const|async function|function) )${method}\\b`,
    "m",
  );
  assert.match(renamed, declaration, `No export for handler ${method}`);
  renamed = renamed.replace(declaration, `$1${method}Renamed`);
}
const renamedInput = {
  filepath: handlerFile,
  ast: await tsParser(renamed, handlerFile),
};
const missing = [];
for (const linter of linters)
  for (const result of await linter.batchExecuteImpl([renamedInput]))
    missing.push(...result.errors, ...result.warnings);
for (const method of methods)
  assert(
    missing.some((entry) => entry.message.includes(`"${method}"`)),
    `Forge lint did not report a missing ${method} export`,
  );
// DOM-node equality asserts make a failing UI test serialise whole DOM trees (10-42 GB seen).
const domAsserts = checkDomAsserts(directory);
const domSelfCheck = selfCheck(directory);
assert.deepEqual(
  domSelfCheck.problems,
  [],
  "The DOM-assert gate must flag every bad sample and pass every good one",
);
assert(domAsserts.checked > 0, "No test files were scanned for DOM asserts");
assert.deepEqual(
  domAsserts.problems,
  [],
  "Compare booleans, ids or text instead of DOM nodes in assert.equal/deepEqual",
);
console.log(
  `No DOM-node equality asserts in ${domAsserts.checked} test files (self-check: ${domSelfCheck.samples} samples).`,
);
console.log(
  `YAML parsed and the native-only source gate passed; ${linters.length} client-side Forge linters ran; ${transportCalls.length} transport calls checked against official public permission metadata; ${outbound} outbound requests; ${methods.length} missing handler exports detected by the self-check.`,
);
console.log(
  "Cloud account/contributor checks, server-side lint and deprecated-runtime feature flags are not checked here. The owner ran cloud forge lint on 6 Dec after npm run build: 0 errors, 0 warnings, 1 approval (SYSTEM_USER_CHANGE_RULE).",
);
