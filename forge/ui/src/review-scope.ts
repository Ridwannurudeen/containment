import type { LookBackReport, MeasurementResult } from "../../../shared/engine.ts";
import { NO_CUSTOMER } from "./impact-record.ts";
import { needsReview } from "./lookback.ts";

/** Review workload for one way of choosing what to review. */
export interface ReviewWorkload {
  /** Measurements or results in this population. */
  measurements: number;
  /** Distinct lots in this population. */
  lots: number;
  /** Distinct customers with a recorded name on at least one shipped result. */
  shippedCustomers: number;
  /** Shipped results whose customer is not recorded; not counted as customers. */
  unidentifiedShipped: number;
}

export interface ReviewScope {
  /** A blanket review: everything measured with the failed instrument in the window. */
  blanket: ReviewWorkload;
  /** The saved assessment's review: only the results it flags for review. */
  evidenceDirected: ReviewWorkload;
}

function workload(rows: MeasurementResult[]): ReviewWorkload {
  const lots = new Set<string>();
  const customers = new Set<string>();
  let unidentifiedShipped = 0;
  for (const row of rows) {
    lots.add(row.lot);
    if (!row.shipped) continue;
    if (row.customer && row.customer !== NO_CUSTOMER)
      customers.add(row.customer);
    else unidentifiedShipped += 1;
  }
  return {
    measurements: rows.length,
    lots: lots.size,
    shippedCustomers: customers.size,
    unidentifiedShipped,
  };
}

/** Blanket against evidence-directed review counts, from one look-back report. */
export function reviewScope(
  report: Pick<LookBackReport, "results">,
): ReviewScope {
  return {
    blanket: workload(report.results),
    evidenceDirected: workload(report.results.filter(needsReview)),
  };
}
