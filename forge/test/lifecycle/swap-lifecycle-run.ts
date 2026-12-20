import { parentPort, workerData } from "node:worker_threads";
import { flagged, type LookBackReport } from "../../../shared/engine.ts";
import { SAMPLES } from "../../../shared/sample-lab.ts";
import {
  FIXTURE_HOLD_LOT,
  type LotContainmentView,
} from "../../src/containment.ts";
import {
  createWorld,
  LINK_TYPE_ID,
  MEMBER_ACCOUNT,
  PROJECT_ID,
  SITE,
  TASK_ISSUE_TYPE_ID,
  type ResolverReply,
  type World,
  type WorldOptions,
} from "../setup-world.ts";

export const SIGNER_ACCOUNT = "account-signer";
export const NOTICE_LOT = "GP-26Q2";
export const WITHDRAWN_LABEL = "asfound-notice-withdrawn";
export const STILL_NEEDS_REVIEW =
  "This draft's shipment still needs review on the current evidence.";
export const SELF_APPROVAL_REFUSED =
  "A different person must give the second-person approval.";

const WORLD_OPTIONS: WorldOptions = {
  fixture: "team-managed-workflow.json",
  projectId: PROJECT_ID,
  issueTypeId: TASK_ISSUE_TYPE_ID,
  projectShape: "standard",
  linkShape: "standard",
  releaseStatus: "Done",
  payloadShape: "string",
};

export interface Assignment {
  index: number;
  left: string;
  right: string;
  withdrawFirst: boolean;
}

export interface Counts {
  conform: number;
  fail: number;
  indeterminate: number;
}

export interface ReleaseAttempt {
  status: number;
  message: string | undefined;
  statusUnchanged: boolean;
}

export interface RunFacts {
  index: number;
  left: string;
  right: string;
  withdrawFirst: boolean;
  baselineCounts: Counts;
  swappedCounts: Counts;
  baselineFlagged: string[];
  swappedFlagged: string[];
  baselineCustomers: string[];
  swappedCustomers: string[];
  revisionChanged: boolean;
  hashChanged: boolean;
  originalApproval: { approved: boolean; gate: string | undefined; fictionalHolder: boolean };
  sameValueResave: {
    revisionSame: boolean;
    hashSame: boolean;
    gate: string | undefined;
    approved: boolean;
    generationSame: boolean;
  };
  staleGate: string | undefined;
  staleApproved: boolean;
  staleGenerationSame: boolean;
  staleRelease: ReleaseAttempt;
  withdrawal: {
    when: "before-renewal" | "after-release";
    ok: boolean;
    error: string | undefined;
    labelled: boolean;
  };
  afterWithdrawalRelease?: ReleaseAttempt;
  hold: {
    fictionalHolder: boolean;
    approved: boolean;
    gate: string | undefined;
    maySign: boolean;
  };
  selfApproval?: { ok: boolean; error: string | undefined };
  holdOnlyRelease: ReleaseAttempt;
  renewal: {
    approved: boolean;
    gate: string | undefined;
    fictionalHolder: boolean;
  };
  releaseAfterRenewal: ReleaseAttempt & { statusName: string };
  finalEvidenceSame: boolean;
}

export interface RunFailure {
  index: number;
  left: string;
  right: string;
  withdrawFirst: boolean;
  error: string;
}

export type RunOutcome = RunFacts | RunFailure;

const checked = (reply: ResolverReply): Record<string, unknown> => {
  if (!reply.ok) throw new Error(reply.error ?? "Resolver refused the request");
  return reply.value ?? {};
};

function countsOf(report: LookBackReport): Counts {
  return {
    conform: report.counts["still conforms"],
    fail: report.counts["now fails"],
    indeterminate: report.counts.indeterminate,
  };
}

function flaggedIds(report: LookBackReport): string[] {
  return report.results
    .filter(flagged)
    .map((row) => row.measurementId)
    .sort();
}

function customersOf(report: LookBackReport): string[] {
  return report.customers.map(({ customer }) => customer).sort();
}

function q4Hold(panel: Record<string, unknown>): LotContainmentView {
  const hold = (panel.containment as { holds: LotContainmentView[] }).holds.find(
    (entry) => entry.lotId === FIXTURE_HOLD_LOT,
  );
  if (!hold) throw new Error(`${FIXTURE_HOLD_LOT} is missing from the lot holds`);
  return hold;
}

async function releaseAttempt(
  world: World,
  lotIssueId: string,
  transitionId: string,
  recordedStatus: { id: string; name: string },
): Promise<ReleaseAttempt> {
  const response = await world.releasePost(lotIssueId, transitionId);
  const text = await response.text();
  let message: string | undefined;
  try {
    const body = JSON.parse(text) as { errorMessages?: string[] };
    message = body.errorMessages?.[0];
  } catch {
    message = undefined;
  }
  return {
    status: response.status,
    message,
    statusUnchanged: JSON.stringify(world.issueStatus(lotIssueId)) === JSON.stringify(recordedStatus),
  };
}

export async function runLifecycle(assignment: Assignment): Promise<RunFacts> {
  const { index, left, right, withdrawFirst } = assignment;
  const world = createWorld(WORLD_OPTIONS);
  try {
    const admin = async (name: string, payload: unknown = {}) =>
      checked(await world.invokeAdmin(name, payload));
    let prepared: ResolverReply | undefined;
    for (let attempt = 0; attempt < 12; attempt++) {
      prepared = await world.invokeAdmin("prepareStorage");
      if (prepared.ok) break;
    }
    if (!prepared?.ok) throw new Error(prepared?.error ?? "Storage preparation failed");
    const boot = await admin("bootstrap");
    const settings = {
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      releaseStatus: "Done",
    };
    await admin("saveSettings", {
      settingsVersion: boot.settingsVersion,
      ...settings,
      linkTypeId: LINK_TYPE_ID,
      policy: "step",
      writeBack: "system",
    });
    let creation = await admin("createSample", { sample: "mass-v3", projectId: PROJECT_ID });
    while (creation.done !== true) {
      creation = await admin("createSample", { operation: creation.operation });
    }
    const generation = (await admin("bootstrap")).sample as { generation?: unknown };
    if (typeof generation.generation !== "string")
      throw new Error("The sample generation is unavailable");
    await admin("installReleaseGate");
    const verified = await admin("verifyReleaseGate", {
      generation: generation.generation,
      ...settings,
    });
    if (verified.verified !== true) throw new Error("The release gate was not verified");

    const records = await world.db.listRecords(SITE);
    const idOf = (id: string): string => {
      const entry = records.find((row) => row.record.data.id === id);
      if (!entry?.issueId) throw new Error(`Record ${id} is not mapped to a Jira issue`);
      return entry.issueId;
    };
    const q4IssueId = idOf(FIXTURE_HOLD_LOT);
    const failureIssueId = idOf(SAMPLES["mass-v3"].failureId);
    const projectContext = { project: { id: PROJECT_ID } };
    const ext = { ...projectContext, issue: { id: failureIssueId } };
    const act = async (
      name: string,
      payload: Record<string, unknown> = {},
      actor = MEMBER_ACCOUNT,
      context: Record<string, unknown> = ext,
    ): Promise<Record<string, unknown>> =>
      checked(await world.invokeLab(name, payload, context, actor));
    const panel = async (): Promise<Record<string, unknown>> => act("panelSnapshot");

    const opening = await panel();
    const baseReport = opening.report as LookBackReport;
    const baselineCounts = countsOf(baseReport);
    const baselineFlagged = flaggedIds(baseReport);
    const baselineCustomers = customersOf(baseReport);
    const baseIdentity = { hash: baseReport.hash, revision: opening.revision as string };

    const drafted = await act("draftNotice", { lotId: NOTICE_LOT, ...baseIdentity });
    const noticeIssueId = drafted.noticeIssueId as string;
    if (typeof noticeIssueId !== "string") throw new Error("The notice draft has no issue id");

    const signedOriginal = await act(
      "signRelease",
      { lotId: FIXTURE_HOLD_LOT, ...baseIdentity },
      SIGNER_ACCOUNT,
    );
    const originalApproval = {
      approved: signedOriginal.approved === true,
      gate: signedOriginal.gate as string | undefined,
      fictionalHolder: signedOriginal.fictionalHolder === true,
    };
    const originalGeneration = signedOriginal.generation as string | undefined;

    const labView = (await act("labSnapshot", {}, MEMBER_ACCOUNT, projectContext)) as {
      lab: { measurements: Array<Record<string, unknown> & { id: string; value: number }> };
    };
    const rows = labView.lab.measurements;
    const first = rows.find((row) => row.id === left);
    const second = rows.find((row) => row.id === right);
    if (!first || !second) throw new Error(`Rows ${left} and ${right} are missing from the lab`);

    await act(
      "saveMeasurements",
      { revision: baseIdentity.revision, rows: [{ ...first }, { ...second }] },
      MEMBER_ACCOUNT,
      projectContext,
    );
    const afterResave = await panel();
    const resaveHold = q4Hold(afterResave);
    const sameValueResave = {
      revisionSame: afterResave.revision === baseIdentity.revision,
      hashSame: (afterResave.report as LookBackReport).hash === baseIdentity.hash,
      gate: resaveHold.gate,
      approved: resaveHold.approved,
      generationSame: resaveHold.generation === originalGeneration,
    };

    await act(
      "saveMeasurements",
      {
        revision: baseIdentity.revision,
        rows: [
          { ...first, value: second.value },
          { ...second, value: first.value },
        ],
      },
      MEMBER_ACCOUNT,
      projectContext,
    );
    const swappedPanel = await panel();
    const swappedReport = swappedPanel.report as LookBackReport;
    const swappedCounts = countsOf(swappedReport);
    const swappedFlagged = flaggedIds(swappedReport);
    const swappedCustomers = customersOf(swappedReport);
    const swappedIdentity = { hash: swappedReport.hash, revision: swappedPanel.revision as string };
    const staleHold = q4Hold(swappedPanel);

    const done = world.guardedTransitions.find((transition) => transition.to.name === "Done");
    if (!done) throw new Error("The guarded Done transition is missing");
    const openingStatus = world.issueStatus(q4IssueId);
    const staleRelease = await releaseAttempt(world, q4IssueId, done.id, openingStatus);

    const withdraw = async (when: "before-renewal" | "after-release") => {
      const reply = await world.invokeLab(
        "withdrawNotice",
        { lotId: NOTICE_LOT, noticeIssueId, ...swappedIdentity },
        ext,
        MEMBER_ACCOUNT,
      );
      const labelSet = world.issues.get(noticeIssueId)?.fields.labels ?? [];
      return {
        when,
        ok: reply.ok,
        error: reply.error,
        labelled: labelSet.includes(WITHDRAWN_LABEL),
      };
    };

    let withdrawal: RunFacts["withdrawal"] | undefined;
    let afterWithdrawalRelease: ReleaseAttempt | undefined;
    if (withdrawFirst) {
      withdrawal = await withdraw("before-renewal");
      afterWithdrawalRelease = await releaseAttempt(world, q4IssueId, done.id, openingStatus);
    }

    const held = await act("holdLot", { lotId: FIXTURE_HOLD_LOT, ...swappedIdentity });
    const hold = {
      fictionalHolder: held.fictionalHolder === true,
      approved: held.approved === true,
      gate: held.gate as string | undefined,
      maySign: held.maySign === true,
    };
    let selfApproval: RunFacts["selfApproval"];
    if (!hold.fictionalHolder) {
      const reply = await world.invokeLab(
        "signRelease",
        { lotId: FIXTURE_HOLD_LOT, ...swappedIdentity },
        ext,
        MEMBER_ACCOUNT,
      );
      selfApproval = { ok: reply.ok, error: reply.error };
    }

    const holdOnlyRelease = await releaseAttempt(world, q4IssueId, done.id, openingStatus);

    const signedRenewal = await act(
      "signRelease",
      { lotId: FIXTURE_HOLD_LOT, ...swappedIdentity },
      SIGNER_ACCOUNT,
    );
    const renewal = {
      approved: signedRenewal.approved === true,
      gate: signedRenewal.gate as string | undefined,
      fictionalHolder: signedRenewal.fictionalHolder === true,
    };
    const releaseAfterRenewal = await releaseAttempt(world, q4IssueId, done.id, openingStatus);
    const releasedStatus = world.issueStatus(q4IssueId);

    if (!withdrawFirst) withdrawal = await withdraw("after-release");
    if (!withdrawal) throw new Error("No withdrawal was attempted.");

    const finalPanel = await panel();
    const finalReport = finalPanel.report as LookBackReport;
    const finalEvidenceSame =
      finalReport.hash === swappedIdentity.hash && finalPanel.revision === swappedIdentity.revision;

    return {
      index,
      left,
      right,
      withdrawFirst,
      baselineCounts,
      swappedCounts,
      baselineFlagged,
      swappedFlagged,
      baselineCustomers,
      swappedCustomers,
      revisionChanged: swappedIdentity.revision !== baseIdentity.revision,
      hashChanged: swappedIdentity.hash !== baseIdentity.hash,
      originalApproval,
      sameValueResave,
      staleGate: staleHold.gate,
      staleApproved: staleHold.approved,
      staleGenerationSame: staleHold.generation === originalGeneration,
      staleRelease,
      withdrawal,
      ...(afterWithdrawalRelease ? { afterWithdrawalRelease } : {}),
      hold,
      ...(selfApproval ? { selfApproval } : {}),
      holdOnlyRelease,
      renewal,
      releaseAfterRenewal: { ...releaseAfterRenewal, statusName: releasedStatus.name },
      finalEvidenceSame,
    };
  } finally {
    world.close();
  }
}

async function workerMain(): Promise<void> {
  const { assignments } = workerData as { assignments: Assignment[] };
  const results: RunOutcome[] = [];
  for (const assignment of assignments) {
    const { index, left, right, withdrawFirst } = assignment;
    try {
      results.push(await runLifecycle(assignment));
    } catch (error: unknown) {
      results.push({
        index,
        left,
        right,
        withdrawFirst,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  parentPort?.postMessage({ type: "done", results });
  parentPort?.close();
}

if (parentPort) void workerMain();
