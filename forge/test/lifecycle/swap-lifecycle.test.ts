import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { availableParallelism } from "node:os";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { MASS_V3_CORRECTIONS } from "../../../shared/sample-lab.ts";
import { NATIVE_RELEASE_REFUSAL_MESSAGES } from "../../src/containment.ts";
import {
  SELF_APPROVAL_REFUSED,
  STILL_NEEDS_REVIEW,
  type Assignment,
  type ReleaseAttempt,
  type RunFacts,
  type RunOutcome,
} from "./swap-lifecycle-run.ts";

const AWAITING_REFUSAL = NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"];
const STALE_REFUSAL = NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"];

interface ReferencePair {
  left: string;
  right: string;
  bothInScope: boolean;
  crossLot: boolean;
  sameTotals: boolean;
  reviewChanged: boolean;
  customersChanged: boolean;
  removedCustomers: string[];
  addedCustomers: string[];
  report: {
    flagged: string[];
  };
}

const REFERENCE_GENERATOR = fileURLToPath(
  new URL("../../../../../docs/validation/reference/generate.mjs", import.meta.url),
);

const BASELINE_CUSTOMERS = ["Fictional Customer B", "Fictional Customer C"];
const BASELINE_TOTALS = { conform: 49, fail: 8, indeterminate: 8 };

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function runWorker(assignments: Assignment[]): Promise<RunOutcome[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./swap-lifecycle-run.js", import.meta.url), {
      workerData: { assignments },
    });
    let settled = false;
    worker.on("message", (message: { type?: string; results?: RunOutcome[] }) => {
      if (message?.type !== "done" || !Array.isArray(message.results)) {
        settled = true;
        reject(new Error("The lifecycle worker sent an unexpected message."));
        return;
      }
      settled = true;
      resolve(message.results);
    });
    worker.on("error", (error) => {
      settled = true;
      reject(error);
    });
    worker.on("exit", (code) => {
      if (!settled && code !== 0) reject(new Error(`Lifecycle worker exited with code ${code}.`));
    });
  });
}

function lifecycleWorkerCount(): number {
  const requested = Number(process.env.RECOVERY_LIFECYCLE_WORKERS ?? NaN);
  const natural = Number.isFinite(requested)
    ? requested
    : Math.min(8, availableParallelism());
  return Math.max(1, Math.min(8, natural));
}

const isBlockedRelease = (attempt: ReleaseAttempt, expectedMessage: string): boolean =>
  attempt.status === 400 &&
  attempt.message === expectedMessage &&
  attempt.statusUnchanged;

test(
  "swap lifecycle: every eligible cross-lot BAL-01 exchange keeps the totals, stales the approval and separates withdrawal from release",
  { timeout: 15 * 60 * 1000 },
  async () => {
    const reference = JSON.parse(
      execFileSync(process.execPath, [REFERENCE_GENERATOR, "--census"], {
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      }),
    ) as ReferencePair[];
    for (const pair of reference)
      assert.ok(pair.bothInScope && pair.crossLot && pair.sameTotals, `${pair.left} ↔ ${pair.right} is eligible`);
    assert.equal(reference.length, 151);
    const soloIds = MASS_V3_CORRECTIONS.map(([id]) => id).sort();

    const assignments: Assignment[] = [];
    reference.forEach((pair, pairIndex) => {
      assignments.push({ index: pairIndex * 2, left: pair.left, right: pair.right, withdrawFirst: true });
      assignments.push({ index: pairIndex * 2 + 1, left: pair.left, right: pair.right, withdrawFirst: false });
    });
    const workerCount = lifecycleWorkerCount();
    const buckets: Assignment[][] = Array.from({ length: workerCount }, () => []);
    assignments.forEach((assignment, position) => buckets[position % workerCount].push(assignment));
    const results = (await Promise.all(buckets.map(runWorker)))
      .flat()
      .sort((left, right) => left.index - right.index);
    assert.deepEqual(
      results.map((result) => result.index),
      assignments.map((assignment) => assignment.index),
      "every assignment reports exactly one result",
    );

    const problems: string[] = [];
    const facts: RunFacts[] = [];
    const expect = (condition: boolean, message: string) => {
      if (!condition) problems.push(message);
    };
    const expectBlocked = (attempt: ReleaseAttempt, label: string, expectedMessage: string) => {
      expect(attempt.status === 400, `${label}: status ${attempt.status} instead of 400`);
      expect(
        attempt.message === expectedMessage,
        `${label}: message ${JSON.stringify(attempt.message)}`,
      );
      expect(attempt.statusUnchanged, `${label}: the Jira status changed after a refusal`);
    };

    for (const result of results) {
      if ("error" in result) {
        problems.push(
          `${result.left} ↔ ${result.right} (${result.withdrawFirst ? "withdraw before renewal" : "renew before withdrawal"}): ${result.error}`,
        );
        continue;
      }
      const fact = result as RunFacts;
      facts.push(fact);
      const pair = reference[Math.floor(fact.index / 2)];
      const label = `${fact.left} ↔ ${fact.right} (${fact.withdrawFirst ? "withdraw before renewal" : "renew before withdrawal"})`;
      expect(fact.left === pair.left && fact.right === pair.right, `${label}: assignment mismatch`);
      expect(
        JSON.stringify(fact.baselineCounts) === JSON.stringify(BASELINE_TOTALS),
        `${label}: baseline totals ${JSON.stringify(fact.baselineCounts)}`,
      );
      expect(
        JSON.stringify(fact.swappedCounts) === JSON.stringify(BASELINE_TOTALS),
        `${label}: swapped totals ${JSON.stringify(fact.swappedCounts)}`,
      );
      const flaggedChanged = !sameList(fact.baselineFlagged, fact.swappedFlagged);
      expect(
        flaggedChanged === pair.reviewChanged,
        `${label}: flagged IDs changed ${flaggedChanged}, reference ${pair.reviewChanged}`,
      );
      const expectedFlagged = [...pair.report.flagged].sort();
      expect(
        sameList(fact.swappedFlagged, expectedFlagged),
        `${label}: swapped flagged IDs ${fact.swappedFlagged.join(", ")}, reference ${expectedFlagged.join(", ")}`,
      );
      expect(sameList(fact.baselineCustomers, BASELINE_CUSTOMERS), `${label}: baseline customers ${fact.baselineCustomers.join(", ")}`);
      const expectedCustomers = [
        ...fact.baselineCustomers.filter((customer) => !pair.removedCustomers.includes(customer)),
        ...pair.addedCustomers,
      ].sort();
      expect(
        sameList(fact.swappedCustomers, expectedCustomers),
        `${label}: swapped customers ${fact.swappedCustomers.join(", ")}, reference ${expectedCustomers.join(", ")}`,
      );
      const customersChanged = !sameList(fact.baselineCustomers, fact.swappedCustomers);
      expect(
        customersChanged === pair.customersChanged,
        `${label}: customers changed ${customersChanged}, reference ${pair.customersChanged}`,
      );
      expect(fact.revisionChanged && fact.hashChanged, `${label}: evidence identity did not change`);
      expect(
        fact.originalApproval.approved &&
          fact.originalApproval.gate === "approved" &&
          fact.originalApproval.fictionalHolder,
        `${label}: the original approval was not current`,
      );
      const resave = fact.sameValueResave;
      expect(
        resave.revisionSame &&
          resave.hashSame &&
          resave.gate === "approved" &&
          resave.approved &&
          resave.generationSame,
        `${label}: a same-value resave did not retain the original approval (${JSON.stringify(resave)})`,
      );
      expect(
        fact.staleGate === "stale" && !fact.staleApproved && fact.staleGenerationSame,
        `${label}: the original approval did not go stale (gate ${fact.staleGate})`,
      );
      expectBlocked(fact.staleRelease, `${label}: release after the exchange`, STALE_REFUSAL);
      const expectedAccepted =
        pair.customersChanged &&
        pair.removedCustomers.includes("Fictional Customer B") &&
        pair.addedCustomers.length === 0;
      expect(
        fact.withdrawal.ok === expectedAccepted,
        `${label}: withdrawal accepted ${fact.withdrawal.ok}, expected ${expectedAccepted}`,
      );
      expect(
        fact.withdrawal.labelled === expectedAccepted,
        `${label}: withdrawn label ${fact.withdrawal.labelled}, expected ${expectedAccepted}`,
      );
      if (!expectedAccepted)
        expect(
          fact.withdrawal.error === STILL_NEEDS_REVIEW,
          `${label}: refusal message ${JSON.stringify(fact.withdrawal.error)}`,
        );
      expect(
        fact.withdrawal.when === (fact.withdrawFirst ? "before-renewal" : "after-release"),
        `${label}: withdrawal order ${fact.withdrawal.when}`,
      );
      if (fact.withdrawFirst) {
        expect(
          fact.afterWithdrawalRelease !== undefined,
          `${label}: the release after withdrawal was not attempted`,
        );
        if (fact.afterWithdrawalRelease)
          expectBlocked(
            fact.afterWithdrawalRelease,
            `${label}: release after withdrawal`,
            STALE_REFUSAL,
          );
      } else {
        expect(
          fact.afterWithdrawalRelease === undefined,
          `${label}: the withdrawal-before-renewal release was not part of this order`,
        );
      }
      const expectedSolo = sameList([fact.left, fact.right].sort(), soloIds);
      expect(
        fact.hold.fictionalHolder === expectedSolo,
        `${label}: fictional holder ${fact.hold.fictionalHolder}, expected ${expectedSolo}`,
      );
      expect(
        fact.hold.gate === "awaiting-approval" && !fact.hold.approved,
        `${label}: repair hold gate ${fact.hold.gate}`,
      );
      if (expectedSolo) {
        expect(fact.selfApproval === undefined, `${label}: the designated solo exchange attempted a human self-approval`);
      } else {
        expect(
          fact.selfApproval !== undefined &&
            fact.selfApproval.ok === false &&
            fact.selfApproval.error === SELF_APPROVAL_REFUSED,
          `${label}: human self-approval ${JSON.stringify(fact.selfApproval)}`,
        );
      }
      expectBlocked(fact.holdOnlyRelease, `${label}: release after repair hold only`, AWAITING_REFUSAL);
      expect(
        fact.renewal.approved &&
          fact.renewal.gate === "approved" &&
          fact.renewal.fictionalHolder === expectedSolo,
        `${label}: renewed approval ${JSON.stringify(fact.renewal)}`,
      );
      expect(
        fact.releaseAfterRenewal.status === 204 &&
          fact.releaseAfterRenewal.statusName === "Done" &&
          !fact.releaseAfterRenewal.statusUnchanged,
        `${label}: release after renewal ${JSON.stringify(fact.releaseAfterRenewal)}`,
      );
      expect(fact.finalEvidenceSame, `${label}: the evidence changed during withdrawal or release`);
    }

    const expectedRunCount = assignments.length;
    expect(facts.length === expectedRunCount, `${facts.length} of ${expectedRunCount} runs completed`);
    const runsForPair = (pairIndex: number) =>
      facts.filter((fact) => Math.floor(fact.index / 2) === pairIndex);
    const bothOrders = (pairIndex: number, predicate: (fact: RunFacts) => boolean) => {
      const runs = runsForPair(pairIndex);
      return runs.length === 2 && runs.every(predicate);
    };
    const countExchanges = (predicate: (fact: RunFacts) => boolean) =>
      reference.filter((_, pairIndex) => bothOrders(pairIndex, predicate)).length;

    const baseline = facts[0]?.baselineCounts ?? { conform: 0, fail: 0, indeterminate: 0 };
    const outcome = {
      eligible: reference.length,
      totalsPreserved: countExchanges(
        (fact) =>
          JSON.stringify(fact.baselineCounts) === JSON.stringify(BASELINE_TOTALS) &&
          JSON.stringify(fact.swappedCounts) === JSON.stringify(fact.baselineCounts),
      ),
      flaggedChanged: countExchanges((fact) => !sameList(fact.baselineFlagged, fact.swappedFlagged)),
      customersChanged: countExchanges((fact) => !sameList(fact.baselineCustomers, fact.swappedCustomers)),
      originalApprovalStale: countExchanges(
        (fact) =>
          fact.staleGate === "stale" &&
          !fact.staleApproved &&
          isBlockedRelease(fact.staleRelease, STALE_REFUSAL),
      ),
      sameValueResaveKeptApproval: countExchanges(
        (fact) =>
          fact.sameValueResave.revisionSame &&
          fact.sameValueResave.hashSame &&
          fact.sameValueResave.gate === "approved" &&
          fact.sameValueResave.approved &&
          fact.sameValueResave.generationSame,
      ),
      withdrawalsAccepted: countExchanges((fact) => fact.withdrawal.ok),
      withdrawalsRefused: countExchanges(
        (fact) => !fact.withdrawal.ok && fact.withdrawal.error === STILL_NEEDS_REVIEW,
      ),
      humanHoldersRefusedSelfApproval: countExchanges(
        (fact) =>
          !fact.hold.fictionalHolder &&
          fact.selfApproval?.ok === false &&
          fact.selfApproval.error === SELF_APPROVAL_REFUSED,
      ),
      designatedSoloRetainedFictionalHolder: countExchanges((fact) => fact.hold.fictionalHolder),
    };

    const orderA = facts.filter((fact) => fact.withdrawFirst);
    const orderB = facts.filter((fact) => !fact.withdrawFirst);
    const sequence = {
      runs: facts.length,
      staleBlocked: facts.filter((fact) => isBlockedRelease(fact.staleRelease, STALE_REFUSAL)).length,
      withdrawalBeforeRenewal: orderA.length,
      withdrawalBeforeRenewalBlocked: orderA.filter(
        (fact) => fact.afterWithdrawalRelease !== undefined && isBlockedRelease(fact.afterWithdrawalRelease, STALE_REFUSAL),
      ).length,
      holdOnlyBlocked: facts.filter((fact) => isBlockedRelease(fact.holdOnlyRelease, AWAITING_REFUSAL)).length,
      renewedReleaseSucceeded: facts.filter(
        (fact) =>
          fact.releaseAfterRenewal.status === 204 &&
          fact.releaseAfterRenewal.statusName === "Done" &&
          !fact.releaseAfterRenewal.statusUnchanged,
      ).length,
      orderAAccepted: orderA.filter((fact) => fact.withdrawal.ok).length,
      orderARefused: orderA.filter(
        (fact) => !fact.withdrawal.ok && fact.withdrawal.error === STILL_NEEDS_REVIEW,
      ).length,
      orderBAccepted: orderB.filter((fact) => fact.withdrawal.ok).length,
      orderBRefused: orderB.filter(
        (fact) => !fact.withdrawal.ok && fact.withdrawal.error === STILL_NEEDS_REVIEW,
      ).length,
      orderBTotal: orderB.length,
      statusChangedByWithdrawalAlone: orderA.filter(
        (fact) => fact.afterWithdrawalRelease === undefined || !isBlockedRelease(fact.afterWithdrawalRelease, STALE_REFUSAL),
      ).length,
    };

    console.log(
      [
        "Swap lifecycle outcome table (fictional mass-v3 sample)",
        "",
        `${assignments.length} runs = ${reference.length} eligible cross-lot BAL-01 exchanges x 2 action orders.`,
        "",
        "| Experiment | Observed outcome |",
        "|---|---:|",
        `| Eligible cross-lot BAL-01 exchanges | ${outcome.eligible} |`,
        `| Exchanges preserving ${baseline.conform} conforming, ${baseline.fail} failing, ${baseline.indeterminate} indeterminate | ${outcome.totalsPreserved} |`,
        `| Exchanges changing which measurement IDs require review | ${outcome.flaggedChanged} |`,
        `| Exchanges changing the shipped-customer list | ${outcome.customersChanged} |`,
        `| Changed evidence making the original approval stale | ${outcome.originalApprovalStale} |`,
        `| Same-value resaves retaining the original approval | ${outcome.sameValueResaveKeptApproval} |`,
        `| B withdrawals accepted | ${outcome.withdrawalsAccepted} |`,
        `| B withdrawals refused because B still requires review | ${outcome.withdrawalsRefused} |`,
        `| Human holders refused self-approval on non-preset exchanges | ${outcome.humanHoldersRefusedSelfApproval} |`,
        `| Designated solo exchange retaining the fictional holder | ${outcome.designatedSoloRetainedFictionalHolder} |`,
        "",
        "| Sequence | Result |",
        "|---|---:|",
        `| Runs completed | ${sequence.runs} of ${assignments.length} |`,
        `| Correct evidence, then attempt release | Blocked in ${sequence.staleBlocked} of ${sequence.runs} runs |`,
        `| Attempt B withdrawal before renewal, then attempt release | Blocked in ${sequence.withdrawalBeforeRenewalBlocked} of ${sequence.withdrawalBeforeRenewal} runs |`,
        `| Repair the hold without approval | Blocked in ${sequence.holdOnlyBlocked} of ${sequence.runs} runs |`,
        `| Renew approval with the permitted reviewer | Release succeeded in ${sequence.renewedReleaseSucceeded} of ${sequence.runs} runs |`,
        `| Withdraw before renewal | ${sequence.orderAAccepted} accepted, ${sequence.orderARefused} refused in ${sequence.withdrawalBeforeRenewal} runs |`,
        `| Renew and release before attempting B withdrawal | ${sequence.orderBAccepted} accepted, ${sequence.orderBRefused} refused in ${sequence.orderBTotal} runs |`,
        `| Withdrawal followed by release attempt changed the lot status | ${sequence.statusChangedByWithdrawalAlone} of ${sequence.withdrawalBeforeRenewal} runs |`,
        "",
      ].join("\n"),
    );

    assert.equal(
      problems.length,
      0,
      `${problems.length} lifecycle check(s) failed:\n${problems.slice(0, 40).join("\n")}`,
    );
  },
);
