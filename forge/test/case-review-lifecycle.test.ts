import assert from "node:assert/strict";
import { test } from "node:test";
import type { CaseView } from "../src/case-import.ts";
import { Database, type SqlValue } from "../src/database.ts";
import { JiraError } from "../src/jira.ts";
import { createReviewWorld, type ReviewWorld } from "./case-review-fixture.ts";

function ordinaryIssue(world: ReviewWorld, labels: string[] = []) {
  world.issues.set("900", {
    id: "900", key: "LAB-900", properties: {},
    fields: { project: { id: world.settings.projectId }, status: { name: "Open", id: "1" }, labels, issuelinks: [] },
  });
}

async function closes(world: ReviewWorld, id: string, fault?: string) {
  const results = [];
  for (const target of ["Done", "Released"]) {
    if (fault) world.adapter.failBeforeQuery = fault;
    results.push((await world.validateEvent(id, target)).result);
  }
  return results;
}

function check(world: ReviewWorld, view: CaseView, confirmIssueKey?: string) {
  return world.invoke<CaseView>("checkCaseReview", {
    caseId: view.caseId, revision: view.revision, calibrationId: view.calibrationId,
    reportHash: view.report!.hash, ...(confirmIssueKey ? { confirmIssueKey } : {}),
  });
}

const lostJira = () => { throw new Error("Jira create response timed out"); };
const bindingRead = "FROM asfound_case_review_bindings WHERE site_id = ? AND issue_id = ?";

for (const lost of ["Jira acknowledgement", "receipt insert"] as const) {
  for (const field of ["case", "assessment"] as const) {
    test(`IE-14 retains edited review identity after a lost ${lost} (${field})`, async () => {
      const world = await createReviewWorld();
      const saved = await world.savePressure();
      world.afterCreate(lost === "Jira acknowledgement" ? lostJira : () => {
        world.adapter.failBeforeQuery = "INSERT IGNORE INTO asfound_case_review_bindings";
      });
      await assert.rejects(world.createReview(saved));
      const id = world.lastCreatedIssueId()!;
      assert.deepEqual(await closes(world, id), [false, false]);
      const issue = world.issues.get(id)!;
      const description = issue.fields.description as { content: { content: { text: string }[] }[] };
      if (field === "case") description.content[0].content[0].text =
        "Reviewed by QA. " + description.content[0].content[0].text;
      else description.content.find((node) =>
        node.content[0].text.startsWith("Assessment evidence: "))!.content[0].text += " (reviewed)";
      ordinaryIssue(world, [...issue.fields.labels]);
      const amended = await world.amend(saved);
      const replacement = await world.createReview(amended);
      assert.deepEqual(await closes(world, id), [false, false]);
      issue.fields.labels = [];
      assert.deepEqual(await closes(world, id, bindingRead), [false, false]);
      const copied = world.issues.get("900")!;
      issue.fields.labels = [...copied.fields.labels];
      const staleCheck = {
        caseId: saved.caseId, revision: amended.revision, calibrationId: saved.calibrationId,
        reviewRevision: saved.revision, reportHash: saved.report!.hash,
      };
      await assert.rejects(world.invoke("syncStaleCaseReview", staleCheck), /multiple Jira work items/i);
      copied.fields.labels = [];
      await world.invoke("syncStaleCaseReview", staleCheck);
      assert.deepEqual(await closes(world, replacement.issueId), [true, true]);
      assert.deepEqual(await closes(world, "900"), [true, true]);
    });
  }
}

test("IE-15 a transient binding SELECT scopes the refusal to the imported review", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  ordinaryIssue(world);
  assert.deepEqual(await closes(world, "900"), [true, true]);
  const unrelated = await closes(world, "900", bindingRead);
  const review = await world.createReview(saved);
  await world.amend(saved);
  world.issues.get(review.issueId)!.fields.labels = [];
  world.issues.get(review.issueId)!.fields.description = undefined;
  assert.deepEqual(await closes(world, review.issueId, bindingRead), [false, false]);
  assert.deepEqual(await closes(world, "900", bindingRead), [true, true]);
  assert.deepEqual(unrelated, [true, true]);
});

test("IE-16 a committed sending update with no reply can retry without duplicating a POST", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  const execute = world.adapter.execute.bind(world.adapter);
  world.adapter.execute = async (statement, parameters) => {
    const reply = await execute(statement, parameters);
    if (statement.startsWith("UPDATE asfound_imported_cases") &&
        parameters.some((value) => typeof value === "string" && value.includes('"jiraCreation":"sending"'))) {
      world.adapter.execute = execute;
      throw new Error("Lost SQL sending response");
    }
    return reply;
  };
  await assert.rejects(world.createReview(saved));
  assert.equal(world.writes.length, 0);
  for (let attempt = 0; attempt < 2; attempt++)
    await assert.rejects(check(world, saved));
  const outcomes = await Promise.allSettled([world.createReview(saved), world.createReview(saved)]);
  assert.equal(outcomes.filter(({ status }) => status === "fulfilled").length, 1);
  assert.equal(world.writes.filter(({ method }) => method === "POST").length, 1);
  assert.deepEqual(await closes(world, world.lastCreatedIssueId()!), [true, true]);
});

test("IE-17 discovery stays pending until same-issue confirmation and never creates a duplicate", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.afterCreate(lostJira);
  await assert.rejects(world.createReview(saved));
  const id = world.lastCreatedIssueId()!;
  assert.deepEqual(await closes(world, id), [false, false]);
  const recovered = await check(world, saved);
  assert.deepEqual([recovered.reviews?.[0].state, recovered.reviews?.[0].hasIssue], ["pending", true]);
  assert.deepEqual(await closes(world, id), [false, false]);
  const checkedAgain = await check(world, saved);
  assert.equal(checkedAgain.reviews?.[0].state, "pending");
  await assert.rejects(check(world, saved, "LAB-900"));
  world.issues.get(id)!.fields.labels = [];
  const confirmed = await check(world, saved, `LAB-${id}`);
  assert.equal(confirmed.reviews?.[0].state, "current");
  assert.deepEqual(await closes(world, id), [true, true]);
  assert.equal(world.writes.filter(({ method }) => method === "POST").length, 1);
  await world.amend(saved);
  assert.deepEqual(await closes(world, id), [false, false]);
});

const caseUpdate = (statement: string) => statement.startsWith("UPDATE asfound_imported_cases");
const contains = (parameters: SqlValue[], field: string) =>
  parameters.some((value) => typeof value === "string" && value.includes(field));
const sqlSteps = [
  { step: "prepare", matches: (sql: string, args: SqlValue[]) =>
    caseUpdate(sql) && contains(args.slice(0, 1), '"jiraCreation":"prepared"') },
  { step: "claim index", matches: (sql: string, args: SqlValue[]) =>
    sql.startsWith("INSERT IGNORE INTO asfound_case_review_bindings") &&
    typeof args[1] === "string" && args[1].startsWith("claim:") },
  { step: "reserve send", matches: (sql: string, args: SqlValue[]) =>
    caseUpdate(sql) && contains(args.slice(0, 1), '"jiraCreation":"sending"') },
  { step: "record receipt", matches: (sql: string, args: SqlValue[]) =>
    sql.startsWith("INSERT IGNORE INTO asfound_case_review_bindings") &&
    typeof args[1] === "string" && args[1].startsWith("receipt:") },
  { step: "write binding", matches: (sql: string) =>
    sql.startsWith("UPDATE asfound_case_review_bindings SET issue_id") },
  { step: "confirm case", matches: (sql: string, args: SqlValue[]) =>
    caseUpdate(sql) && contains(args.slice(0, 1), '"jiraReceipt":true') },
] as const;

for (const { step, matches } of sqlSteps) {
  for (const fault of ["transient before write", "lost reply", "timeout after commit"] as const) {
    test(`review lifecycle recovers ${step} / ${fault}`, async () => {
      const world = await createReviewWorld();
      const saved = await world.savePressure();
      ordinaryIssue(world);
      const execute = world.adapter.execute.bind(world.adapter);
      let interrupted = false;
      world.adapter.execute = async (statement, args) => {
        if (interrupted || !matches(statement, args)) return execute(statement, args);
        interrupted = true;
        if (fault !== "transient before write") await execute(statement, args);
        if (fault === "timeout after commit") throw new DOMException("SQL response timed out", "TimeoutError");
        throw new Error(fault);
      };
      await Promise.allSettled([world.createReview(saved)]);
      assert.equal(interrupted, true);
      assert.deepEqual(await closes(world, "900"), [true, true]);
      const initialIssue = world.lastCreatedIssueId();
      let view: CaseView;
      if (!initialIssue) {
        assert.equal(world.writes.length, 0);
        view = (await world.createReview(saved)).view;
      } else {
        const before = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
        const allowed = await closes(world, initialIssue);
        assert.deepEqual(allowed, Array(2).fill(before.reviews?.[0].state === "current"));
        view = await check(world, saved);
        if (view.reviews?.[0].state === "pending") view = await check(world, saved, `LAB-${initialIssue}`);
      }
      assert.equal(view.reviews?.[0].state, "current");
      assert.deepEqual(await closes(world, world.lastCreatedIssueId()!), [true, true]);
      assert.equal(world.writes.filter(({ method }) => method === "POST").length, 1);
    });
  }
}

for (const fault of ["empty", "timeout", "transient"] as const) {
  test(`Jira search ${fault} retains a pending issue until discovery is available`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    world.afterCreate(lostJira);
    await assert.rejects(world.createReview(saved));
    const id = world.lastCreatedIssueId()!;
    const issue = world.issues.get(id)!;
    const labels = issue.fields.labels;
    let interrupted = false;
    if (fault === "empty") issue.fields.labels = [];
    else world.beforeJira((path) => {
      if (path !== "/rest/api/3/search/jql" || interrupted) return;
      interrupted = true;
      if (fault === "timeout") throw new DOMException("Search timed out", "TimeoutError");
      throw new JiraError(503, "Search unavailable");
    });
    try {
      await assert.rejects(check(world, saved));
      assert.deepEqual(await closes(world, id), [false, false]);
    } finally {
      issue.fields.labels = labels;
    }
    const candidate = await check(world, saved);
    assert.deepEqual([candidate.reviews?.[0].state, candidate.reviews?.[0].hasIssue], ["pending", true]);
    assert.deepEqual(await closes(world, id), [false, false]);
    const confirmed = await check(world, saved, issue.key);
    assert.equal(confirmed.reviews?.[0].state, "current");
    assert.equal(world.writes.filter(({ method }) => method === "POST").length, 1);
  });
}

test("an uncertain Jira POST without an indexed item cannot send again", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  let requests = 0;
  world.beforeJira((path, request) => {
    if (request.method !== "POST" || path !== "/rest/api/3/issue") return;
    requests++;
    throw new DOMException("Jira POST timed out", "TimeoutError");
  });
  await assert.rejects(world.createReview(saved));
  await assert.rejects(world.createReview(saved));
  await assert.rejects(check(world, saved));
  assert.equal(requests, 1);
  assert.equal(world.writes.length, 0);
  assert.equal((await world.invoke<CaseView>("openCase", { caseId: saved.caseId })).reviews?.[0].state, "pending");
});

test("a confirmed association retains an unresolved origin after rebuilding the index", async () => {
  const world = await createReviewWorld();
  const saved = await world.savePressure();
  world.afterCreate(lostJira);
  await assert.rejects(world.createReview(saved));
  const associated = world.lastCreatedIssueId()!;
  await check(world, saved);
  await check(world, saved, `LAB-${associated}`);
  const issue = world.issues.get(associated)!;
  world.issues.set("401", {
    ...structuredClone(issue), id: "401", key: "LAB-401",
    fields: { ...issue.fields, labels: [], description: undefined },
  });
  world.adapter.db.exec("DROP TABLE asfound_case_review_bindings");
  world.adapter.migrations.delete("asfound_028_case_review_bindings");
  await new Database(world.adapter).ensureSchema("cases");
  assert.deepEqual(await closes(world, associated), [true, true]);
  assert.deepEqual(await closes(world, "401"), [false, false]);
  ordinaryIssue(world, issue.fields.labels);
  assert.deepEqual(await closes(world, "900"), [true, true]);
});

for (const missing of ["binding", "receipt"] as const) {
  test(`Lab shows a confirmed review as pending while its ${missing} is missing`, async () => {
    const world = await createReviewWorld();
    const saved = await world.savePressure();
    const { issueId } = await world.createReview(saved);
    if (missing === "binding")
      world.adapter.db.prepare("DELETE FROM asfound_case_review_bindings WHERE site_id = ? AND issue_id = ?")
        .run(world.site, issueId);
    else
      world.adapter.db.prepare("DELETE FROM asfound_case_review_bindings WHERE site_id = ? AND binding_key = ?")
        .run(world.site, `receipt:${issueId}`);
    assert.deepEqual(await closes(world, issueId), [false, false]);
    const reopened = await world.invoke<CaseView>("openCase", { caseId: saved.caseId });
    assert.equal(reopened.reviews?.[0].state, "pending");
    const importedAgain = await world.invoke<CaseView>("importCase", { json: world.json, digest: saved.digest });
    assert.equal(importedAgain.reviews?.[0].state, "pending");
    assert.equal((await check(world, reopened)).reviews?.[0].state, "current");
    assert.deepEqual(await closes(world, issueId), [true, true]);
  });
}
