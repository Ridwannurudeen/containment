# M1 review fixes: design

This design fixes the 31 confirmed findings from the gate review.
- Full findings: `C:\Users\gudma\AppData\Local\Temp\claude\837cdf964ead25b2\abb0a6d1-d82c-4f8b-be83-a0d52c8a86df\scratchpad\review-confirmed.md` (#0 to #30; read the CORRECTED_FIX lines).
- Code: `app/remote/src` (engine.ts, request.ts, report.ts, store.ts, agent.ts, jira.ts).

Two numbers must still hold after the fixes:
- The sample lab gives 52/3/2 for REF-100G +0.80 ± 0.10 mg.
- BAL-02 gives 18/0/0.

## Who builds what
- **Opus (main session):**
  - `engine.ts`, `units.ts` (new), `report.ts`, `store.ts`, `agent.ts`;
  - engine, store, rpc and sse tests.
- **Codex:**
  - `request.ts` (the parser) and `jira.ts` (`created` field, ADF hardBreak);
  - `test/request.test.ts`.
  - Codex does not touch other files.
- **Fable:** reviews this design before build, and the diff after.

## Interfaces Codex must produce (request.ts)
```ts
export interface FailureRequest {
  instrumentId: string;
  asFound: number;      // instrument unit, sign as written
  asFoundU: number;     // instrument unit, k = 2
  point?: number;       // "at 100 g" load, converted to the instrument unit
  date?: string;        // "on 2026-09-01" -> ISO "2026-09-01T00:00:00.000Z"
  quoted: string;       // the user's original line, trimmed
}
export type ParseResult =
  | { kind: "failure"; request: FailureRequest }
  | { kind: "unknown-instrument"; instrumentId: string }
  | { kind: "ambiguous-instrument"; ids: string[] }
  | { kind: "ambiguous-sign"; quoted: string }
  | { kind: "bad-unit"; unit: string; instrumentUnit: string }
  | { kind: "unreadable"; line: string }   // line mentions fail*/as-found but does not parse
  | { kind: "none" };
```
Units live in `src/units.ts` (Opus writes it first):
- `MASS` table: µg (U+00B5), μg (U+03BC), ug, mg, g, kg.
- `convert(value, from, to): number | undefined`, using `Object.hasOwn`.

## Parser rules (#1, #8, #20, #21, #22, #25, #26, #27)
- **Clause regex** from #20's CORRECTED_FIX:
  - bounded gaps `{0,400}?` and `{0,40}`;
  - `fail(?:ed|s|ure)?`;
  - `[ \t]*` only, so no capture crosses a line;
  - optional `)` before the trailing unit;
  - trailing unit not followed by `=`.
  - Capture the gap between "as-found" and the number.
- **Minus characters:** U+2010–U+2013, U+2212, U+FE63 and U+FF0D are minus. The em dash (U+2014) and U+2015 are not. Normalise all minus characters with a global replace.
- **Units inherit both ways:**
  - `unit = (rawUnit ?? rawUUnit)`, `uUnit = (rawUUnit ?? rawUnit)`.
  - An unknown word stays a loud bad-unit.
  - "constructor" is a bad unit.
- **Date and load:**
  - Before running the clause, strip `\bon (\d{4}-\d{2}-\d{2})\b` (the date) and `\bat (\d+(?:\.\d+)?)[ \t]*([a-zµμ]+)\b` (the load, digits required, so "at k=2" stays) from the candidate line.
  - Convert the load to the instrument unit. A load unit that cannot convert gives bad-unit.
- **Candidate lines:**
  - Try each line.
  - If none matches, try line 0 + " " + line i for i ≥ 1. This covers the id and verb in the summary with the numbers in the description.
- **Instrument ids:**
  - Search from the line start up to the "as-found" keyword, and skip the AS-FOUND token.
  - One lab id: use it.
  - Several lab ids: ambiguous-instrument.
  - No lab id but other candidates: unknown-instrument, using the last candidate.
  - No candidates: none.
- **Sign check:** after the instrument and units are resolved, return ambiguous-sign in either case:
  - the gap contains a letter (`\p{L}`);
  - the number has no explicit sign and the rest of the line after the number matches `/\b(light|heav|low|high|under|over|below|above|short|minus|negative|less|more|correct|read)/i`.
- **Unreadable:** if nothing parses but a line contains `fail` or `as[- ]found`, return unreadable.
- **ADF:** `adfText` returns "\n" for a `hardBreak` node.
- **getIssue:** request `fields=summary,description,created` and return `created`.
- **Tests:** all current request tests stay green, plus one test per finding scenario:
  - g and GUM forms;
  - en dash;
  - em dash stays positive;
  - "light by";
  - ReDoS: `'failed as found '.repeat(2000)` parses in under 100 ms;
  - description after a unit-less U;
  - "± 0.10 k = 2";
  - two ids;
  - the "Failed calibration: REF-100G, ..." layout;
  - date and load;
  - hardBreak.

## Engine (Opus): #0, #2, #3, #4, #7, #9–#15, #18, #29
- **Bias representation:** a set of ends `{b, u}` with kind absolute (instrument unit) or relative (fraction of the reading).
  - Step and linear have one end each. Bounded has several.
  - Results for the same measurement across exposures are merged by taking the union of their ends (#10).
  - The judged interval is [min(v − b − U), max(v − b + U)] over the ends, with U = sqrt(u_m² + u_b²). Choosing ends by role gives #15: the as-left end carries u_b = 0.
  - ModelResult prints the bias range, the corrected range and the interval.
- **Root timeline for the failed item X:**
  - lastPass = the last pass before the failure date.
  - Knots, in time order:
    - the as-left error b0 at lastPass: 0, or inherited from the nearest recorded upstream failure (#4);
    - every recorded FAIL row of X after lastPass (#7);
    - the new failure.
  - Step: the as-found of the first knot at or after t.
  - Linear: interpolate between the surrounding knots, with u scaled by each knot's weight (#15).
  - Bounded: ends = all knots (with b0's own bounded ends).
  - The root window runs from lastPass (exclusive) to the next calibration after the failure that is a pass or has a standard. If there is none, it stays open (#8).
- **Load (#0):**
  - If lastPass.link is relative and a load resolves, X's knots are relative: r / load, u / load.
  - load = failure.point ?? lastPass.point ?? (standard parent ? parent.nominal : convert(child nominal)).
  - Otherwise the knots stay absolute, and an assumption line says so.
- **b0 (#4):** for each other item C with FAIL rows (guarded by a visited set), build C's root timeline and its exposures. Find the exposure for X whose calibration is lastPass, and take the one with the shortest path.
- **transfer(bias, cal, parent, child) (#3):**
  - point = cal.point ?? (parent standard ? parent.nominal : convert(child.nominal, child.unit, parent.unit)).
  - An offset link converts the parent unit to the child unit.
- **Inherited windows (#9, #11, #29):**
  - Closed at both ends.
  - A window ends at the next calibration that is a pass or has a standard.
  - The path guard works on calibration ids.
  - The note says "failure recorded on" for bare FAIL rows.
- **Overall verdict (#14, #15):**
  - accepted = lower ≤ v ≤ upper (simple acceptance; there is no release field in M1, and this is stated).
  - madeWorse: the bounded interval goes past both the limits and the original interval.
  - The overall label is the first of these that applies:
    1. !accepted: "rejected at release".
    2. bounded conforms: "still conforms".
    3. !madeWorse: "not made worse".
    4. policy model fails: "now fails".
    5. Otherwise: "indeterminate".
  - Customer roll-up: shipped rows that are now fails or indeterminate, plus rejected rows that were made worse.
  - A shipped row with no customer is listed under "customer not recorded" (#13).
- **Other engine changes:**
  - Per-exposure measurement count (#12).
  - Sign convention first in the assumptions (#1).
  - U' formula text with f·s (#18).
  - Per-row unit (#3).

## Store and agent (Opus): #5, #6, #16/#17/#19, #23, #24, #28, #30
- **Failure date:** failure.at = written date, else the work item's created date, else the request time. dateSource is printed (#8, #16, #24).
- **Linear policy without a date:** refused.
- **recordFailure(key):**
  - Recompute on the lab without this key's current FAIL row.
  - If the report body (everything except the hash) equals the stored one, replay it and post nothing again.
  - Otherwise write a new version: keep the old rows with superseded_at set and use FAIL row id `FAIL-<key>-<n>`. This keeps the ISO 17025 record trail (#19).
- **Chat key:** `chat-${task.id}` (#5).
- **Read errors (#23):** a failed read is reported with its cause, not as NOTHING_TO_DO.
- **New replies:** for ambiguous-instrument, ambiguous-sign and unreadable.
- **Confirm question:** says the physical meaning in words, the date and its source, and the quoted line.
- **reset lab (#30):** matches the whole message only and asks to confirm first.
- **Streaming (#28):** add a setImmediate yield before taskStore.save in both publish methods.
