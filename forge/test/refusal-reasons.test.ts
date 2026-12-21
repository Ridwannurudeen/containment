import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { SAMPLES } from "../../shared/sample-lab.ts";
import {
  caseReviewRefusalMessage,
  FIXTURE_HOLD_LOT,
  HELD_LABEL,
  RELEASE_APPROVAL_REQUIRED,
  type ReleaseRefusalContext,
} from "../src/containment.ts";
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
} from "./setup-world.ts";

const UNVERIFIED =
  "Release requirements are not verified for this lot. Check the lot panel, then use Hold, Repair hold or Approve release as shown.";
const AWAITING =
  "No current approval covers this lot. If the lot panel shows Hold or Repair hold, use it. Then a different person chooses Approve release.";
const STALE =
  "The recorded approval covers earlier evidence. Use Repair hold, then a different person approves, or Clear stale hold if the panel shows it.";
const HUMAN_HOLD =
  "This evidence requires a human hold. In the lot panel, use Repair hold, then have a different person choose Approve release.";
const OTHER_SOURCE =
  "Another source holds or flags this lot without current approval. Use the lot panel's Hold, Repair hold, Approve release or Clear stale hold.";
const HOLD_MARKER =
  "This lot still carries a Jira hold marker. Ask a Jira administrator to check and reconcile the marker before release.";
const SOURCE_CLEARED =
  "The held source has no current failure report. Review it in the lot panel and use Clear stale hold if it no longer flags this lot.";
const REVIEW_STALE =
  "This imported case review is stale. Open the saved case in Lab and use its current review, or choose Create Jira review if none exists.";
const REVIEW_UNAVAILABLE =
  "The imported case review could not be verified. Retry, or open the saved case in Lab and use the Jira review action shown there.";

const SIGNER_ACCOUNT = "account-signer";
const OPTIONS: WorldOptions = {
  fixture: "team-managed-workflow.json",
  projectId: PROJECT_ID,
  issueTypeId: TASK_ISSUE_TYPE_ID,
  projectShape: "standard",
  linkShape: "standard",
  releaseStatus: "Done",
  payloadShape: "string",
};

async function preparedWorld() {
  const world = createWorld(OPTIONS);
  let prepared: ResolverReply | undefined;
  for (let attempt = 0; attempt < 12; attempt++) {
    prepared = await world.invokeAdmin("prepareStorage");
    if (prepared.ok) break;
  }
  assert.equal(prepared?.ok, true, prepared?.error);
  const boot = await world.invokeAdmin("bootstrap");
  assert.equal(boot.ok, true, boot.error);
  const settings = {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    releaseStatus: "Done",
  };
  const saved = await world.invokeAdmin("saveSettings", {
    settingsVersion: boot.value!.settingsVersion,
    ...settings,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
  });
  assert.equal(saved.ok, true, saved.error);
  let creation = await world.invokeAdmin("createSample", {
    sample: "mass-v3",
    projectId: PROJECT_ID,
  });
  assert.equal(creation.ok, true, creation.error);
  while (creation.value?.done !== true) {
    creation = await world.invokeAdmin("createSample", {
      operation: creation.value!.operation,
    });
    assert.equal(creation.ok, true, creation.error);
  }
  const generation = (await world.invokeAdmin("bootstrap")).value!.sample as {
    generation?: unknown;
  };
  assert.equal(typeof generation.generation, "string");
  const installed = await world.invokeAdmin("installReleaseGate");
  assert.equal(installed.ok, true, installed.error);
  const verified = await world.invokeAdmin("verifyReleaseGate", {
    generation: generation.generation,
    ...settings,
  });
  assert.equal(verified.ok, true, verified.error);
  assert.equal(verified.value?.verified, true);
  const records = await world.db.listRecords(SITE);
  const failure = records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.id === SAMPLES["mass-v3"].failureId,
  );
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(failure?.issueId && failure.issueKey, "the failed calibration is mapped");
  assert.ok(lot?.issueId, "the held sample lot is mapped");
  const done = world.guardedTransitions.find((transition) => transition.to.name === "Done");
  assert.ok(done, "the guarded Done transition exists");
  return { world, failure, lot, done };
}

type Prepared = Awaited<ReturnType<typeof preparedWorld>>;

async function snapshot(
  world: World,
  issueId: string,
): Promise<{ report: { hash: string }; revision: string }> {
  const reply = await world.invokeLab(
    "panelSnapshot",
    {},
    { project: { id: PROJECT_ID }, issue: { id: issueId } },
    MEMBER_ACCOUNT,
  );
  assert.equal(reply.ok, true, reply.error);
  return reply.value as unknown as { report: { hash: string }; revision: string };
}

async function refusal(prepared: Prepared, transitionId = prepared.done.id): Promise<string | undefined> {
  const { world, lot } = prepared;
  const before = world.issueStatus(lot.issueId!);
  const response = await world.releasePost(lot.issueId!, transitionId);
  const body = JSON.parse(await response.text()) as { errorMessages?: string[] };
  assert.equal(response.status, 400);
  assert.deepEqual(world.issueStatus(lot.issueId!), before);
  return body.errorMessages?.[0];
}

async function swapEvidence(prepared: Prepared, opening: { report: { hash: string }; revision: string }) {
  const { world, failure } = prepared;
  const project = { project: { id: PROJECT_ID } };
  const labReply = await world.invokeLab("labSnapshot", {}, project, MEMBER_ACCOUNT);
  assert.equal(labReply.ok, true, labReply.error);
  const rows = (labReply.value as {
    lab: { measurements: Array<Record<string, unknown> & { id: string; value: number }> };
  }).lab.measurements;
  const first = rows.find((row) => row.id === "GP-BAL01-03");
  const second = rows.find((row) => row.id === "GP-BAL01-20");
  assert.ok(first && second);
  const saved = await world.invokeLab(
    "saveMeasurements",
    {
      revision: opening.revision,
      rows: [{ ...first, value: second.value }, { ...second, value: first.value }],
    },
    project,
    MEMBER_ACCOUNT,
  );
  assert.equal(saved.ok, true, saved.error);
  assert.ok(failure.issueId);
  return snapshot(world, failure.issueId);
}

test("refusal reasons follow the canonical journey phase by phase", async () => {
  const prepared = await preparedWorld();
  const { world, failure } = prepared;
  try {
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
    const opening = await snapshot(world, failure.issueId!);
    assert.equal(await refusal(prepared), AWAITING, "before approval");

    const signed = await world.invokeLab(
      "signRelease",
      { lotId: FIXTURE_HOLD_LOT, hash: opening.report.hash, revision: opening.revision },
      ext,
      SIGNER_ACCOUNT,
    );
    assert.equal(signed.ok, true, signed.error);

    const corrected = await swapEvidence(prepared, opening);
    assert.equal(await refusal(prepared), STALE, "after the correction");

    const repaired = await world.invokeLab(
      "holdLot",
      { lotId: FIXTURE_HOLD_LOT, hash: corrected.report.hash, revision: corrected.revision },
      ext,
      MEMBER_ACCOUNT,
    );
    assert.equal(repaired.ok, true, repaired.error);
    assert.equal(await refusal(prepared), AWAITING, "after Repair hold without approval");
  } finally {
    world.close();
  }
});

test("a flagged lot with no hold refuses with the awaiting reason", async () => {
  const prepared = await preparedWorld();
  const { world, lot } = prepared;
  try {
    const state = structuredClone((await world.db.getContainment(SITE, lot.issueId!))!);
    assert.ok(state.hold);
    delete state.hold;
    await world.db.putContainment(SITE, state);
    const issue = world.issues.get(lot.issueId!)!;
    issue.fields.labels = issue.fields.labels.filter((label) => label !== HELD_LABEL);
    issue._props.delete("asfound-containment");
    assert.equal(await refusal(prepared), AWAITING, "no hold");
  } finally {
    world.close();
  }
});

test("a correction saved before approval refuses with the awaiting reason and blocks a later approval", async () => {
  const prepared = await preparedWorld();
  const { world, failure } = prepared;
  try {
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
    const opening = await snapshot(world, failure.issueId!);
    const corrected = await swapEvidence(prepared, opening);
    assert.equal(await refusal(prepared), AWAITING, "correction before approval");
    const signed = await world.invokeLab(
      "signRelease",
      { lotId: FIXTURE_HOLD_LOT, hash: corrected.report.hash, revision: corrected.revision },
      ext,
      SIGNER_ACCOUNT,
    );
    assert.equal(signed.ok, false, "a different person cannot approve the uncorrected hold");
    assert.match(
      signed.error ?? "",
      /Reload the source Look-back and confirm a current hold before second-person approval/,
    );
  } finally {
    world.close();
  }
});

test("a hold that needs repair refuses with the awaiting reason", async () => {
  const prepared = await preparedWorld();
  const { world, lot } = prepared;
  try {
    const saved = structuredClone((await world.db.getContainment(SITE, lot.issueId!))!);
    assert.ok(saved.hold);
    const notReady = structuredClone(saved);
    notReady.hold!.ready = false;
    await world.db.putContainment(SITE, notReady);
    assert.equal(await refusal(prepared), AWAITING, "not ready");
    const selfApproved = structuredClone(saved);
    selfApproved.hold!.ready = true;
    selfApproved.hold!.signer = selfApproved.hold!.by;
    await world.db.putContainment(SITE, selfApproved);
    assert.equal(await refusal(prepared), AWAITING, "self-approved");
  } finally {
    world.close();
  }
});

test("a human hold that no longer matches the sample refuses with the repair reason", async () => {
  const prepared = await preparedWorld();
  const { world, failure, lot } = prepared;
  try {
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
    const opening = await snapshot(world, failure.issueId!);
    const signed = await world.invokeLab(
      "signRelease",
      { lotId: FIXTURE_HOLD_LOT, hash: opening.report.hash, revision: opening.revision },
      ext,
      SIGNER_ACCOUNT,
    );
    assert.equal(signed.ok, true, signed.error);
    const calibration = failure.record;
    assert.equal(calibration.kind, "calibration");
    const edited = await world.invokeLab(
      "saveRecord",
      { revision: opening.revision, record: { ...calibration, data: { ...calibration.data, asFound: 81 } } },
      { project: { id: PROJECT_ID } },
      SIGNER_ACCOUNT,
    );
    assert.equal(edited.ok, true, edited.error);
    const current = await snapshot(world, failure.issueId!);
    const state = structuredClone((await world.db.getContainment(SITE, lot.issueId!))!);
    assert.ok(state.hold);
    state.hold.hash = current.report.hash;
    state.hold.revision = current.revision;
    await world.db.putContainment(SITE, state);
    assert.equal(await refusal(prepared), HUMAN_HOLD);
  } finally {
    world.close();
  }
});

test("another source flagging the lot without current approval refuses for that cause", async () => {
  const prepared = await preparedWorld();
  const { world, failure } = prepared;
  try {
    const secondId = "29999";
    const secondKey = "LAB-X";
    const original = failure.record;
    assert.equal(original.kind, "calibration");
    const secondRecord = structuredClone(original);
    secondRecord.data.id = "CAL-SECOND";
    await world.db.putRecord(SITE, secondRecord, secondId, secondKey, true);
    const originalIssue = world.issues.get(failure.issueId!)!;
    const secondIssue = structuredClone(originalIssue);
    secondIssue.id = secondId;
    secondIssue.key = secondKey;
    secondIssue._props.set("asfound", secondRecord);
    world.issues.set(secondId, secondIssue);
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
    const opening = await snapshot(world, failure.issueId!);
    const repaired = await world.invokeLab(
      "holdLot",
      { lotId: FIXTURE_HOLD_LOT, hash: opening.report.hash, revision: opening.revision },
      ext,
      MEMBER_ACCOUNT,
    );
    assert.equal(repaired.ok, true, repaired.error);
    const signed = await world.invokeLab(
      "signRelease",
      { lotId: FIXTURE_HOLD_LOT, hash: opening.report.hash, revision: opening.revision },
      ext,
      SIGNER_ACCOUNT,
    );
    assert.equal(signed.ok, true, signed.error);
    assert.equal(await refusal(prepared), OTHER_SOURCE);
  } finally {
    world.close();
  }
});

test("an orphan hold marker refuses release and the app refuses a new hold on it", async () => {
  const prepared = await preparedWorld();
  const { world, failure, lot } = prepared;
  try {
    const ext = { project: { id: PROJECT_ID }, issue: { id: failure.issueId! } };
    const state = structuredClone((await world.db.getContainment(SITE, lot.issueId!))!);
    assert.ok(state.hold);
    delete state.hold;
    await world.db.putContainment(SITE, state);
    assert.equal(await refusal(prepared), HOLD_MARKER, "marker without a saved hold");
    const opening = await snapshot(world, failure.issueId!);
    const held = await world.invokeLab(
      "holdLot",
      { lotId: FIXTURE_HOLD_LOT, hash: opening.report.hash, revision: opening.revision },
      ext,
      MEMBER_ACCOUNT,
    );
    assert.equal(held.ok, false, "Hold cannot resolve an orphan marker");
    assert.match(held.error ?? "", /Reconcile its existing marker before placing another hold/);
    assert.equal(await refusal(prepared), HOLD_MARKER, "after the refused hold");
  } finally {
    world.close();
  }
});

test("the setup check refusal stays within 140 characters with a real reference", async () => {
  const prepared = await preparedWorld();
  const { world, lot, done } = prepared;
  try {
    const state = structuredClone((await world.db.getContainment(SITE, lot.issueId!))!);
    assert.ok(state.hold);
    const reference = randomUUID();
    state.releaseCheck = { reference, statusId: done.to.id, holdGeneration: state.hold.generation };
    await world.db.putContainment(SITE, state);
    const message = await refusal(prepared);
    assert.equal(message, `Release requirements are not verified for this lot. Verification reference ${reference}.`);
    assert.ok(message.length <= 140, `${message.length} characters`);
  } finally {
    world.close();
  }
});

test("every native refusal message is short and carries no identifier", () => {
  assert.equal(RELEASE_APPROVAL_REQUIRED, UNVERIFIED);
  const expected: [ReleaseRefusalContext | undefined, string | undefined][] = [
    ["awaiting-approval", AWAITING],
    ["approval-stale", STALE],
    ["human-hold", HUMAN_HOLD],
    ["other-source", OTHER_SOURCE],
    ["hold-marker", HOLD_MARKER],
    ["source-cleared", SOURCE_CLEARED],
    ["unverifiable", UNVERIFIED],
    ["setup-check", undefined],
    [undefined, undefined],
  ];
  for (const [context, message] of expected) {
    assert.equal(caseReviewRefusalMessage(context), message, String(context));
    if (!message) continue;
    assert.ok(message.length <= 140, `${context}: ${message.length}`);
    assert.doesNotMatch(
      message,
      /GP-26|CAL-|LAB-|account-|Fictional Customer|Harbor|PRS-|[0-9a-f]{64}/i,
      String(context),
    );
    assert.doesNotMatch(message, /[\u2013\u2014]/, String(context));
  }
  assert.equal(caseReviewRefusalMessage("review-stale"), REVIEW_STALE);
  assert.equal(caseReviewRefusalMessage("review-unavailable"), REVIEW_UNAVAILABLE);
});

test("every refusal is at most 140 characters and starts with its specific reason", () => {
  const reasons: [ReleaseRefusalContext, string, string][] = [
    ["awaiting-approval", "No current approval covers this lot.", "Approve release"],
    ["approval-stale", "The recorded approval covers earlier evidence.", "Repair hold"],
    ["human-hold", "This evidence requires a human hold.", "Repair hold"],
    ["other-source", "Another source holds or flags this lot without current approval.", "Approve release"],
    ["hold-marker", "This lot still carries a Jira hold marker.", "Ask a Jira administrator"],
    ["source-cleared", "The held source has no current failure report.", "Clear stale hold"],
    ["unverifiable", "Release requirements are not verified for this lot.", "Check the lot panel"],
    ["review-stale", "This imported case review is stale.", "Create Jira review if none exists"],
    ["review-unavailable", "The imported case review could not be verified.", "use the Jira review action shown there"],
  ];
  const messages = new Set<string>();
  for (const [context, reason, action] of reasons) {
    const message = caseReviewRefusalMessage(context);
    assert.ok(message, `${context} has a message`);
    assert.ok(message.length <= 140, `${context}: ${message.length} characters`);
    assert.ok(message.startsWith(reason), `${context} starts with its reason: ${message}`);
    assert.ok(message.includes(action), `${context} names its next action: ${message}`);
    assert.ok(!messages.has(message), `${context} has its own message`);
    messages.add(message);
  }
  assert.equal(messages.size, 9, "nine distinct refusal messages");
  assert.equal(caseReviewRefusalMessage("unverifiable"), RELEASE_APPROVAL_REQUIRED);
});
