import type { Instrument } from "./engine.js";
import { convert } from "./units.js";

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
): ParseResult {
  const lines = text.split(/\r?\n/);
  let unreadableLine: string | undefined;
  for (const joinSummary of [false, true]) {
    if (joinSummary && lines[0].length > 300) continue;
    const limit = joinSummary ? Math.min(lines.length, 101) : lines.length;
    for (let i = joinSummary ? 1 : 0; i < limit; i++) {
      if (joinSummary && !/fail|as[- ]found/i.test(lines[i])) continue;
      const quoted = (joinSummary ? `${lines[0]} ${lines[i]}` : lines[i]).trim();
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
      if (ids.length > 1) return { kind: "ambiguous-instrument", ids };
      const instrument = instruments.find(
        (instrument) => instrument.id === ids[0],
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
        (Number.isNaN(Date.parse(date)) || new Date(date).toISOString() !== date)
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
