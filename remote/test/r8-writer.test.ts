import assert from "node:assert/strict";
import { test } from "node:test";
import { Jira } from "../../forge/src/jira.ts";
import { LabService } from "../../forge/src/service.ts";
import type {
  EvidenceConfirmer,
  EvidencePostClaim,
  EvidenceRendererInput,
  EvidenceSource,
} from "../../forge/src/database.ts";
import type { LookBackReport } from "../../shared/engine.ts";
import { readNotebook } from "../src/notebook.js";
import {
  assignmentRequest,
  pinNotebook,
  signFit,
  startHarness,
} from "./helpers.js";
import { notebookFixture } from "./notebook-fixture.js";

const SITE = "fictional-site";

test("R8 actual remote handoff overlaps a delayed Forge POST without a second creator", async () => {
  const notebook = notebookFixture();
  const claims = new Map<string, EvidencePostClaim>();
  const sources: EvidenceSource[] = [];
  const evidenceInputs = new Map<string, EvidenceRendererInput[]>();
  const confirmers: EvidenceConfirmer[] = [];
  const runs = new Map<
    string,
    { report: LookBackReport; commentId?: string }
  >();
  const leases = new Set<string>();
  const unexpected = async (): Promise<never> =>
    assert.fail("Unexpected notebook mutation during evidence posting");
  const db: ConstructorParameters<typeof LabService>[0] = {
    getSettings: async () => notebook.settings,
    getSampleChoice: async () => undefined,
    isSampleCreating: async () => false,
    isResetting: async () => false,
    listRecords: async () => notebook.records,
    listMeasurements: async () => notebook.lab.measurements,
    listChecks: async () => notebook.lab.checks ?? [],
    getRun: async (_site, _issue, hash) => runs.get(hash),
    listRuns: async () => [...runs.values()].map((run) => run.report),
    saveRun: async (_site, _issue, report, commentId) => {
      runs.set(report.hash, { report, commentId });
    },
    putResults: async (_site, _issue, report) => {
      assert.equal(report.results.length, 57);
    },
    leaseSecondsRemaining: unexpected,
    acquireLease: async (_site, name) => {
      if (leases.has(name)) return false;
      leases.add(name);
      return true;
    },
    releaseLease: async (_site, name) => {
      leases.delete(name);
    },
    claimEvidencePost: async (_site, _issue, hash, owner) => {
      if (claims.has(hash)) return false;
      claims.set(hash, { hash, owner });
      return true;
    },
    releaseEvidencePost: async () => {},
    listRunComments: async () => [],
    acknowledgeEvidencePost: async (_site, _issue, hash, commentId) => {
      claims.set(hash, {
        hash,
        owner: claims.get(hash)?.owner ?? "recovered",
        commentId,
      });
    },
    listEvidenceClaims: async () => [...claims.values()],
    addEvidenceSource: async (_site, _issue, hash, receipt) => {
      if (!sources.some((source) => source.receipt === receipt))
        sources.push({ hash, receipt });
    },
    listEvidenceSources: async () => sources,
    saveEvidenceInput: async (site, issueId, input) => {
      const key = `${site}:${issueId}`;
      const inputs = evidenceInputs.get(key) ?? [];
      if (
        !inputs.some(
          (stored) =>
            stored.hash === input.hash && stored.receipt === input.receipt,
        )
      )
        inputs.push(structuredClone(input));
      evidenceInputs.set(key, inputs);
    },
    listEvidenceInputs: async (site, issueId) =>
      structuredClone(evidenceInputs.get(`${site}:${issueId}`) ?? []).sort(
        (left, right) =>
          left.hash.localeCompare(right.hash) ||
          left.receipt.localeCompare(right.receipt),
      ),
    getEvidenceInput: async (site, issueId, hash, receipt) => {
      const input = evidenceInputs
        .get(`${site}:${issueId}`)
        ?.find((stored) => stored.hash === hash && stored.receipt === receipt);
      return input && { headline: input.headline, evidence: input.evidence };
    },
    saveEvidenceConfirmers: async (_site, _issue, hash, accountIds) => {
      for (const accountId of accountIds)
        if (
          !confirmers.some(
            (entry) => entry.hash === hash && entry.accountId === accountId,
          )
        )
          confirmers.push({ hash, accountId });
    },
    listEvidenceConfirmers: async () => structuredClone(confirmers),
    pendingNotebookSync: async () => [],
    getSampleOperation: async () => undefined,
    saveSettings: unexpected,
    setSampleChoice: unexpected,
    finishSampleCreation: unexpected,
    setResetting: unexpected,
    putRecord: unexpected,
    deleteRecord: unexpected,
    deleteEvidence: unexpected,
    putMeasurements: unexpected,
    putChecks: unexpected,
    deleteCheck: unexpected,
    queueNotebookSync: unexpected,
    completeNotebookSync: unexpected,
    reset: unexpected,
  };
  let remotePosts = 0;
  const harness = await startHarness({
    loadNotebook: readNotebook,
    fetchImpl: async (input, init) => {
      if (init?.method === "POST" && String(input).includes("/comment"))
        remotePosts++;
      return notebook.fetchImpl(input, init);
    },
  });
  let enter = () => {};
  let release = () => {};
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delay = true;
  const jira = new Jira(async (path, options) => {
    if (delay && options.method === "POST" && path.endsWith("/comment")) {
      delay = false;
      enter();
      await blocked;
    }
    return notebook.fetchImpl(`https://jira.invalid${path}`, options);
  });
  const service = new LabService(
    db,
    jira,
    undefined,
    async (_site, issueId) => {
      const response = await fetch(`${harness.url}/evidence-receipts`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${await signFit(harness.keys.privateKey, { moduleKey: "lab-reconcile" })}`,
        },
        body: JSON.stringify({ issueId }),
      });
      assert.equal(response.status, 200);
      return ((await response.json()) as { receipts: string[] }).receipts;
    },
  );
  try {
    await pinNotebook(harness, notebook);
    const pendingForge = service.run(SITE, notebook.failure.issueId);
    await entered;
    try {
      const response = await harness.rpc(
        assignmentRequest(
          "SendMessage",
          "ISSUE_ASSIGNMENT",
          notebook.failure.issueKey,
        ),
      );
      const result = await response.json();
      assert.equal(
        result.result?.task.status.state,
        "TASK_STATE_COMPLETED",
        JSON.stringify(result),
      );
      assert.equal(
        notebook.comments.length,
        0,
        "the only POST is still blocked",
      );
      assert.equal(remotePosts, 0);
    } finally {
      release();
    }
    await pendingForge;
    assert.equal(notebook.comments.length, 1);
    await service.reconcile(SITE);
    assert.equal(notebook.comments.length, 1);
    const inputs = await db.listEvidenceInputs(SITE, notebook.failure.issueId);
    assert.equal(inputs.length, 1);
    assert.match(
      inputs[0].evidence,
      /report hash \(sha256 of lab and result\)/,
    );
    assert.match(JSON.stringify(notebook.comments), /Look-back panel/);
    assert.equal(remotePosts, 0);
  } finally {
    release();
    await harness.close();
  }
});
