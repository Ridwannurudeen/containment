import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

// A failing assert.equal / deepEqual on a DOM node (or node list) makes node:test
// serialise and diff whole JSDOM trees, which has grown test processes to 10-42 GB.
// Compare booleans, ids or text instead: assert.ok(a === b), assert.ok(el === null).
//
// The check uses the TypeScript type checker: any equality assert whose first or second
// argument has a DOM type (Node, Element, Document, Window, NodeList, HTMLCollection,
// including inside unions, arrays, tuples and object literals) is reported.
const ASSERTIONS = new Set([
  "equal",
  "strictEqual",
  "deepEqual",
  "deepStrictEqual",
  "notEqual",
  "notStrictEqual",
  "notDeepEqual",
  "notDeepStrictEqual",
  "partialDeepStrictEqual",
]);
const DOM_NAMED = /^(NodeList(Of)?|HTMLCollection(Of)?|HTMLFormControlsCollection|Window|(Window & typeof globalThis)|DOMTokenList|NamedNodeMap)$/;
const SCANNED = ["test", "ui/test"];

function isDomType(checker, type, seen = new Set(), depth = 0) {
  if (!type || seen.has(type) || depth > 4) return false;
  seen.add(type);
  if (type.isUnionOrIntersection())
    return type.types.some((part) => isDomType(checker, part, seen, depth + 1));
  if (type.getProperty("nodeType") && type.getProperty("ownerDocument"))
    return true;
  const symbol = type.getSymbol() ?? type.aliasSymbol;
  if (symbol && DOM_NAMED.test(symbol.getName())) return true;
  if (checker.isArrayType(type) || checker.isTupleType(type))
    return checker
      .getTypeArguments(type)
      .some((part) => isDomType(checker, part, seen, depth + 1));
  if (
    symbol &&
    (symbol.flags & (ts.SymbolFlags.ObjectLiteral | ts.SymbolFlags.TypeLiteral)) !== 0
  )
    return checker
      .getPropertiesOfType(type)
      .some((property) =>
        isDomType(
          checker,
          checker.getTypeOfSymbol(property),
          seen,
          depth + 1,
        ),
      );
  return false;
}

function isAssertCall(checker, call) {
  const callee = call.expression;
  if (ts.isPropertyAccessExpression(callee))
    return ASSERTIONS.has(callee.name.text);
  if (ts.isIdentifier(callee) && ASSERTIONS.has(callee.text)) {
    const declaration = checker.getSymbolAtLocation(callee)?.declarations?.[0];
    return declaration !== undefined && ts.isImportSpecifier(declaration);
  }
  return false;
}

function findInSourceFile(checker, sourceFile) {
  const findings = [];
  const visit = (node) => {
    if (ts.isCallExpression(node) && isAssertCall(checker, node)) {
      const flagged = node.arguments
        .slice(0, 2)
        .filter((argument) =>
          isDomType(checker, checker.getTypeAtLocation(argument)),
        );
      if (flagged.length > 0)
        findings.push({
          line:
            sourceFile.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          text: node.arguments
            .slice(0, 2)
            .map((argument) => argument.getText())
            .join(", ")
            .replace(/\s+/g, " ")
            .slice(0, 120),
        });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

function loadOptions(root) {
  const configPath = path.join(root, "tsconfig.json");
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error)
    throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, "\n"));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
  return {
    fileNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true, incremental: false },
  };
}

// `virtual` maps absolute file names to source text that replaces (or adds to) the disk.
function createProgram(root, extra = [], virtual = new Map()) {
  const { fileNames, options } = loadOptions(root);
  const host = ts.createCompilerHost(options, true);
  const readFileOnDisk = host.readFile.bind(host);
  const getSourceFile = host.getSourceFile.bind(host);
  host.fileExists = (name) => virtual.has(path.resolve(name)) || ts.sys.fileExists(name);
  host.readFile = (name) => virtual.get(path.resolve(name)) ?? readFileOnDisk(name);
  host.getSourceFile = (name, languageVersion, ...rest) => {
    const text = virtual.get(path.resolve(name));
    return text === undefined
      ? getSourceFile(name, languageVersion, ...rest)
      : ts.createSourceFile(name, text, languageVersion, true);
  };
  return ts.createProgram([...fileNames, ...extra], options, host);
}

function isScanned(root, fileName) {
  const relative = path.relative(root, path.resolve(fileName)).split(path.sep).join("/");
  return SCANNED.some((directory) => relative.startsWith(`${directory}/`));
}

export function checkDomAsserts(root, virtual = new Map()) {
  const program = createProgram(root, [...virtual.keys()], virtual);
  const checker = program.getTypeChecker();
  const problems = [];
  const perDirectory = new Map(SCANNED.map((directory) => [directory, 0]));
  let checked = 0;
  for (const sourceFile of program.getSourceFiles()) {
    if (!isScanned(root, sourceFile.fileName)) continue;
    const relative = path.relative(root, sourceFile.fileName).split(path.sep).join("/");
    checked += 1;
    for (const directory of SCANNED)
      if (relative.startsWith(`${directory}/`))
        perDirectory.set(directory, perDirectory.get(directory) + 1);
    for (const finding of findInSourceFile(checker, sourceFile))
      problems.push(`${relative}:${finding.line} assert on a DOM node: ${finding.text}`);
  }
  for (const [directory, count] of perDirectory)
    if (count === 0) problems.push(`${directory}: no test files were scanned`);
  return { checked, problems };
}

const PRELUDE = `import assert from "node:assert/strict";
import { equal } from "node:assert/strict";
declare const view: {
  queryByRole(role: string): HTMLElement | null;
  findByRole(role: string): Promise<HTMLElement>;
  queryAllByRole(role: string): HTMLElement[];
  getByRole(role: string): HTMLElement;
};
declare const other: HTMLElement;
declare const holder: { children: string[]; container: string };
`;

// Samples the gate must flag (bad) and must leave alone (good).
const BAD_SAMPLES = {
  direct: `assert.equal(view.queryByRole("button"), null);`,
  variable: `const el = view.queryByRole("button"); assert.equal(el, null);`,
  genericQuery: `assert.equal(document.querySelector<HTMLElement>(".x"), other);`,
  unionCast: `assert.deepEqual(document.body as HTMLElement | null, null);`,
  awaited: `assert.equal((await view.findByRole("alert")), other);`,
  indexed: `assert.strictEqual(view.queryAllByRole("button")[0], other);`,
  arrayWrapper: `assert.deepEqual([view.getByRole("tab")], [other]);`,
  list: `assert.deepStrictEqual(view.queryAllByRole("button"), []);`,
  nodeList: `assert.equal(document.querySelectorAll("li"), other);`,
  objectLiteral: `assert.deepEqual({ node: other }, {});`,
  second: `assert.notEqual(1, other);`,
  bareImport: `equal(other, null);`,
  activeElement: `assert.equal(document.activeElement, other);`,
  window: `assert.equal(window, other);`,
  afterRegexApostrophe: `assert.match("a", /don't)/); assert.equal(other, null);`,
};
const GOOD_SAMPLES = {
  boolean: `assert.ok(view.queryByRole("button") === null);`,
  isSameNode: `assert.equal(other.isSameNode(other), true);`,
  text: `assert.equal(other.textContent, "x");`,
  id: `assert.equal(other.id, "x");`,
  comment: `// assert.equal(view.queryByRole("button"), null);`,
  string: `const s = "assert.equal(other, null)"; assert.equal(s, "x");`,
  nonDomChildren: `assert.deepEqual(holder.children, ["a", "b"]); assert.equal(holder.container, "main");`,
  regexApostrophe: `assert.match("a", /don't)/); assert.equal(1, 1);`,
};

export function selfCheck(root) {
  const file = path.join(root, "test", "__dom_assert_selfcheck__.ts");
  const wrap = (body) => `${PRELUDE}\nexport async function sample() {\n${body}\n}\n`;
  const problems = [];
  const virtual = new Map();
  const names = [];
  for (const [kind, samples] of [["bad", BAD_SAMPLES], ["good", GOOD_SAMPLES]])
    for (const [name, body] of Object.entries(samples)) {
      const key = `${kind}-${name}`;
      names.push(key);
      virtual.set(file.replace("__dom_assert_selfcheck__", `__dom_${key}__`), wrap(body));
    }
  const { problems: found } = checkDomAsserts(root, virtual);
  for (const key of names) {
    const hit = found.some((problem) => problem.includes(`__dom_${key}__.ts`));
    if (key.startsWith("bad-") && !hit) problems.push(`gate missed ${key}`);
    if (key.startsWith("good-") && hit) problems.push(`gate wrongly flagged ${key}`);
  }
  return { samples: names.length, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  const { checked, problems } = checkDomAsserts(root);
  const self = selfCheck(root);
  for (const problem of [...problems, ...self.problems]) console.error(problem);
  if (problems.length > 0 || self.problems.length > 0 || checked === 0) {
    console.error(
      "DOM-node equality asserts are forbidden: a failure makes node:test serialise the whole DOM. Use assert.ok(a === b), assert.ok(el === null) or compare ids and text.",
    );
    process.exit(1);
  }
  console.log(
    `No DOM-node equality asserts in ${checked} test files (self-check: ${self.samples} samples).`,
  );
}
