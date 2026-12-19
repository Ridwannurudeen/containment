import { useId, useLayoutEffect, useRef, useState } from "react";
import type { LookBackReport, Overall } from "../../../shared/engine.ts";
import {
  MASS_V3_CORRECTIONS,
  MASS_V3_JULY_ONSET,
  SAMPLES,
} from "../../../shared/sample-lab.ts";
import type {
  AmendmentComparison,
  ComparisonRow,
  FailureComparison,
} from "../../src/amend.ts";
import type { LabService } from "../../src/service.ts";
import type { Client } from "./client.ts";
import { needsReview } from "./Panel.tsx";

type WhatIfResult = Awaited<ReturnType<LabService["whatIf"]>>;
type ComputedFailure = Extract<FailureComparison, { rows: ComparisonRow[] }>;

/** The alternative onset and the exchange pair the three predictions ask about. */
export const CHALLENGE_ONSET = MASS_V3_JULY_ONSET;
export const CHALLENGE_SWAP = [
  MASS_V3_CORRECTIONS[0][0],
  MASS_V3_CORRECTIONS[1][0],
] as const;
const NO_LOT = "\u0000none";

const plural = (count: number, one: string, many: string) =>
  count === 1 ? one : many;
const unique = (values: string[]) => [...new Set(values)];
const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const listNames = (names: string[]) =>
  names.length < 2
    ? (names[0] ?? "")
    : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/** The hero challenge belongs to the mass-v3 failed calibration with both exchange readings. */
export function challengeApplies(
  report: LookBackReport,
  calibrationId?: string,
): boolean {
  return (
    calibrationId === SAMPLES["mass-v3"].failureId &&
    CHALLENGE_SWAP.every((id) =>
      report.results.some((row) => row.measurementId === id),
    )
  );
}

export interface OnsetAnswer {
  lots: string[];
  beforeLots: string[];
  results: number;
  beforeResults: number;
  answer: string;
  explanation: string;
}

const flaggedLots = (report: LookBackReport) => {
  const lots = new Set(report.results.filter(needsReview).map((row) => row.lot));
  return report.lots.map(({ lot }) => lot).filter((lot) => lots.has(lot));
};

/** Which lots the engine flags under the 14 July onset, against the saved assessment. */
export function onsetAnswer(
  saved: LookBackReport,
  preview: LookBackReport,
): OnsetAnswer {
  const beforeFlagged = saved.results.filter(needsReview);
  const afterFlagged = preview.results.filter(needsReview);
  const lots = flaggedLots(preview);
  const beforeLots = flaggedLots(saved);
  const afterIds = new Set(afterFlagged.map(({ measurementId }) => measurementId));
  const beforeIds = new Set(beforeFlagged.map(({ measurementId }) => measurementId));
  const cleared = beforeFlagged.filter(
    ({ measurementId }) => !afterIds.has(measurementId),
  );
  const gained = afterFlagged.filter(
    ({ measurementId }) => !beforeIds.has(measurementId),
  );
  const clearedInstruments = unique(
    cleared.map(({ instrumentId }) => instrumentId),
  ).sort();
  const gainedInstruments = unique(
    gained.map(({ instrumentId }) => instrumentId),
  ).sort();
  const remainingInstruments = unique(
    afterFlagged.map(({ instrumentId }) => instrumentId),
  ).sort();
  const removedLots = beforeLots.filter((lot) => !lots.includes(lot));
  const addedLots = lots.filter((lot) => !beforeLots.includes(lot));
  const count = afterFlagged.length;
  const before = beforeFlagged.length;
  const answer =
    lots.length === 0
      ? "No lot needs review under the 14 July onset."
      : `${listNames(lots)} ${plural(lots.length, "needs", "need")} review under the 14 July onset.`;
  const countSentence =
    count < before
      ? `Under the 14 July onset, ${count} ${plural(count, "result needs", "results need")} review, down from ${before}.`
      : count > before
        ? `Under the 14 July onset, ${count} ${plural(count, "result needs", "results need")} review, up from ${before}.`
        : `Under the 14 July onset, ${count} ${plural(count, "result needs", "results need")} review, the same as now.`;
  let why = "The 14 July onset changes no review flag in the current evidence.";
  if (cleared.length > 0 || gained.length > 0) {
    const priorByInstrument = new Map<string, number>();
    for (const row of beforeFlagged)
      priorByInstrument.set(
        row.instrumentId,
        (priorByInstrument.get(row.instrumentId) ?? 0) + 1,
      );
    const allCleared = clearedInstruments.every(
      (instrument) =>
        priorByInstrument.get(instrument) ===
        cleared.filter((row) => row.instrumentId === instrument).length,
    );
    const movements: string[] = [];
    if (cleared.length > 0)
      movements.push(
        `${allCleared && cleared.length > 1 ? "All " : ""}${cleared.length} previously flagged ${listNames(clearedInstruments)} ${plural(cleared.length, "reading clears", "readings clear")}`,
      );
    if (gained.length > 0)
      movements.push(
        `${gained.length} previously unflagged ${listNames(gainedInstruments)} ${plural(gained.length, "reading starts", "readings start")} needing review`,
      );
    const listMoves: string[] = [];
    if (removedLots.length > 0)
      listMoves.push(`taking ${listNames(removedLots)} off the list`);
    if (addedLots.length > 0)
      listMoves.push(`putting ${listNames(addedLots)} on the list`);
    let sentence = capitalize(movements.join(" and "));
    if (listMoves.length > 0) sentence += `, ${listMoves.join(" and ")}`;
    if (lots.length > 0)
      sentence += `; ${listNames(lots)} still ${plural(lots.length, "needs", "need")} review${remainingInstruments.length > 0 ? ` for ${listNames(remainingInstruments)}` : ""}`;
    why = `${sentence}.`;
  }
  return {
    lots,
    beforeLots,
    results: count,
    beforeResults: before,
    answer,
    explanation: `${countSentence} ${why}`,
  };
}

export type TotalsKey = "same" | "fail" | "conform" | "indeterminate" | "other";

const TOTAL_LABELS = [
  "Still conforms",
  "Now fails",
  "Indeterminate",
  "Measurements needing review",
] as const;

export interface TotalsAnswer {
  key: TotalsKey;
  answer: string;
  explanation: string;
  changed: boolean;
  totals: Record<
    (typeof TOTAL_LABELS)[number],
    { saved: number; proposed: number }
  >;
}

export interface CustomerAnswer {
  key: string;
  leaving: string[];
  entering: string[];
  staying: string[];
  answer: string;
  explanation: string;
}

function computedFailure(
  comparison: AmendmentComparison,
): ComputedFailure | undefined {
  return comparison.failures.find(
    (failure): failure is ComputedFailure => "rows" in failure,
  );
}

function rowFor(
  failure: ComputedFailure,
  label: string,
): ComparisonRow | undefined {
  return failure.rows.find((row) => row.label === label);
}

interface ExchangeOutcome {
  id: string;
  savedOverall?: Overall;
  proposedOverall?: Overall;
  savedFlagged?: boolean;
  proposedFlagged?: boolean;
}

function exchangeOutcomes(
  comparison: AmendmentComparison,
  failureId: string,
): ExchangeOutcome[] {
  return (comparison.exchanged ?? []).flatMap((entry) => {
    const result =
      entry.results.find((item) => item.failureId === failureId) ??
      entry.results[0];
    if (!result) return [];
    return [
      {
        id: entry.id,
        savedOverall: result.saved?.result.overall,
        proposedOverall: result.proposed?.result.overall,
        savedFlagged: result.saved?.flagged,
        proposedFlagged: result.proposed?.flagged,
      },
    ];
  });
}

/** Whether the exchange moves the overall totals, from the engine comparison rows. */
export function totalsAnswer(
  comparison: AmendmentComparison,
): TotalsAnswer | undefined {
  const failure = computedFailure(comparison);
  if (!failure) return undefined;
  const read = (label: string) => {
    const row = rowFor(failure, label);
    const saved = Number(row?.saved);
    const proposed = Number(row?.proposed);
    if (!row || !Number.isFinite(saved) || !Number.isFinite(proposed))
      return undefined;
    return { saved, proposed };
  };
  const conform = read("Still conforms");
  const fail = read("Now fails");
  const indeterminate = read("Indeterminate");
  const review = read("Measurements needing review");
  if (!conform || !fail || !indeterminate || !review) return undefined;
  const totals = {
    "Still conforms": conform,
    "Now fails": fail,
    Indeterminate: indeterminate,
    "Measurements needing review": review,
  };
  const changed = TOTAL_LABELS.some(
    (label) => totals[label].saved !== totals[label].proposed,
  );
  const key: TotalsKey = !changed
    ? "same"
    : fail.proposed > fail.saved
      ? "fail"
      : conform.proposed > conform.saved
        ? "conform"
        : indeterminate.proposed > indeterminate.saved
          ? "indeterminate"
          : "other";
  const answer = !changed
    ? `The totals stay the same: ${conform.proposed} conform, ${fail.proposed} fail, ${indeterminate.proposed} indeterminate, ${review.proposed} need review.`
    : `The totals change: conform ${conform.saved} to ${conform.proposed}, fail ${fail.saved} to ${fail.proposed}, indeterminate ${indeterminate.saved} to ${indeterminate.proposed}, review ${review.saved} to ${review.proposed}.`;
  const changes = exchangeOutcomes(comparison, failure.failureId).flatMap(
    (entry) => {
      if (
        entry.savedOverall !== undefined &&
        entry.proposedOverall !== undefined &&
        entry.savedOverall !== entry.proposedOverall
      )
        return [
          `${entry.id} turns from ${entry.savedOverall} into ${entry.proposedOverall}`,
        ];
      if (
        entry.savedFlagged !== undefined &&
        entry.proposedFlagged !== undefined &&
        entry.savedFlagged !== entry.proposedFlagged
      )
        return [
          `${entry.id} ${entry.proposedFlagged ? "starts" : "stops"} needing review`,
        ];
      return [];
    },
  );
  let explanation: string;
  if (!changed) {
    explanation =
      changes.length > 0
        ? `${capitalize(changes.join(" and "))}, so the totals stay the same.`
        : "Neither swapped reading changes its verdict or review flag, so the totals stay the same.";
  } else {
    const moved = TOTAL_LABELS.filter(
      (label) => totals[label].saved !== totals[label].proposed,
    ).map(
      (label) =>
        `${label} from ${totals[label].saved} to ${totals[label].proposed}`,
    );
    explanation = `${changes.length > 0 ? `${capitalize(changes.join(" and "))}. ` : ""}The changed totals are ${moved.join(", ")}.`;
  }
  return { key, answer, explanation, changed, totals };
}

const customerNames = (value: string) =>
  value === "None" ? [] : value.split(", ").filter(Boolean);

/** Which shipped customers enter, leave or stay on the review list after the exchange. */
export function customerAnswer(
  comparison: AmendmentComparison,
  saved: LookBackReport,
): CustomerAnswer | undefined {
  const failure = computedFailure(comparison);
  if (!failure) return undefined;
  const row = rowFor(failure, "Shipped customers needing review");
  if (!row) return undefined;
  const before = customerNames(row.saved);
  const after = customerNames(row.proposed);
  const leaving = before.filter((name) => !after.includes(name));
  const entering = after.filter((name) => !before.includes(name));
  const staying = after.filter((name) => before.includes(name));
  const key =
    leaving.length === 0
      ? "none"
      : leaving.length === 1
        ? `leave:${leaving[0]}`
        : "multiple";
  const answer = [
    leaving.length > 0
      ? `${listNames(leaving)} ${plural(leaving.length, "leaves", "leave")} review.`
      : "No customer leaves review.",
    ...(entering.length > 0
      ? [
          `${listNames(entering)} ${plural(entering.length, "enters", "enter")} review.`,
        ]
      : []),
    ...(staying.length > 0
      ? [
          `${listNames(staying)} ${plural(staying.length, "stays", "stay")} in review.`,
        ]
      : []),
  ].join(" ");
  const lotChanges = failure.rows.flatMap((entry) => {
    const match = /^(.+) flagged \((shipped|unshipped)\)$/.exec(entry.label);
    if (!match || entry.saved === entry.proposed) return [];
    return [
      {
        lot: match[1],
        shipped: match[2] === "shipped",
        saved: Number(entry.saved),
        proposed: Number(entry.proposed),
      },
    ];
  });
  const customerOf = (lot: string) =>
    saved.customers.find((group) => group.lots.includes(lot))?.customer ??
    saved.results.find((entry) => entry.lot === lot && entry.customer)?.customer;
  const describe = (change: (typeof lotChanges)[number]) => {
    const direction =
      change.proposed === 0 && change.saved > 0
        ? `falls from ${change.saved} flagged ${plural(change.saved, "reading", "readings")} to 0`
        : change.saved === 0 && change.proposed > 0
          ? `rises from 0 flagged readings to ${change.proposed}`
          : change.proposed > change.saved
            ? `rises from ${change.saved} to ${change.proposed} flagged readings`
            : `falls from ${change.saved} to ${change.proposed} flagged readings`;
    if (!change.shipped)
      return `unshipped lot ${change.lot} ${direction}, which does not change the customer list`;
    const customer = customerOf(change.lot);
    if (customer && change.proposed === 0 && leaving.includes(customer))
      return `shipped lot ${change.lot} ${direction}, which takes ${customer} off the list`;
    if (customer && change.saved === 0 && entering.includes(customer))
      return `shipped lot ${change.lot} ${direction}, which puts ${customer} on the list`;
    return `shipped lot ${change.lot} ${direction}`;
  };
  const explanation =
    lotChanges.length === 0
      ? "No lot's flagged count changes, so the customer review list stays the same."
      : `${capitalize(lotChanges.map(describe).join("; "))}.`;
  return { key, leaving, entering, staying, answer, explanation };
}

type RevealState<T> =
  | { kind: "idle" }
  | { kind: "pending" }
  | { kind: "error"; message: string }
  | { kind: "ready"; value: T };

function useReveal<T>() {
  const [state, setState] = useState<RevealState<T>>({ kind: "idle" });
  const sequence = useRef(0);
  const active = useRef(true);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      sequence.current++;
    };
  }, []);
  function reset() {
    sequence.current++;
    setState({ kind: "idle" });
  }
  async function reveal(load: () => Promise<T>) {
    const request = ++sequence.current;
    setState({ kind: "pending" });
    try {
      const value = await load();
      if (active.current && request === sequence.current)
        setState({ kind: "ready", value });
    } catch (problem: unknown) {
      if (active.current && request === sequence.current)
        setState({
          kind: "error",
          message:
            problem instanceof Error
              ? problem.message
              : "The engine answer could not be computed. Try again.",
        });
    }
  }
  return { state, reveal, reset };
}

const TOTAL_OPTIONS = [
  { key: "same", label: "No, the totals stay the same" },
  { key: "fail", label: "Yes, more readings fail" },
  { key: "conform", label: "Yes, more readings conform" },
  { key: "indeterminate", label: "Yes, more readings are indeterminate" },
] as const;

function RevealResult({
  state,
  content,
}: {
  state: RevealState<unknown>;
  content?: {
    answer: string;
    explanation: string;
    prediction: string;
    match: boolean;
  };
}) {
  if (state.kind === "pending")
    return <p className="muted">Computing the engine answer…</p>;
  if (state.kind === "error")
    return (
      <p className="problem" role="alert">
        {state.message}
      </p>
    );
  if (state.kind !== "ready" || !content) return null;
  return (
    <>
      <p className="challenge-answer-label">Engine answer</p>
      <p className="challenge-answer">{content.answer}</p>
      <p className="challenge-explanation">{content.explanation}</p>
      <p className="challenge-match" data-match={content.match}>
        {content.prediction}
      </p>
    </>
  );
}

const predictionLine = (prediction: string, match: boolean) =>
  `You predicted "${prediction}". ${match ? "That matches the engine." : "That does not match the engine."}`;

export interface ChallengeProps {
  client: Client;
  revision: string;
  issueId?: string;
  busy: boolean;
  report: LookBackReport;
}

/** Three predict-then-reveal exercises over the saved look-back. Nothing is saved. */
export function Challenge({
  client,
  revision,
  issueId,
  busy,
  report,
}: ChallengeProps) {
  const id = useId();
  const [picked, setPicked] = useState<string[]>([]);
  const [totalsChoice, setTotalsChoice] = useState("");
  const [customerChoice, setCustomerChoice] = useState("");
  const onset = useReveal<WhatIfResult>();
  const totals = useReveal<AmendmentComparison>();
  const customer = useReveal<AmendmentComparison>();
  const lotChoices = report.lots.map(({ lot }) => lot);
  const customerOptions = [
    ...report.customers.map(({ customer: name }) => ({
      key: `leave:${name}`,
      label: name,
    })),
    ...(report.customers.length > 1
      ? [{ key: "multiple", label: "More than one customer leaves review" }]
      : []),
    { key: "none", label: "No customer leaves review" },
  ];
  const label = (part: string) => `${id}-${part}`;
  const pending = (state: RevealState<unknown>) => state.kind === "pending";

  function toggleLot(value: string) {
    setPicked((current) => {
      if (current.includes(value))
        return current.filter((entry) => entry !== value);
      if (value === NO_LOT) return [NO_LOT];
      return [...current.filter((entry) => entry !== NO_LOT), value];
    });
  }

  function reset() {
    setPicked([]);
    setTotalsChoice("");
    setCustomerChoice("");
    onset.reset();
    totals.reset();
    customer.reset();
  }

  function loadExchange() {
    return client.request<AmendmentComparison>("previewAmendment", {
      revision,
      exchange: [CHALLENGE_SWAP[0], CHALLENGE_SWAP[1]],
    });
  }

  async function revealTotals() {
    await totals.reveal(async () => {
      const comparison = await loadExchange();
      if (!totalsAnswer(comparison))
        throw new Error(
          "The exchange preview did not include a computed comparison.",
        );
      return comparison;
    });
  }

  async function revealCustomer() {
    await customer.reveal(async () => {
      const comparison = await loadExchange();
      if (!customerAnswer(comparison, report))
        throw new Error(
          "The exchange preview did not include a computed comparison.",
        );
      return comparison;
    });
  }

  const predictedLots = picked.filter((value) => value !== NO_LOT);
  const predictedNone = picked.includes(NO_LOT);
  const onsetMath =
    onset.state.kind === "ready"
      ? onsetAnswer(report, onset.state.value.report)
      : undefined;
  const onsetMatch =
    onsetMath !== undefined &&
    predictedLots.length === onsetMath.lots.length &&
    predictedLots.every((lot) => onsetMath.lots.includes(lot));
  const totalsMath =
    totals.state.kind === "ready"
      ? totalsAnswer(totals.state.value)
      : undefined;
  const customerMath =
    customer.state.kind === "ready"
      ? customerAnswer(customer.state.value, report)
      : undefined;

  return (
    <section className="challenge" aria-labelledby={label("title")}>
      <div className="challenge-toolbar">
        <h2 id={label("title")}>Test yourself</h2>
        <button type="button" onClick={reset}>
          Reset challenge
        </button>
      </div>
      <p className="challenge-intro">
        Three quick predictions about this look-back. Pick an answer, reveal
        what the engine computes from the current evidence, then reset to try
        again. Revealing saves nothing and changes no evidence.
      </p>
      <ol className="challenge-grid">
        <li className="challenge-item">
          <article
            className="challenge-card"
            data-challenge="onset"
            aria-labelledby={label("onset")}
          >
            <h3 id={label("onset")}>1. Move the onset to 14 July</h3>
            <p className="challenge-prompt">
              If the fault began on 14 July, which lots do you expect to need
              review? Tick all that apply.
            </p>
            <fieldset className="challenge-options">
              <legend className="sr-only">
                Lots needing review under a 14 July onset
              </legend>
              {lotChoices.map((lot) => (
                <label
                  key={lot}
                  className={`challenge-option${picked.includes(lot) ? " selected" : ""}`}
                >
                  <input
                    type="checkbox"
                    checked={picked.includes(lot)}
                    onChange={() => toggleLot(lot)}
                  />
                  <span>{lot}</span>
                </label>
              ))}
              <label
                className={`challenge-option${predictedNone ? " selected" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={predictedNone}
                  onChange={() => toggleLot(NO_LOT)}
                />
                <span>No lot needs review</span>
              </label>
            </fieldset>
            <div className="challenge-actions">
              <button
                type="button"
                className="primary"
                aria-label="Reveal answer: move the onset to 14 July"
                disabled={busy || pending(onset.state) || picked.length === 0}
                onClick={() => {
                  void onset.reveal(() =>
                    client.request<WhatIfResult>("whatIf", {
                      ...(issueId === undefined ? {} : { issueId }),
                      revision,
                      pinnedOnset: CHALLENGE_ONSET,
                    }),
                  );
                }}
              >
                {pending(onset.state) ? "Revealing…" : "Reveal answer"}
              </button>
            </div>
            <div
              className="challenge-result"
              aria-live="polite"
              aria-atomic="true"
            >
              <RevealResult
                state={onset.state}
                content={
                  onsetMath && {
                    answer: onsetMath.answer,
                    explanation: onsetMath.explanation,
                    prediction: predictionLine(
                      predictedNone ? "no lot" : listNames(predictedLots),
                      onsetMatch,
                    ),
                    match: onsetMatch,
                  }
                }
              />
            </div>
          </article>
        </li>
        <li className="challenge-item">
          <article
            className="challenge-card"
            data-challenge="totals"
            aria-labelledby={label("totals")}
          >
            <h3 id={label("totals")}>2. Swap two readings</h3>
            <p className="challenge-prompt">
              If {CHALLENGE_SWAP[0]} and {CHALLENGE_SWAP[1]} exchanged their
              recorded values, would the overall totals change?
            </p>
            <fieldset className="challenge-options">
              <legend className="sr-only">Overall totals after the swap</legend>
              {TOTAL_OPTIONS.map((option) => (
                <label
                  key={option.key}
                  className={`challenge-option${totalsChoice === option.key ? " selected" : ""}`}
                >
                  <input
                    type="radio"
                    name={label("totals-options")}
                    value={option.key}
                    checked={totalsChoice === option.key}
                    onChange={() => setTotalsChoice(option.key)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </fieldset>
            <div className="challenge-actions">
              <button
                type="button"
                className="primary"
                aria-label="Reveal answer: swap the two readings"
                disabled={busy || pending(totals.state) || totalsChoice === ""}
                onClick={() => void revealTotals()}
              >
                {pending(totals.state) ? "Revealing…" : "Reveal answer"}
              </button>
            </div>
            <div
              className="challenge-result"
              aria-live="polite"
              aria-atomic="true"
            >
              <RevealResult
                state={totals.state}
                content={
                  totalsMath && {
                    answer: totalsMath.answer,
                    explanation: totalsMath.explanation,
                    prediction: predictionLine(
                      TOTAL_OPTIONS.find(
                        (option) => option.key === totalsChoice,
                      )?.label ?? totalsChoice,
                      totalsChoice === totalsMath.key,
                    ),
                    match: totalsChoice === totalsMath.key,
                  }
                }
              />
            </div>
          </article>
        </li>
        <li className="challenge-item">
          <article
            className="challenge-card"
            data-challenge="customer"
            aria-labelledby={label("customer")}
          >
            <h3 id={label("customer")}>3. Who leaves the review list?</h3>
            <p className="challenge-prompt">
              After the same swap of {CHALLENGE_SWAP[0]} and{" "}
              {CHALLENGE_SWAP[1]}, which shipped customer leaves the review
              list?
            </p>
            <fieldset className="challenge-options">
              <legend className="sr-only">
                Shipped customer leaving the review list
              </legend>
              {customerOptions.map((option) => (
                <label
                  key={option.key}
                  className={`challenge-option${customerChoice === option.key ? " selected" : ""}`}
                >
                  <input
                    type="radio"
                    name={label("customer-options")}
                    value={option.key}
                    checked={customerChoice === option.key}
                    onChange={() => setCustomerChoice(option.key)}
                  />
                  <span>{option.label}</span>
                </label>
              ))}
            </fieldset>
            <div className="challenge-actions">
              <button
                type="button"
                className="primary"
                aria-label="Reveal answer: who leaves the review list"
                disabled={
                  busy || pending(customer.state) || customerChoice === ""
                }
                onClick={() => void revealCustomer()}
              >
                {pending(customer.state) ? "Revealing…" : "Reveal answer"}
              </button>
            </div>
            <div
              className="challenge-result"
              aria-live="polite"
              aria-atomic="true"
            >
              <RevealResult
                state={customer.state}
                content={
                  customerMath && {
                    answer: customerMath.answer,
                    explanation: customerMath.explanation,
                    prediction: predictionLine(
                      customerOptions.find(
                        (option) => option.key === customerChoice,
                      )?.label ?? customerChoice,
                      customerChoice === customerMath.key,
                    ),
                    match: customerChoice === customerMath.key,
                  }
                }
              />
            </div>
          </article>
        </li>
      </ol>
    </section>
  );
}
