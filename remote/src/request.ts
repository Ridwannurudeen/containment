import type { Instrument } from "../../shared/engine.ts";
import { convert } from "../../shared/units.ts";

export interface FailureRequest {
  instrumentId: string;
  /** In the instrument's unit. */
  asFound: number;
  asFoundU: number;
  point?: number;
  date?: string;
  /** As written, for echoing back to the user. */
  quoted: string;
}

export type ParseResult =
  | { kind: "failure"; request: FailureRequest }
  | { kind: "unknown-instrument"; instrumentId: string }
  | { kind: "ambiguous-instrument"; ids: string[] }
  /** The chosen id appears in several clauses with different values. */
  | { kind: "ambiguous-values"; instrumentId: string; clauses: string[] }
  | { kind: "ambiguous-sign"; quoted: string }
  | { kind: "bad-unit"; unit: string; instrumentUnit: string }
  | { kind: "unreadable"; line: string }
  | { kind: "none" };

const CLAUSE =
  /\bfail(?:ed|s|ure)?\b[^\n]{0,400}?\bas[- ]found\b([^\d+\-‐-–−﹣－\n]{0,40})([+\-‐-–−﹣－]?[ \t]*\d+(?:\.\d+)?)[ \t]*([a-zµμ]+)?[ \t]*(?:±|\+\/-|\+-)[ \t]*(\d+(?:\.\d+)?)(?![\d.]*[ \t]*%)[ \t]*\)?[ \t]*(?:([a-zµμ]+)\b(?![ \t]*=))?/i;
const ID = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)+\b/gi;
const DATE = /\bon (\d{4}-\d{2}-\d{2})\b/i;
const LOAD = /\bat (\d+(?:\.\d+)?)[ \t]*([a-zµμ]+)\b/i;

/**
 * Reads "REF-100G failed calibration, as-found +0.80 mg ± 0.10 mg" (also "+/-").
 * Deterministic on purpose: the numbers come only from what the person wrote.
 */
export function parseFailure(
  text: string,
  instruments: Instrument[],
  selectedId?: string,
): ParseResult {
  const masked = text
    .replace(new RegExp(DATE.source, "gi"), (match) => " ".repeat(match.length))
    .replace(new RegExp(LOAD.source, "gi"), (match) =>
      " ".repeat(match.length),
    );
  const matches = [...masked.matchAll(new RegExp(CLAUSE.source, "gi"))];
  const cuts = [0];
  for (let i = 1; i < matches.length; i++) {
    const previousEnd = matches[i - 1].index + matches[i - 1][0].length;
    const gap = text.slice(previousEnd, matches[i].index);
    const subject = [...gap.matchAll(ID)].find(
      (match) => match[0].toUpperCase() !== "AS-FOUND",
    );
    // A date or load written before the next subject belongs to it: cut after
    // the last separator, else at the first date or load that does not follow
    // the previous clause's numbers directly (through a coverage factor or
    // other qualifiers that do).
    const before = gap.slice(0, subject?.index ?? gap.length);
    const separator = [
      ...masked
        .slice(previousEnd, previousEnd + before.length)
        .matchAll(/[;\n]|\.(?!\d)/g),
    ].at(-1);
    let cut = before.length;
    if (separator) cut = separator.index + 1;
    else {
      const qualifiers = [DATE, LOAD]
        .flatMap((pattern) => [
          ...before.matchAll(new RegExp(pattern.source, "gi")),
        ])
        .sort((a, b) => a.index - b.index);
      let attached = 0;
      for (const qualifier of qualifiers) {
        const between = before
          .slice(attached, qualifier.index)
          .replace(/\bk[ \t]*=[ \t]*\d+(?:\.\d+)?|[\s()]/gi, "");
        if (between) {
          cut = qualifier.index;
          break;
        }
        attached = qualifier.index + qualifier[0].length;
      }
    }
    cuts.push(previousEnd + cut);
  }
  const lines = cuts.flatMap((start, i) =>
    text.slice(start, cuts[i + 1]).split(/\r?\n/),
  );
  if (lines.length > 1) {
    const summary = parseFailure(lines[0], instruments);
    const clauses = lines.map((line, index) => {
      let text = line;
      let parsed = parseFailure(text, instruments);
      if (
        index > 0 &&
        index <= 100 &&
        lines[0].length <= 300 &&
        summary.kind !== "failure" &&
        summary.kind !== "ambiguous-instrument" &&
        (parsed.kind === "none" || parsed.kind === "unreadable") &&
        /as[- ]found/i.test(line)
      ) {
        text = `${lines[0]} ${line}`;
        parsed = parseFailure(text, instruments);
      }
      return { text, parsed };
    });
    const ids = [
      ...new Set(
        clauses.flatMap(({ parsed: clause }) =>
          clause.kind === "failure"
            ? [clause.request.instrumentId]
            : clause.kind === "ambiguous-instrument"
              ? clause.ids
              : [],
        ),
      ),
    ];
    if (ids.length > 1) {
      if (!selectedId) return { kind: "ambiguous-instrument", ids };
      const chosen = clauses
        .filter(({ parsed: clause }) =>
          clause.kind === "failure"
            ? clause.request.instrumentId === selectedId
            : clause.kind === "ambiguous-instrument" &&
              clause.ids.includes(selectedId),
        )
        .map(({ text }) => ({
          text,
          parsed: parseFailure(text, instruments, selectedId),
        }));
      const byValues = new Map<string, string>();
      for (const { text, parsed } of chosen) {
        if (parsed.kind !== "failure") continue;
        const { asFound, asFoundU, point, date } = parsed.request;
        const values = JSON.stringify([asFound, asFoundU, point, date]);
        if (!byValues.has(values)) byValues.set(values, text.trim());
      }
      if (byValues.size > 1)
        return {
          kind: "ambiguous-values",
          instrumentId: selectedId,
          clauses: [...byValues.values()],
        };
      if (chosen.length) return chosen[0].parsed;
    }
  }
  let unreadableLine: string | undefined;
  for (const joinSummary of [false, true]) {
    if (joinSummary && lines[0].length > 300) continue;
    const limit = joinSummary ? Math.min(lines.length, 101) : lines.length;
    for (let i = joinSummary ? 1 : 0; i < limit; i++) {
      if (joinSummary && !/fail|as[- ]found/i.test(lines[i])) continue;
      const quoted = (
        joinSummary ? `${lines[0]} ${lines[i]}` : lines[i]
      ).trim();
      const dateMatch = DATE.exec(quoted);
      const loadMatch = LOAD.exec(quoted);
      const line = quoted.replace(DATE, "").replace(LOAD, "");
      const match = CLAUSE.exec(line);
      if (!match) continue;
      if (
        /\bon\s+\d{1,4}[\/.\-]\d{1,2}(?:[\/.\-]\d{1,4})?\b/i.test(quoted) &&
        !dateMatch
      ) {
        return { kind: "unreadable", line: quoted };
      }
      const [clause, gap, rawValue, rawUnit, rawU, rawUUnit] = match;
      const asFoundStart = match.index + clause.search(/\bas[- ]found\b/i);
      const candidates = (line.slice(0, asFoundStart).match(ID) ?? [])
        .map((id) => id.toUpperCase())
        .filter((id) => id !== "AS-FOUND");
      if (!candidates.length) {
        if (!joinSummary && i === 0)
          return { kind: "unreadable", line: quoted };
        if (!joinSummary) unreadableLine ??= quoted;
        continue;
      }
      const ids = [
        ...new Set(
          candidates.filter((id) =>
            instruments.some((instrument) => instrument.id === id),
          ),
        ),
      ];
      if (selectedId && !ids.includes(selectedId)) continue;
      if (ids.length > 1 && !selectedId)
        return { kind: "ambiguous-instrument", ids };
      const instrument = instruments.find(
        (instrument) => instrument.id === (selectedId ?? ids[0]),
      );
      if (!instrument)
        return {
          kind: "unknown-instrument",
          instrumentId: candidates.at(-1) as string,
        };
      const instrumentId = instrument.id;
      const unit = (rawUnit ?? rawUUnit)?.toLowerCase();
      const uUnit = (rawUUnit ?? rawUnit)?.toLowerCase();
      const value = Number(
        rawValue.replace(/\s/g, "").replace(/[‐-–−﹣－]/g, "-"),
      );
      const asFound = convert(value, unit ?? instrument.unit, instrument.unit);
      const asFoundU = convert(
        Number(rawU),
        uUnit ?? instrument.unit,
        instrument.unit,
      );
      if (asFound === undefined || asFoundU === undefined) {
        return {
          kind: "bad-unit",
          unit: (asFound === undefined ? unit : uUnit) ?? "",
          instrumentUnit: instrument.unit,
        };
      }
      const point = loadMatch
        ? convert(
            Number(loadMatch[1]),
            loadMatch[2].toLowerCase(),
            instrument.unit,
          )
        : undefined;
      if (loadMatch && point === undefined) {
        return {
          kind: "bad-unit",
          unit: loadMatch[2].toLowerCase(),
          instrumentUnit: instrument.unit,
        };
      }
      const valueEnd =
        asFoundStart + "as-found".length + gap.length + rawValue.length;
      if (
        /\p{L}/u.test(gap) ||
        (!/^[+\-‐-–−﹣－]/.test(rawValue.trim()) &&
          /\b(light|heav|low|high|under|over|below|above|short|minus|negative|less|more|correct|read)/i.test(
            line.slice(valueEnd),
          ))
      ) {
        return { kind: "ambiguous-sign", quoted };
      }
      const date = dateMatch ? `${dateMatch[1]}T00:00:00.000Z` : undefined;
      if (
        date &&
        (Number.isNaN(Date.parse(date)) ||
          new Date(date).toISOString() !== date)
      ) {
        return { kind: "unreadable", line: quoted };
      }
      return {
        kind: "failure",
        request: {
          instrumentId,
          asFound,
          asFoundU,
          ...(point !== undefined ? { point } : {}),
          ...(date ? { date } : {}),
          quoted,
        },
      };
    }
  }
  const unreadable =
    unreadableLine ?? lines.find((line) => /fail|as[- ]found/i.test(line));
  return unreadable
    ? { kind: "unreadable", line: unreadable.trim() }
    : { kind: "none" };
}
