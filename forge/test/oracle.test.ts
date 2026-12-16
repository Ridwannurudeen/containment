import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { crc32, inflateRawSync } from "node:zlib";

// An independent reader for docs/validation/mass-v3-oracle.xlsx: its own unzip, its own formula
// parser and evaluator. Nothing here is shared with the generator that wrote the workbook.

type Value = number | string | boolean | null;
type Operand = Value | Value[];
type Node =
  | { kind: "literal"; value: Value }
  | { kind: "ref"; sheet: string | null; from: string; to: string | null }
  | { kind: "name"; name: string }
  | { kind: "negate"; operand: Node }
  | { kind: "binary"; op: string; left: Node; right: Node }
  | { kind: "call"; name: string; args: Node[] };
type Token =
  | { kind: "num"; value: number }
  | { kind: "str"; value: string }
  | { kind: "ref"; sheet: string | null; from: string; to: string | null }
  | { kind: "word"; value: string }
  | { kind: "op"; value: string };
interface Cell {
  formula: string | null;
  value: Value;
}
interface Workbook {
  order: string[];
  sheets: Map<string, Map<string, Cell>>;
  names: Map<string, { sheet: string; from: string; to: string | null }>;
}
type Verdict = "conform" | "fail" | "indeterminate" | "out of scope";
interface ReferenceRow {
  id: string;
  value: number;
  lot: string;
  customer: string;
  shipped: boolean;
  verdict: Verdict;
  reason: string;
  calibrationIds: string[];
  inScope: boolean;
  rootUseAt?: string;
  stepObservation?: string;
  earlierObservation?: string;
  stepBias?: number;
  stepCorrected?: number;
  stepU?: number;
  stepSpanU?: number;
  boundedLow?: number;
  boundedHigh?: number;
}
interface ReferencePackage {
  results: Record<
    "baseline" | "july" | "corrected" | "onsetAmended",
    { rows: ReferenceRow[] }
  >;
  failure: {
    id: string;
    instrument: string;
    at: string;
    deviation: number;
    U: number;
    k: number;
  };
  observations: Record<string, [string, string, number, number][]>;
  adjustments: {
    id: string;
    instrument: string;
    at: string;
    standard: string;
    point: number;
    U: number;
    k: number;
  }[];
}

const directory = new URL("../../../../docs/validation/", import.meta.url);
const generator = fileURLToPath(
  new URL("reference/generate-oracle.mjs", directory),
);
const reference: ReferencePackage = JSON.parse(
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL("reference/generate.mjs", directory)), "--json"],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  ),
);
const csvLines = readFileSync(new URL("v3-reference.csv", directory), "utf8")
  .trimEnd()
  .split("\n");
const numbersDoc = readFileSync(new URL("../numbers.md", directory), "utf8");
const workbookBytes = readFileSync(new URL("mass-v3-oracle.xlsx", directory));

const PACK = "Practitioner Pack";
const PINNED = new Set(["July 14 preview", "Onset amended export"]);
const SCENARIOS = [
  { sheet: "Saved Step", key: "baseline" },
  { sheet: "July 14 preview", key: "july" },
  { sheet: "Corrected export", key: "corrected" },
  { sheet: "Onset amended export", key: "onsetAmended" },
] as const;
const ROWS = 71;
const INPUT_COLUMNS = new Set(["A", "B", "C", "E", "X", "Y"]);
const FORMULA_COLUMNS = [
  "F",
  "G",
  "H",
  "I",
  "J",
  "K",
  "L",
  "M",
  "N",
  "O",
  "P",
  "Q",
  "R",
  "S",
  "T",
  "U",
  "V",
  "W",
  "Z",
  "AA",
  "AB",
  "AC",
  "AD",
  "AE",
  "AF",
  "AG",
  "AH",
  "AI",
  "AJ",
  "AK",
  "AL",
  "AM",
  "AN",
  "AO",
];

// ---------- zip and XML ----------

function unzip(bytes: Buffer): Map<string, string> {
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "no end of central directory");
  const parts = new Map<string, string>();
  let at = bytes.readUInt32LE(end + 16);
  for (let index = 0; index < bytes.readUInt16LE(end + 10); index++) {
    assert.equal(
      bytes.readUInt32LE(at),
      0x02014b50,
      "bad central directory record",
    );
    const method = bytes.readUInt16LE(at + 10);
    const size = bytes.readUInt32LE(at + 20);
    const nameLength = bytes.readUInt16LE(at + 28);
    const local = bytes.readUInt32LE(at + 42);
    const name = bytes.toString("utf8", at + 46, at + 46 + nameLength);
    const start =
      local +
      30 +
      bytes.readUInt16LE(local + 26) +
      bytes.readUInt16LE(local + 28);
    const packed = bytes.subarray(start, start + size);
    assert.ok(
      method === 0 || method === 8,
      `${name} uses zip method ${method}`,
    );
    const data = method === 8 ? inflateRawSync(packed) : packed;
    assert.equal(
      data.length,
      bytes.readUInt32LE(at + 24),
      `${name} has the wrong size`,
    );
    assert.equal(
      crc32(data),
      bytes.readUInt32LE(at + 16),
      `${name} fails its CRC check`,
    );
    parts.set(name, data.toString("utf8"));
    at +=
      46 +
      nameLength +
      bytes.readUInt16LE(at + 30) +
      bytes.readUInt16LE(at + 32);
  }
  return parts;
}

const decode = (text: string) =>
  text.replace(
    /&(lt|gt|quot|apos|amp);/g,
    (_, entity: string) =>
      ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[entity]!,
  );
const attribute = (attributes: string, name: string) =>
  new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1];

function readWorkbook(parts: Map<string, string>): Workbook {
  const workbookXml = parts.get("xl/workbook.xml");
  const relations = parts.get("xl/_rels/workbook.xml.rels");
  assert.ok(workbookXml && relations, "workbook parts missing");
  const targets = new Map(
    [...relations.matchAll(/<Relationship ([^>]*)\/>/g)].map(
      ([, attributes]) => [
        attribute(attributes, "Id")!,
        attribute(attributes, "Target")!,
      ],
    ),
  );
  const book: Workbook = { order: [], sheets: new Map(), names: new Map() };
  for (const [, attributes] of workbookXml.matchAll(/<sheet ([^>]*)\/>/g)) {
    const name = decode(attribute(attributes, "name")!);
    const xml = parts.get(`xl/${targets.get(attribute(attributes, "r:id")!)}`);
    assert.ok(xml, `sheet ${name} missing`);
    const cells = new Map<string, Cell>();
    for (const [, attrs, body = ""] of xml.matchAll(
      /<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      const type = attribute(attrs, "t");
      const formula = /<f>([\s\S]*?)<\/f>/.exec(body)?.[1];
      const raw =
        type === "inlineStr"
          ? /<t>([\s\S]*?)<\/t>/.exec(body)?.[1]
          : /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value: Value = null;
      if (raw !== undefined) {
        value =
          type === "str" || type === "inlineStr"
            ? decode(raw)
            : type === "b"
              ? raw === "1"
              : Number(raw);
      }
      cells.set(attribute(attrs, "r")!, {
        formula: formula === undefined ? null : decode(formula),
        value,
      });
    }
    book.order.push(name);
    book.sheets.set(name, cells);
  }
  for (const [, label, target] of workbookXml.matchAll(
    /<definedName name="([^"]+)">([^<]+)<\/definedName>/g,
  )) {
    const match = /^'((?:[^']|'')+)'!([$A-Z0-9]+)(?::([$A-Z0-9]+))?$/.exec(
      decode(target),
    );
    assert.ok(match, `cannot read defined name ${label}`);
    book.names.set(label, {
      sheet: match[1].replaceAll("''", "'"),
      from: match[2].replaceAll("$", ""),
      to: match[3]?.replaceAll("$", "") ?? null,
    });
  }
  return book;
}

// ---------- formula language ----------

function tokenize(text: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const readRef = (): string => {
    const match = /^\$?[A-Z]{1,3}\$?\d+/.exec(text.slice(i));
    assert.ok(match, `expected a cell reference in ${text}`);
    i += match[0].length;
    return match[0].replaceAll("$", "");
  };
  const range = (sheet: string | null) => {
    const from = readRef();
    let to: string | null = null;
    if (text[i] === ":") {
      i++;
      to = readRef();
    }
    tokens.push({ kind: "ref", sheet, from, to });
  };
  while (i < text.length) {
    const rest = text.slice(i);
    const char = text[i];
    if (char === '"') {
      let j = i + 1;
      let value = "";
      while (true) {
        assert.ok(j < text.length, `unterminated string in ${text}`);
        if (text[j] === '"' && text[j + 1] === '"') {
          value += '"';
          j += 2;
        } else if (text[j] === '"') break;
        else value += text[j++];
      }
      tokens.push({ kind: "str", value });
      i = j + 1;
    } else if (char === "'") {
      let j = i + 1;
      let sheet = "";
      while (!(text[j] === "'" && text[j + 1] !== "'")) {
        if (text[j] === "'") j++;
        sheet += text[j++];
      }
      assert.equal(text[j + 1], "!", `expected ! after sheet name in ${text}`);
      i = j + 2;
      range(sheet);
    } else if (/^\$?[A-Z]{1,3}\$?\d+(?![A-Za-z0-9_(])/.test(rest)) {
      range(null);
    } else if (/^\d/.test(rest)) {
      const [number] = /^\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(rest)!;
      tokens.push({ kind: "num", value: Number(number) });
      i += number.length;
    } else if (/^[A-Za-z_]/.test(rest)) {
      const [word] = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(rest)!;
      tokens.push({ kind: "word", value: word });
      i += word.length;
    } else {
      const op =
        ["<>", "<=", ">="].find((pair) => rest.startsWith(pair)) ?? char;
      assert.ok(
        "+-*/^&=<>(),".includes(op) || op.length === 2,
        `unexpected ${op} in ${text}`,
      );
      tokens.push({ kind: "op", value: op });
      i += op.length;
    }
  }
  return tokens;
}

const PRECEDENCE: string[][] = [
  ["=", "<>", "<", ">", "<=", ">="],
  ["&"],
  ["+", "-"],
  ["*", "/"],
  ["^"],
];

function parseFormula(text: string): Node {
  const tokens = tokenize(text);
  let at = 0;
  const isOp = (value: string) => {
    const token = tokens[at];
    return token?.kind === "op" && token.value === value;
  };
  const take = (value: string) => {
    assert.ok(isOp(value), `expected ${value} in ${text}`);
    at++;
  };
  const level = (depth: number): Node => {
    if (depth === PRECEDENCE.length) return unary();
    let node = level(depth + 1);
    for (
      let token = tokens[at];
      token?.kind === "op" && PRECEDENCE[depth].includes(token.value);
      token = tokens[at]
    ) {
      at++;
      node = {
        kind: "binary",
        op: token.value,
        left: node,
        right: level(depth + 1),
      };
    }
    return node;
  };
  const unary = (): Node => {
    if (!isOp("-")) return primary();
    at++;
    return { kind: "negate", operand: unary() };
  };
  const primary = (): Node => {
    const token = tokens[at++];
    assert.ok(token, `formula ends early: ${text}`);
    switch (token.kind) {
      case "num":
      case "str":
        return { kind: "literal", value: token.value };
      case "ref":
        return {
          kind: "ref",
          sheet: token.sheet,
          from: token.from,
          to: token.to,
        };
      case "word": {
        if (token.value === "TRUE" || token.value === "FALSE")
          return { kind: "literal", value: token.value === "TRUE" };
        if (!isOp("(")) return { kind: "name", name: token.value };
        at++;
        const args: Node[] = [];
        while (!isOp(")")) {
          args.push(level(0));
          if (!isOp(")")) take(",");
        }
        at++;
        return { kind: "call", name: token.value, args };
      }
      case "op": {
        assert.equal(token.value, "(", `unexpected ${token.value} in ${text}`);
        const node = level(0);
        take(")");
        return node;
      }
    }
  };
  const node = level(0);
  assert.equal(at, tokens.length, `unread input in ${text}`);
  return node;
}

const columnNumber = (letters: string) =>
  [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0);
const columnLetters = (number: number): string =>
  number <= 26
    ? String.fromCharCode(64 + number)
    : columnLetters(Math.floor((number - 1) / 26)) +
      String.fromCharCode(65 + ((number - 1) % 26));

function evaluator(book: Workbook) {
  const memo = new Map<string, Value>();
  const pending = new Set<string>();
  const cell = (sheet: string, ref: string): Value => {
    const key = `${sheet}!${ref}`;
    if (memo.has(key)) return memo.get(key)!;
    assert.ok(!pending.has(key), `circular reference at ${key}`);
    const entry = book.sheets.get(sheet)?.get(ref);
    let value: Value = entry?.value ?? null;
    if (entry?.formula !== null && entry?.formula !== undefined) {
      pending.add(key);
      value = scalar(evaluate(parseFormula(entry.formula), sheet));
      pending.delete(key);
    }
    memo.set(key, value);
    return value;
  };
  const block = (sheet: string, from: string, to: string): Value[] => {
    const [, c1, r1] = /^([A-Z]+)(\d+)$/.exec(from)!;
    const [, c2, r2] = /^([A-Z]+)(\d+)$/.exec(to)!;
    const values: Value[] = [];
    for (let r = Number(r1); r <= Number(r2); r++) {
      for (let c = columnNumber(c1); c <= columnNumber(c2); c++)
        values.push(cell(sheet, `${columnLetters(c)}${r}`));
    }
    return values;
  };
  const numeric = (value: Operand): number => {
    if (value === null) return 0;
    assert.equal(
      typeof value,
      "number",
      `#VALUE!: ${JSON.stringify(value)} is not a number`,
    );
    return value as number;
  };
  const scalar = (value: Operand): Value => {
    assert.ok(!Array.isArray(value), "a range where a single value belongs");
    return value;
  };
  const list = (value: Operand): Value[] => {
    assert.ok(Array.isArray(value), "a single value where a range belongs");
    return value;
  };
  const blankAs = (value: Value, other: Value): Value =>
    value !== null
      ? value
      : typeof other === "number"
        ? 0
        : typeof other === "boolean"
          ? false
          : "";
  const equal = (left: Value, right: Value) =>
    blankAs(left, right) === blankAs(right, left);
  const compare = (left: Value, right: Value) => {
    const a = blankAs(left, right);
    const b = blankAs(right, left);
    assert.equal(
      typeof a,
      typeof b,
      `cannot order ${JSON.stringify(a)} and ${JSON.stringify(b)}`,
    );
    return a! < b! ? -1 : a! > b! ? 1 : 0;
  };
  const evaluate = (node: Node, sheet: string): Operand => {
    const run = (child: Node) => evaluate(child, sheet);
    switch (node.kind) {
      case "literal":
        return node.value;
      case "ref":
        return node.to
          ? block(node.sheet ?? sheet, node.from, node.to)
          : cell(node.sheet ?? sheet, node.from);
      case "name": {
        const target = book.names.get(node.name);
        assert.ok(target, `#NAME? ${node.name}`);
        return target.to
          ? block(target.sheet, target.from, target.to)
          : cell(target.sheet, target.from);
      }
      case "negate":
        return -numeric(run(node.operand));
      case "binary": {
        const left = scalar(run(node.left));
        const right = scalar(run(node.right));
        switch (node.op) {
          case "+":
            return numeric(left) + numeric(right);
          case "-":
            return numeric(left) - numeric(right);
          case "*":
            return numeric(left) * numeric(right);
          case "/":
            return numeric(left) / numeric(right);
          case "^":
            return numeric(left) ** numeric(right);
          case "&":
            return `${left ?? ""}${right ?? ""}`;
          case "=":
            return equal(left, right);
          case "<>":
            return !equal(left, right);
          case "<":
            return compare(left, right) < 0;
          case ">":
            return compare(left, right) > 0;
          case "<=":
            return compare(left, right) <= 0;
          case ">=":
            return compare(left, right) >= 0;
        }
        assert.fail(`unknown operator ${node.op}`);
      }
      case "call": {
        const args = () => node.args.map(run);
        switch (node.name) {
          case "IF":
            return scalar(run(node.args[0]))
              ? run(node.args[1])
              : run(node.args[2]);
          case "AND":
            return args().every((value) => scalar(value) === true);
          case "OR":
            return args().some((value) => scalar(value) === true);
          case "NOT":
            return !scalar(run(node.args[0]));
          case "MIN":
            return Math.min(...args().map(numeric));
          case "MAX":
            return Math.max(...args().map(numeric));
          case "SQRT":
            return Math.sqrt(numeric(run(node.args[0])));
          case "INDEX": {
            const [range, position] = args();
            const values = list(range);
            const index = numeric(position);
            assert.ok(
              index >= 1 && index <= values.length,
              `#REF! INDEX ${index}`,
            );
            return values[index - 1];
          }
          case "MATCH": {
            const [key, range, kind] = args();
            const values = list(range);
            const wanted = scalar(key);
            let found = -1;
            if (numeric(kind) === 0)
              found = values.findIndex((value) => equal(value, wanted));
            else
              values.forEach((value, index) => {
                if (value !== null && compare(value, wanted) <= 0)
                  found = index;
              });
            assert.ok(found >= 0, `#N/A MATCH ${JSON.stringify(wanted)}`);
            return found + 1;
          }
          case "COUNTA":
            return list(args()[0]).filter((value) => value !== null).length;
          case "COUNTIF":
          case "COUNTIFS": {
            const values = args();
            const first = list(values[0]);
            return first.filter((_, index) => {
              for (let pair = 0; pair < values.length; pair += 2) {
                if (!equal(list(values[pair])[index], scalar(values[pair + 1])))
                  return false;
              }
              return true;
            }).length;
          }
          case "MID": {
            const [text, start, length] = args();
            return String(scalar(text) ?? "").slice(
              numeric(start) - 1,
              numeric(start) - 1 + numeric(length),
            );
          }
        }
        return assert.fail(`#NAME? function ${node.name}`);
      }
    }
  };
  return cell;
}

// ---------- verification ----------

const sameNumber = (left: number, right: number) =>
  Math.abs(left - right) <= 1e-9 * Math.max(1, Math.abs(right));
const isoOf = (serial: Value) =>
  new Date(
    Date.UTC(1899, 11, 30) + (serial as number) * 86_400_000,
  ).toISOString();
const fixed = (value: Value) => (value as number).toFixed(9);

function verify(parts: Map<string, string>): number {
  const book = readWorkbook(parts);
  assert.deepEqual(
    book.order,
    [PACK, ...SCENARIOS.map(({ sheet }) => sheet)],
    "sheet order",
  );
  const value = evaluator(book);

  // 1. Every formula evaluates to the value the workbook caches.
  let formulas = 0;
  const stale: string[] = [];
  for (const [sheet, cells] of book.sheets) {
    for (const [ref, { formula, value: cached }] of cells) {
      if (formula === null) continue;
      formulas++;
      const computed = value(sheet, ref);
      const agrees =
        typeof computed === "number" && typeof cached === "number"
          ? sameNumber(computed, cached)
          : (cached ?? "") === (computed ?? "");
      if (!agrees)
        stale.push(
          `${sheet}!${ref} (${formula}) evaluates to ${JSON.stringify(computed)} but caches ${JSON.stringify(cached)}`,
        );
    }
  }
  assert.deepEqual(
    stale,
    [],
    `cached values disagree with their formulas:\n${stale.join("\n")}`,
  );

  // 2. The scenario tabs carry live formulas for every row and agree with the frozen reference.
  for (const { sheet, key } of SCENARIOS) {
    const cells = book.sheets.get(sheet)!;
    const rows = reference.results[key].rows;
    assert.equal(rows.length, ROWS);
    rows.forEach((expected, index) => {
      const r = index + 2;
      const where = `${sheet} ${expected.id}`;
      for (const letter of [
        ...FORMULA_COLUMNS,
        ...(sheet === "Saved Step" ? [] : ["D"]),
      ]) {
        assert.ok(
          cells.get(`${letter}${r}`)?.formula,
          `${sheet}!${letter}${r} is not a live formula`,
        );
      }
      for (const letter of [
        ...INPUT_COLUMNS,
        ...(sheet === "Saved Step" ? ["D"] : []),
      ]) {
        assert.equal(
          cells.get(`${letter}${r}`)?.formula ?? null,
          null,
          `${sheet}!${letter}${r} should be an input`,
        );
      }
      const at = (letter: string) => value(sheet, `${letter}${r}`);
      assert.equal(at("A"), expected.id, `${where} identity`);
      assert.equal(at("D"), expected.value, `${where} value`);
      assert.equal(at("M"), expected.verdict, `${where} verdict`);
      assert.equal(at("N"), expected.reason, `${where} reason`);
      assert.equal(
        at("O"),
        expected.calibrationIds.join(" / "),
        `${where} calibration path`,
      );
      assert.equal(at("E"), expected.lot, `${where} lot`);
      assert.equal(at("F"), expected.shipped, `${where} shipped`);
      assert.equal(at("G"), expected.customer, `${where} customer`);
      assert.equal(at("AB"), expected.inScope, `${where} scope`);
      assert.equal(
        at("AO"),
        expected.verdict === "fail" || expected.verdict === "indeterminate",
        `${where} review flag`,
      );
      if (!expected.inScope) return;
      assert.equal(isoOf(at("P")), expected.rootUseAt, `${where} root use`);
      assert.equal(
        at("Q"),
        expected.stepObservation,
        `${where} Step observation`,
      );
      assert.equal(
        at("R"),
        expected.earlierObservation,
        `${where} earlier observation`,
      );
      const numbers: [string, number | undefined][] = [
        ["S", expected.stepBias],
        ["T", expected.stepCorrected],
        ["U", expected.stepU],
        ["V", expected.boundedLow],
        ["W", expected.boundedHigh],
        ["AN", expected.stepSpanU],
      ];
      for (const [letter, number] of numbers)
        assert.equal(
          fixed(at(letter)),
          number!.toFixed(9),
          `${where} ${letter}`,
        );
    });
  }

  for (const { sheet } of SCENARIOS) {
    const cells = book.sheets.get(sheet)!;
    const summaries = [...cells.keys()].filter((ref) => /^AQ\d+$/.test(ref) && ref !== "AQ2");
    assert.equal(summaries.length, 17, `${sheet} summary rows`);
    for (const ref of summaries) {
      const target = ref.replace("AQ", "AR");
      assert.ok(cells.get(target)?.formula, `${sheet}!${target} is not a live formula`);
    }
  }

  // 3. Every column of v3-reference.csv, cell for cell.
  const header = csvLines[0].split(",");
  assert.equal(csvLines.length, ROWS + 1);
  const savedColumns = header.slice(0, 23);
  const scenarioColumns: Record<
    string,
    [string, string, (value: Value) => string]
  > = {
    july_verdict: ["July 14 preview", "M", String],
    corrected_value_mg: ["Corrected export", "D", String],
    corrected_verdict: ["Corrected export", "M", String],
    step_span_uncertainty_mg: ["Saved Step", "AN", fixed],
    july_step_additive_uncertainty_mg: ["July 14 preview", "U", fixed],
    july_step_span_uncertainty_mg: ["July 14 preview", "AN", fixed],
    corrected_step_additive_uncertainty_mg: ["Corrected export", "U", fixed],
    corrected_step_span_uncertainty_mg: ["Corrected export", "AN", fixed],
    onset_amended_value_mg: ["Onset amended export", "D", String],
    onset_amended_verdict: ["Onset amended export", "M", String],
  };
  assert.deepEqual(
    header.slice(23),
    Object.keys(scenarioColumns),
    "v3-reference.csv columns",
  );
  csvLines.slice(1).forEach((line, index) => {
    assert.ok(
      !line.includes('"'),
      "v3-reference.csv needs a quote-aware reader",
    );
    const fields = line.split(",");
    const r = index + 2;
    fields.forEach((field, c) => {
      const name = header[c];
      let text: string;
      if (c < savedColumns.length) {
        const cellValue = value("Saved Step", `${columnLetters(c + 1)}${r}`);
        if (cellValue === "" || cellValue === null) text = "";
        else if (name === "timestamp" || name === "root_use_at")
          text = isoOf(cellValue);
        else if (c >= 18) text = fixed(cellValue);
        else text = String(cellValue);
      } else {
        const [sheet, letter, format] = scenarioColumns[name];
        const cellValue = value(sheet, `${letter}${r}`);
        text = cellValue === "" ? "" : format(cellValue);
      }
      assert.equal(text, field, `v3-reference.csv row ${r} ${name}`);
    });
  });

  // 4. The Practitioner Pack inputs, answer key and exports.
  const pack = book.sheets.get(PACK)!;
  const rowWhere = (column: string, text: string) => {
    const found = [...pack].filter(
      ([ref, cell]) =>
        ref.replace(/\d+$/, "") === column && cell.value === text,
    );
    assert.equal(
      found.length,
      1,
      `${PACK} should hold "${text}" once in column ${column}`,
    );
    return Number(found[0][0].replace(/^[A-Z]+/, ""));
  };
  const packValue = (ref: string) => value(PACK, ref);
  const { failure } = reference;
  const failureRow = rowWhere("A", "Failed standard");
  const inputLines = numbersDoc.slice(numbersDoc.indexOf("## Assessment inputs")).split("\n");
  const inputStart = inputLines.findIndex((line) => line.startsWith("|"));
  const inputEnd = inputLines.findIndex((line, index) => index > inputStart && !line.startsWith("|"));
  const inputs = new Map(inputLines.slice(inputStart + 2, inputEnd).map((line) => {
    const [label, text] = line.split("|").slice(1, 3).map((cell) => cell.trim());
    return [label, text];
  }));
  const savedOnset = inputs.get("Saved onset (UTC)");
  assert.equal(packValue(`B${failureRow}`), inputs.get("Failed standard"), "failed standard matches numbers.md");
  assert.equal(isoOf(packValue(`B${failureRow + 2}`)), inputs.get("Failed calibration (UTC)"), "failed calibration matches numbers.md");
  assert.equal(String(packValue(`B${failureRow + 3}`)), inputs.get("As-found error (mg)"), "as-found error matches numbers.md");
  assert.equal(packValue(`B${rowWhere("A", "Policy")}`), inputs.get("Policy"), "policy matches numbers.md");
  assert.equal(packValue(`B${rowWhere("A", "Asset-tag event")}`), inputs.get("Asset-tag event"), "asset-tag event matches numbers.md");
  assert.equal(isoOf(packValue(`B${rowWhere("A", "Saved onset (UTC)")}`)), savedOnset, "saved onset matches numbers.md");
  for (const { sheet } of SCENARIOS) {
    const pin = book.sheets.get(sheet)!.get("AR2");
    if (PINNED.has(sheet)) {
      assert.ok(pin?.formula, `${sheet}!AR2 is not a live formula`);
      assert.equal(isoOf(value(sheet, "AR2")), savedOnset, `${sheet} pins the saved onset from numbers.md`);
    } else assert.equal(pin, undefined, `${sheet} must not pin an onset`);
  }
  assert.deepEqual(
    [
      packValue(`B${failureRow}`),
      packValue(`B${failureRow + 1}`),
      isoOf(packValue(`B${failureRow + 2}`)),
      packValue(`B${failureRow + 3}`),
      packValue(`B${failureRow + 4}`),
      packValue(`B${failureRow + 5}`),
    ],
    [
      failure.instrument,
      failure.id,
      failure.at,
      failure.deviation,
      failure.U,
      failure.k,
    ],
    "failed REF-100G inputs",
  );
  const history = [
    ...reference.observations[failure.instrument].map(
      ([id, day, deviation, U]) => [
        id,
        `${day}T09:00:00.000Z`,
        deviation,
        U,
        2,
      ],
    ),
    [failure.id, failure.at, failure.deviation, failure.U, failure.k],
  ];
  const historyRow = rowWhere("A", history[0][0] as string);
  history.forEach((expected, index) =>
    assert.deepEqual(
      ["A", "B", "C", "D", "E"]
        .map((letter) => packValue(`${letter}${historyRow + index}`))
        .map((cellValue, c) => (c === 1 ? isoOf(cellValue) : cellValue)),
      expected,
      `REF-100G history row ${index + 1}`,
    ),
  );
  const adjustmentRow = rowWhere("A", reference.adjustments[0].id);
  reference.adjustments.forEach((expected, index) =>
    assert.deepEqual(
      ["A", "B", "C", "D", "E", "F", "G"]
        .map((letter) => packValue(`${letter}${adjustmentRow + index}`))
        .map((cellValue, c) => (c === 2 ? isoOf(cellValue) : cellValue)),
      [
        expected.id,
        expected.instrument,
        expected.at,
        expected.standard,
        expected.point,
        expected.U,
        expected.k,
      ],
      `adjustment ${expected.id}`,
    ),
  );
  const lotRow = rowWhere("A", "Lot");
  const lots = [
    ...new Map(
      reference.results.baseline.rows.map(({ lot, customer, shipped }) => [
        lot,
        [customer, shipped],
      ]),
    ),
  ];
  lots.forEach(([lot, [customer, shipped]], index) =>
    assert.deepEqual(
      ["A", "C", "D"].map((letter) =>
        packValue(`${letter}${lotRow + 1 + index}`),
      ),
      [lot, customer, shipped],
      `lot ${lot}`,
    ),
  );

  const afterHeading = numbersDoc
    .slice(numbersDoc.indexOf("## Results"))
    .split("\n");
  const firstLine = afterHeading.findIndex((line) => line.startsWith("|"));
  const lastLine = afterHeading.findIndex(
    (line, index) => index > firstLine && !line.startsWith("|"),
  );
  const table = afterHeading.slice(firstLine, lastLine);
  const answerRow = rowWhere("A", "Figure");
  const answerHeader = ["A", "B", "C", "D", "E", "F"].map((letter) =>
    packValue(`${letter}${answerRow}`),
  );
  assert.deepEqual(
    table[0]
      .split("|")
      .slice(1, -1)
      .map((text) => text.trim()),
    answerHeader,
    "answer key columns",
  );
  const figures = table.slice(2);
  assert.equal(figures.length, 13);
  figures.forEach((line, index) => {
    const expected = line
      .split("|")
      .slice(1, -1)
      .map((text) => text.trim().replaceAll("**", ""));
    const r = answerRow + 1 + index;
    assert.equal(packValue(`A${r}`), expected[0], `answer key row ${r}`);
    ["B", "C", "D", "E", "F"].forEach((letter, c) => {
      assert.ok(
        pack.get(`${letter}${r}`)?.formula,
        `${PACK}!${letter}${r} is not a live formula`,
      );
      assert.equal(
        String(packValue(`${letter}${r}`)),
        expected[c + 1],
        `answer key ${expected[0]}, ${answerHeader[c + 1]}`,
      );
    });
  });

  for (const file of [
    "original-export.csv",
    "corrected-export.csv",
    "onset-amended-export.csv",
  ]) {
    const lines = readFileSync(new URL(file, directory), "utf8")
      .trimEnd()
      .split("\n");
    const title = [...pack.values()].filter(
      (cell) =>
        typeof cell.value === "string" && cell.value.endsWith(`(${file})`),
    );
    assert.equal(title.length, 1, `${PACK} should title ${file} once`);
    const first = rowWhere("A", title[0].value as string) + 1;
    lines.forEach((line, index) =>
      assert.equal(
        packValue(`A${first + index}`),
        line,
        `${file} line ${index + 1}`,
      ),
    );
  }
  return formulas;
}

// ---------- tests ----------

const genuine = unzip(workbookBytes);
const SAVED_XML = "xl/worksheets/sheet2.xml";
const FAIL_ROW =
  2 +
  reference.results.baseline.rows.findIndex(({ id }) => id === "GP-BAL01-03");

/** Re-evaluates every formula and rewrites its cached value, as a spreadsheet does when a file is saved. */
function recache(parts: Map<string, string>): Map<string, string> {
  const book = readWorkbook(parts);
  const value = evaluator(book);
  const result = new Map(parts);
  book.order.forEach((sheet, index) => {
    const part = `xl/worksheets/sheet${index + 1}.xml`;
    result.set(
      part,
      result
        .get(part)!
        .replace(
          /<c r="([A-Z]+\d+)"( s="\d+")?(?: t="\w+")?><f>([\s\S]*?)<\/f><v>[\s\S]*?<\/v><\/c>/g,
          (_, ref: string, style = "", formula: string) => {
            const computed = value(sheet, ref);
            const text =
              typeof computed === "boolean"
                ? computed
                  ? "1"
                  : "0"
                : String(computed ?? "")
                    .replaceAll("&", "&amp;")
                    .replaceAll("<", "&lt;")
                    .replaceAll(">", "&gt;");
            const type =
              typeof computed === "number"
                ? ""
                : typeof computed === "boolean"
                  ? ' t="b"'
                  : ' t="str"';
            return `<c r="${ref}"${style}${type}><f>${formula}</f><v>${text}</v></c>`;
          },
        ),
    );
  });
  return result;
}

function withCell(
  parts: Map<string, string>,
  part: string,
  ref: string,
  change: (xml: string) => string,
) {
  const xml = parts.get(part)!;
  const pattern = new RegExp(`<c r="${ref}"[^>]*?(?:/>|>[\\s\\S]*?</c>)`);
  const original = pattern.exec(xml)?.[0];
  assert.ok(original, `${part} has no ${ref}`);
  const changed = change(original);
  assert.notEqual(changed, original, "the mutation must change the cell");
  return new Map(parts).set(part, xml.replace(original, changed));
}

test("mass-v3-oracle.xlsx carries live formulas for all 71 rows across 4 scenarios, matches v3-reference.csv and numbers.md, and fails on formula or verdict tampering", () => {
  assert.equal(reference.results.baseline.rows[FAIL_ROW - 2].verdict, "fail");
  const formulas = verify(genuine);
  assert.ok(
    formulas >= SCENARIOS.length * ROWS * FORMULA_COLUMNS.length,
    `only ${formulas} formulas`,
  );
});

test("generate-oracle --check verifies the committed workbook from calculate.mjs", () => {
  const output = execFileSync(process.execPath, [generator, "--check"], {
    encoding: "utf8",
  });
  assert.match(
    output,
    /^Verified mass-v3-oracle\.xlsx \(4 scenarios x 71 rows\)/,
  );
});

test("an altered verdict formula is caught: it no longer evaluates to its cached verdict", () => {
  const tampered = withCell(genuine, SAVED_XML, `M${FAIL_ROW}`, (xml) =>
    xml.replace("&quot;fail&quot;", "&quot;conform&quot;"),
  );
  assert.throws(
    () => verify(tampered),
    new RegExp(
      `Saved Step!M${FAIL_ROW} .* evaluates to "conform" but caches "fail"`,
    ),
  );
});

test("an altered upstream formula is caught: the Step bias sign flip changes the cached arithmetic", () => {
  const tampered = withCell(genuine, SAVED_XML, `S${FAIL_ROW}`, (xml) =>
    xml.replace(`-AI${FAIL_ROW}*`, `AI${FAIL_ROW}*`),
  );
  assert.throws(
    () => verify(tampered),
    new RegExp(`Saved Step!S${FAIL_ROW} .* evaluates to`),
  );
});

test("an altered cached verdict is caught against its own formula", () => {
  const tampered = withCell(genuine, SAVED_XML, `M${FAIL_ROW}`, (xml) =>
    xml.replace("<v>fail</v>", "<v>conform</v>"),
  );
  assert.throws(
    () => verify(tampered),
    /evaluates to "fail" but caches "conform"/,
  );
});

test("a verdict rule edited and re-saved with fresh cached values is caught against v3-reference.csv", () => {
  const edited = withCell(genuine, SAVED_XML, `M${FAIL_ROW}`, (xml) =>
    xml.replace(
      `T${FAIL_ROW}&gt;I${FAIL_ROW}+L${FAIL_ROW}`,
      `T${FAIL_ROW}&gt;I${FAIL_ROW}+L${FAIL_ROW}+100`,
    ),
  );
  const resaved = recache(edited);
  assert.equal(
    readWorkbook(resaved).sheets.get("Saved Step")!.get(`M${FAIL_ROW}`)!.value,
    "indeterminate",
  );
  assert.throws(() => verify(resaved), /Saved Step GP-BAL01-03 verdict/);
});

test("an input edited and re-saved with fresh cached values is caught against the frozen reference", () => {
  const edited = withCell(genuine, SAVED_XML, `D${FAIL_ROW}`, (xml) =>
    xml.replace("<v>100034</v>", "<v>100015</v>"),
  );
  assert.throws(() => verify(recache(edited)), /Saved Step GP-BAL01-03 value/);
});

test("a hard-coded verdict without a formula is refused", () => {
  const tampered = withCell(genuine, SAVED_XML, `M${FAIL_ROW}`, (xml) =>
    xml.replace(/<f>[\s\S]*<\/f>/, ""),
  );
  assert.throws(
    () => verify(tampered),
    new RegExp(`Saved Step!M${FAIL_ROW} is not a live formula`),
  );
});

test("a tampered answer key is caught against docs/numbers.md", () => {
  const pack = "xl/worksheets/sheet1.xml";
  const book = readWorkbook(genuine);
  const [ref] = [...book.sheets.get(PACK)!].find(
    ([, cell]) => cell.value === "Require review",
  )!;
  const target = ref.replace("A", "B");
  const tampered = withCell(genuine, pack, target, (xml) =>
    xml.replace(/<f>[\s\S]*<\/f><v>16<\/v>/, "<f>15</f><v>15</v>"),
  );
  assert.throws(() => verify(tampered), /answer key Require review, Baseline/);
});

test("a moved saved onset is caught against docs/numbers.md even after re-saving", () => {
  const [ref] = [...readWorkbook(genuine).sheets.get(PACK)!].find(([, cell]) => cell.value === "Saved onset (UTC)")!;
  const edited = withCell(genuine, "xl/worksheets/sheet1.xml", ref.replace("A", "B"), (xml) =>
    xml.replace(/<v>([\d.]+)<\/v>/, (_, serial: string) => `<v>${Number(serial) + 1}</v>`));
  assert.throws(() => verify(recache(edited)), /saved onset matches numbers\.md/);
});

test("a hard-coded summary count is refused", () => {
  const tampered = withCell(genuine, SAVED_XML, "AR5", (xml) => xml.replace(/<f>[\s\S]*<\/f>/, ""));
  assert.throws(() => verify(tampered), /Saved Step!AR5 is not a live formula/);
});

test("a corrupted workbook entry fails its CRC check", () => {
  const bytes = Buffer.from(workbookBytes);
  const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const central = bytes.readUInt32LE(end + 16);
  bytes.writeUInt32LE(
    (bytes.readUInt32LE(central + 16) ^ 1) >>> 0,
    central + 16,
  );
  assert.throws(() => unzip(bytes), /fails its CRC check/);
});
