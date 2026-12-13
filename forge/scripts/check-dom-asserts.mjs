import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A failing assert.equal / deepEqual on a DOM node (or node list) makes node:test
// serialise and diff whole JSDOM trees, which has grown test processes to 10-42 GB.
// Compare booleans, ids or text instead: assert.ok(a === b), assert.ok(el === null).
const COMPARISONS =
  /\bassert\.(equal|strictEqual|deepEqual|deepStrictEqual|notEqual|notStrictEqual|notDeepEqual|notDeepStrictEqual)\(/g;
const NODE_EXPRESSION =
  /(?:\b(?:querySelector|querySelectorAll|queryBy\w+|queryAllBy\w+|getBy\w+|getAllBy\w+|findBy\w+|findAllBy\w+|getElementById|getElementsBy\w+|closest)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)|\b(?:activeElement|parentElement|parentNode|firstElementChild|lastElementChild|firstChild|lastChild|nextElementSibling|previousElementSibling|nextSibling|previousSibling|children|childNodes|container|documentElement)|\bdocument\.body)(?:\s*as\s+[\w.]+|\s*[!?])*$/;

function topLevelArguments(source, start) {
  const args = [];
  let current = "";
  let depth = 1;
  let quote = null;
  for (let i = start; i < source.length; i++) {
    const char = source[i];
    if (quote) {
      current += char;
      if (char === "\\") current += source[++i] ?? "";
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      current += char;
      continue;
    }
    if ("([{".includes(char)) depth += 1;
    if (")]}".includes(char)) {
      depth -= 1;
      if (depth === 0) break;
    }
    if (char === "," && depth === 1) {
      args.push(current.trim());
      current = "";
      continue;
    }
    current += char;
  }
  if (current.trim()) args.push(current.trim());
  return args;
}

export function findDomEqualityAsserts(source) {
  const findings = [];
  for (const match of source.matchAll(COMPARISONS)) {
    const args = topLevelArguments(source, match.index + match[0].length);
    const flagged = args
      .slice(0, 2)
      .map((arg) => arg.replace(/\s+/g, " "))
      .filter((arg) => NODE_EXPRESSION.test(arg));
    if (flagged.length === 0) continue;
    findings.push({
      line: source.slice(0, match.index).split("\n").length,
      text: args
        .slice(0, 2)
        .join(", ")
        .replace(/\s+/g, " ")
        .slice(0, 120),
    });
  }
  return findings;
}

export async function checkDomAsserts(root, directories = ["test", "ui/test"]) {
  const problems = [];
  let checked = 0;
  for (const directory of directories) {
    const names = await readdir(path.join(root, directory)).catch(() => []);
    for (const name of names.filter((entry) => /\.test\.tsx?$/.test(entry))) {
      const file = `${directory}/${name}`;
      checked += 1;
      const source = await readFile(path.join(root, file), "utf8");
      for (const finding of findDomEqualityAsserts(source))
        problems.push(`${file}:${finding.line} assert on a DOM node: ${finding.text}`);
    }
  }
  return { checked, problems };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
  const { checked, problems } = await checkDomAsserts(root);
  for (const problem of problems) console.error(problem);
  if (problems.length > 0 || checked === 0) {
    console.error(
      "DOM-node equality asserts are forbidden: a failure makes node:test serialise the whole DOM. Use assert.ok(a === b), assert.ok(el === null) or compare ids and text.",
    );
    process.exit(1);
  }
  console.log(`No DOM-node equality asserts in ${checked} test files.`);
}
