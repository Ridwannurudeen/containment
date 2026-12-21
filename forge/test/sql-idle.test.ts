import assert from "node:assert/strict";
import { test } from "node:test";
import { ContainmentService } from "../src/containment.ts";
import { Database, type SqlAdapter } from "../src/database.ts";
import { createReconcile } from "../src/index.ts";
import { createPrivacyHandler } from "../src/privacy.ts";
import { LabService } from "../src/service.ts";
import { codeVersionOf } from "../src/build-stamp.ts";
import { evidenceHash, type AdfNode } from "../src/evidence-comment.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import {
  SITE,
  PROJECT_ID,
  TASK_ISSUE_TYPE_ID,
  LINK_TYPE_ID,
  createWorld,
  type World,
} from "./setup-world.ts";

const OPTIONS = {
  fixture: "team-managed-workflow.json",
  projectId: PROJECT_ID,
  issueTypeId: TASK_ISSUE_TYPE_ID,
  projectShape: "standard" as const,
  linkShape: "standard" as const,
  releaseStatus: "Done",
  payloadShape: "string" as const,
};

async function configuredWorld(): Promise<World> {
  const world = createWorld({ ...OPTIONS });
  for (let attempt = 0; attempt < 12; attempt++) {
    const prepared = await world.invokeAdmin("prepareStorage");
    if (prepared.ok) break;
  }
  const bootstrap = await world.invokeAdmin("bootstrap");
  assert.equal(bootstrap.ok, true, bootstrap.error);
  const saved = await world.invokeAdmin("saveSettings", {
    settingsVersion: bootstrap.value!.settingsVersion,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  });
  assert.equal(saved.ok, true, saved.error);
  return world;
}

async function createSample(world: World): Promise<void> {
  let created = await world.invokeAdmin("createSample", {
    sample: "mass-v3",
    projectId: PROJECT_ID,
  });
  assert.equal(created.ok, true, created.error);
  while (created.value && created.value.done !== true) {
    const operation = created.value.operation;
    assert.equal(typeof operation, "string");
    created = await world.invokeAdmin("createSample", { operation });
    assert.equal(created.ok, true, created.error);
  }
}

function freshJobDatabase(
  adapter: SqlAdapter,
  invocationId: () => string,
  codeVersion?: () => string,
): Database {
  return new Database(adapter, undefined, {
    deferSchema: true,
    invocationId,
    fastSchema: true,
    ...(codeVersion === undefined ? {} : { codeVersion }),
  });
}

async function reconcileTick(
  world: World,
  tick: number,
  codeVersion?: () => string,
): Promise<{
  reply: { statusCode: number };
  statements: number;
}> {
  const invocationId = () => `sqlidle-reconcile-${tick}`;
  const db = freshJobDatabase(world.sql, invocationId, codeVersion);
  const storage = new Database(world.sql, undefined, { invocationId });
  const service = new LabService(db, world.appJira, SAMPLES["mass-v3"]);
  const containment = new ContainmentService(
    db,
    world.appJira,
    service,
    db.releaseGuardIntake(),
  );
  const reconcile = createReconcile({
    appContext: () =>
      ({ installation: { contexts: [{ cloudId: SITE }] } }) as never,
    db,
    prepareStorage: (feature) => storage.ensureSchema(feature),
    containment,
    jira: world.appJira,
    service,
    labPath: (projectKey) => `/jira/software/projects/${projectKey}/apps/a/e`,
  });
  world.sql.statements = 0;
  const reply = await reconcile({}, { cloudId: SITE });
  return { reply, statements: world.sql.statements };
}

async function privacyRun(
  world: World,
  tick: number,
): Promise<{
  result: { reported: number; erased: number };
  statements: number;
  reports: number;
}> {
  const invocationId = () => `sqlidle-privacy-${tick}`;
  const db = freshJobDatabase(world.sql, invocationId);
  const storage = new Database(world.sql, undefined, { invocationId });
  let reports = 0;
  const handler = createPrivacyHandler({
    database: db,
    jira: world.appJira,
    prepareStorage: () => storage.ensureSchema("privacy"),
    report: async () => {
      reports++;
      return { updates: [], cycleSeconds: 3600 };
    },
  });
  world.sql.statements = 0;
  const result = await handler(SITE);
  return { result, statements: world.sql.statements, reports };
}

test("scheduled reconcile idle tick uses five SQL statements after a first tick of eight", async (t) => {
  const world = await configuredWorld();
  try {
    const first = await reconcileTick(world, 1);
    assert.deepEqual(first.reply, { statusCode: 204 });
    assert.equal(
      first.statements,
      8,
      "the first tick also writes the sweep's verified-since mark",
    );
    const second = await reconcileTick(world, 2);
    assert.deepEqual(second.reply, { statusCode: 204 });
    assert.equal(
      second.statements,
      5,
      "an idle tick makes 3 reconcile statements and 2 sweep statements",
    );
    const third = await reconcileTick(world, 3);
    assert.deepEqual(third.reply, { statusCode: 204 });
    assert.equal(third.statements, 5);
    t.diagnostic(
      `idle reconcile SQL per tick ${second.statements} (before 11), first tick ${first.statements}; per day per install ${second.statements * 288} (before ${11 * 288})`,
    );
  } finally {
    world.close();
  }
});

test("scheduled reconcile tick with one open hold does full work once then at most ten SQL statements", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    const records = await world.db.listRecords(SITE);
    const lots = records.filter(
      (entry) => entry.record.kind === "lot" && entry.issueId,
    );
    const held: string[] = [];
    for (const lot of lots) {
      const state = await world.db.getContainment(SITE, lot.issueId!);
      if (state?.hold || state?.additionalHolds?.length) held.push(lot.issueId!);
    }
    assert.equal(held.length, 1, "the sample world holds one open lot");
    const first = await reconcileTick(world, 1);
    assert.deepEqual(first.reply, { statusCode: 204 });
    assert.ok(first.statements > 10, "the open hold tick does reconcile work");
    const second = await reconcileTick(world, 2);
    assert.deepEqual(second.reply, { statusCode: 204 });
    assert.ok(
      second.statements > 10,
      "the tick after a writing tick records the new state with full work",
    );
    const third = await reconcileTick(world, 3);
    assert.deepEqual(third.reply, { statusCode: 204 });
    assert.ok(
      third.statements <= 10,
      `unchanged open hold reconcile tick used ${third.statements} SQL statements, above 10`,
    );
    t.diagnostic(
      `one open hold reconcile SQL tick 1 ${first.statements} (before 141), settle tick ${second.statements}, steady tick ${third.statements} (before 135)`,
    );
  } finally {
    world.close();
  }
});

/** Adds tracked lots (containment rows with a Jira work item) that are outside any release status. */
async function addTrackedLots(world: World, count: number): Promise<string[]> {
  const records = await world.db.listRecords(SITE);
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.issueId,
  )!;
  const source = world.issues.get(lot.issueId!)!;
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    const id = String(90001 + index);
    world.issues.set(id, {
      ...source,
      id,
      key: `TRACKED-${index}`,
      fields: {
        ...structuredClone(source.fields),
        status: { id: "1", name: "To Do" },
        labels: [],
        issuelinks: [],
      },
      _comments: [],
      _props: new Map(),
    });
    await world.db.putContainment(SITE, {
      version: 1,
      lotId: `TRACKED-${index}`,
      lotIssueId: id,
    });
    ids.push(id);
  }
  return ids;
}

test("the release sweep's own cursor writes do not defeat the reconcile skip with 16 lots outside release", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    const ids = await addTrackedLots(world, 12);
    const cursor = async () =>
      (await world.db.getReleaseSweepRecord(SITE)).state.cursor;
    const statements: number[] = [];
    const cursors: string[] = [];
    for (let tick = 1; tick <= 8; tick++) {
      const run = await reconcileTick(world, tick);
      assert.deepEqual(run.reply, { statusCode: 204 });
      statements.push(run.statements);
      cursors.push(await cursor());
    }
    assert.ok(statements[0] > 10 && statements[1] > 10, "the first two ticks do full work");
    assert.ok(new Set(cursors.slice(2)).size > 1, "the sweep cursor keeps moving");
    for (const [index, count] of statements.slice(2).entries())
      assert.ok(
        count <= 10,
        `tick ${index + 3} with 16 lots outside release used ${count} SQL statements, above 10`,
      );
    // Only the sweep's own row is left out: a changed lot row still forces full work.
    await world.db.putContainment(SITE, {
      version: 1,
      lotId: "TRACKED-0-CHANGED",
      lotIssueId: ids[0],
    });
    const changed = await reconcileTick(world, 9);
    assert.ok(
      changed.statements > 10,
      `a changed lot row must run the full work; used ${changed.statements}`,
    );
    const settled = await reconcileTick(world, 10);
    assert.ok(settled.statements <= 10, `settled tick used ${settled.statements}`);
    t.diagnostic(
      `16 lots outside release reconcile SQL ticks ${statements.join(", ")}; changed lot row ${changed.statements}; settled ${settled.statements}`,
    );
  } finally {
    world.close();
  }
});

test("the release sweep flags a bypass during a run that skips the calibration work, with only a label and a comment", async (t) => {
  const world = await configuredWorld();
  const readRecord = Database.prototype.getReleaseSweepRecord;
  try {
    await createSample(world);
    for (let tick = 1; tick <= 3; tick++) await reconcileTick(world, tick);
    const records = await world.db.listRecords(SITE);
    const lot = records.find(
      (entry) => entry.record.kind === "lot" && entry.issueId,
    )!;
    const issue = world.issues.get(lot.issueId!)!;
    // The bypass lands after the skip decision, so only the sweep can see it.
    Database.prototype.getReleaseSweepRecord = async function (
      this: Database,
      site: string,
    ) {
      issue.fields.status = { id: "3", name: "Done" };
      return readRecord.call(this, site);
    };
    const calls = world.calls.length;
    const comments = issue._comments.length;
    const run = await reconcileTick(world, 4);
    assert.deepEqual(run.reply, { statusCode: 204 });
    assert.ok(
      run.statements <= 12,
      `the calibration work was not skipped; used ${run.statements} SQL statements`,
    );
    assert.equal(issue.fields.labels.includes("asfound-release-review"), true);
    assert.equal(issue._comments.length, comments + 1);
    assert.equal(issue.fields.status.name, "Done", "the sweep never moves a lot");
    const writes = world.calls
      .slice(calls)
      .filter((call) => call.method !== "GET" && !call.path.startsWith("/rest/api/3/search"))
      .map((call) => `${call.method} ${call.path.split("?")[0]}`);
    assert.deepEqual(writes, [
      `POST /rest/api/3/issue/${issue.id}/comment`,
      `PUT /rest/api/3/issue/${issue.id}`,
    ]);
    t.diagnostic(`bypass flagged during a skipped run, reconcile SQL ${run.statements}`);
  } finally {
    Database.prototype.getReleaseSweepRecord = readRecord;
    world.close();
  }
});

test("an open hold reconcile redoes work after a Jira only change and then settles", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    assert.ok((await reconcileTick(world, 1)).statements > 10);
    assert.ok((await reconcileTick(world, 2)).statements > 10);
    assert.ok((await reconcileTick(world, 3)).statements <= 10);
    const records = await world.db.listRecords(SITE);
    const failure = records.find(
      (entry) =>
        entry.record.kind === "calibration" && entry.record.data.result === "fail",
    );
    assert.ok(failure?.issueId);
    const issue = world.issues.get(failure.issueId)!;
    const record = structuredClone(issue._props.get("asfound")) as {
      data: { asFound: number };
    };
    record.data.asFound += 1;
    issue._props.set("asfound", record);
    const changed = await reconcileTick(world, 4);
    assert.deepEqual(changed.reply, { statusCode: 204 });
    assert.ok(
      changed.statements > 10,
      `a Jira only change must run the full work; used ${changed.statements}`,
    );
    assert.ok((await reconcileTick(world, 5)).statements > 10);
    const settled = await reconcileTick(world, 6);
    assert.deepEqual(settled.reply, { statusCode: 204 });
    assert.ok(
      settled.statements <= 10,
      `settled open hold reconcile tick used ${settled.statements} SQL statements, above 10`,
    );
    t.diagnostic(
      `Jira only change reconcile SQL ${changed.statements}; settled tick ${settled.statements}`,
    );
  } finally {
    world.close();
  }
});

test("an open hold reconcile redoes work after a settings change and then settles", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    assert.ok((await reconcileTick(world, 1)).statements > 10);
    assert.ok((await reconcileTick(world, 2)).statements > 10);
    assert.ok((await reconcileTick(world, 3)).statements <= 10);
    const settings = (await world.db.getSettings(SITE))!;
    await world.db.saveSettings(SITE, {
      ...settings,
      policy: settings.policy === "step" ? "linear" : "step",
    });
    const changed = await reconcileTick(world, 4);
    assert.deepEqual(changed.reply, { statusCode: 204 });
    assert.ok(
      changed.statements > 10,
      `a settings change must run the full work; used ${changed.statements}`,
    );
    assert.ok((await reconcileTick(world, 5)).statements > 10);
    const settled = await reconcileTick(world, 6);
    assert.deepEqual(settled.reply, { statusCode: 204 });
    assert.ok(
      settled.statements <= 10,
      `settled open hold reconcile tick used ${settled.statements} SQL statements, above 10`,
    );
    t.diagnostic(
      `settings change reconcile SQL ${changed.statements}; settled tick ${settled.statements}`,
    );
  } finally {
    world.close();
  }
});

test("an open hold reconcile reruns after a code version change and then settles", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    assert.ok((await reconcileTick(world, 1)).statements > 10);
    assert.ok((await reconcileTick(world, 2)).statements > 10);
    assert.ok((await reconcileTick(world, 3)).statements <= 10);
    const firstBuild = () => codeVersionOf("2.4.1", "a".repeat(64));
    const nextBuild = () => codeVersionOf("2.4.1", "b".repeat(64));
    const changed = await reconcileTick(world, 4, firstBuild);
    assert.deepEqual(changed.reply, { statusCode: 204 });
    assert.ok(
      changed.statements > 10,
      `a new deploy must run the full work; used ${changed.statements}`,
    );
    const settled = await reconcileTick(world, 5, firstBuild);
    assert.deepEqual(settled.reply, { statusCode: 204 });
    assert.ok(
      settled.statements <= 10,
      `settled open hold reconcile tick used ${settled.statements} SQL statements, above 10`,
    );
    const rebuilt = await reconcileTick(world, 6, nextBuild);
    assert.deepEqual(rebuilt.reply, { statusCode: 204 });
    assert.ok(
      rebuilt.statements > 10,
      `a new build stamp with the same app version must run the full work; used ${rebuilt.statements}`,
    );
    const resettled = await reconcileTick(world, 7, nextBuild);
    assert.deepEqual(resettled.reply, { statusCode: 204 });
    assert.ok(
      resettled.statements <= 10,
      `settled open hold reconcile tick used ${resettled.statements} SQL statements, above 10`,
    );
    t.diagnostic(
      `code version change reconcile SQL ${changed.statements}; settled tick ${settled.statements}; rebuilt ${rebuilt.statements}; resettled ${resettled.statements}`,
    );
  } finally {
    world.close();
  }
});

test("an open hold reconcile picks up a calibration mapped before the first probe", async (t) => {
  const world = await configuredWorld();
  const originalProbe = Database.prototype.reconcileProbe;
  try {
    await createSample(world);
    const records = await world.db.listRecords(SITE);
    const failure = records.find(
      (entry) =>
        entry.record.kind === "calibration" && entry.record.data.result === "fail",
    );
    assert.ok(failure?.issueId);
    const issueId = failure.issueId;
    const recordId = failure.record.data.id;
    const issue = world.issues.get(issueId)!;
    world.sql.db
      .prepare(
        "UPDATE asfound_records SET issue_id = NULL WHERE site_id = ? AND record_kind = 'calibration' AND record_id = ?",
      )
      .run(SITE, recordId);
    let restored = 0;
    Database.prototype.reconcileProbe = async function (
      this: Database,
      site: string,
    ) {
      if (!restored) {
        restored = 1;
        world.sql.db
          .prepare(
            "UPDATE asfound_records SET issue_id = ? WHERE site_id = ? AND record_kind = 'calibration' AND record_id = ?",
          )
          .run(issueId, SITE, recordId);
      }
      return originalProbe.call(this, site);
    };
    const first = await reconcileTick(world, 1);
    const second = await reconcileTick(world, 2);
    const third = await reconcileTick(world, 3);
    assert.deepEqual(first.reply, { statusCode: 204 });
    assert.deepEqual(second.reply, { statusCode: 204 });
    assert.deepEqual(third.reply, { statusCode: 204 });
    assert.equal(restored, 1, "the first probe restored the calibration mapping");
    assert.ok(
      issue._props.get("asfound-lookback"),
      `the calibration mapped after listing published evidence; ticks used ${first.statements}, ${second.statements} and ${third.statements} SQL statements`,
    );
    t.diagnostic(
      `late mapping reconcile SQL ${first.statements}; ${second.statements}; ${third.statements}`,
    );
  } finally {
    Database.prototype.reconcileProbe = originalProbe;
    world.close();
  }
});

test("an open hold reconcile reruns when a Jira change lands mid tick", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    const records = await world.db.listRecords(SITE);
    const failure = records.find(
      (entry) =>
        entry.record.kind === "calibration" && entry.record.data.result === "fail",
    );
    assert.ok(failure?.issueId);
    const issueId = failure.issueId;
    const issue = world.issues.get(issueId)!;
    const lookbackHash = () =>
      (issue._props.get("asfound-lookback") as { hash?: string } | undefined)?.hash;
    const sampleLeaseHeld = () =>
      Boolean(
        world.sql.db
          .prepare(
            "SELECT 1 AS held FROM asfound_leases WHERE site_id = ? AND lease_name = 'sample' AND expires_at > UNIX_TIMESTAMP()",
          )
          .get(SITE),
      );
    const originalIssue = world.appJira.issue.bind(world.appJira);
    let armed = false;
    let leasedReads = 0;
    let flipped = 0;
    world.appJira.issue = async (id: string) => {
      const loaded = await originalIssue(id);
      if (armed && id === issueId && sampleLeaseHeld()) {
        leasedReads += 1;
        // The second read under the lease is the notebook load that feeds the
        // report. Flip the issue after it, before the run finishes.
        if (leasedReads === 2) {
          armed = false;
          const record = structuredClone(issue._props.get("asfound")) as {
            data: { asFound: number };
          };
          record.data.asFound += 1;
          issue._props.set("asfound", record);
          flipped++;
        }
      }
      return loaded;
    };
    try {
      armed = true;
      const raced = await reconcileTick(world, 1);
      assert.deepEqual(raced.reply, { statusCode: 204 });
      assert.ok(raced.statements > 10, "the raced tick does reconcile work");
      assert.equal(flipped, 1, "the change landed while the reconcile run read the issue");
      const afterRace = lookbackHash();
      assert.ok(afterRace, "the failed calibration has a published evidence hash");
      const next = await reconcileTick(world, 2);
      assert.deepEqual(next.reply, { statusCode: 204 });
      assert.ok(
        next.statements > 10,
        `a change that landed mid tick must not be skipped; used ${next.statements} SQL statements`,
      );
      const afterNext = lookbackHash();
      assert.ok(
        afterNext && afterNext !== afterRace,
        "the next tick publishes the new evidence hash",
      );
      assert.ok(
        issue._comments.some(
          (comment) => evidenceHash(comment.body as AdfNode) === afterNext,
        ),
        "an evidence comment carries the new hash",
      );
      t.diagnostic(
        `mid tick change reconcile SQL ${raced.statements}; next tick ${next.statements}`,
      );
    } finally {
      Reflect.deleteProperty(world.appJira, "issue");
    }
  } finally {
    world.close();
  }
});

test("a reconcile tick stays under the 4 MiB SQL response limit with a long run history", async (t) => {
  const world = await configuredWorld();
  const execute = world.sql.execute.bind(world.sql);
  try {
    await createSample(world);
    assert.deepEqual((await reconcileTick(world, 1)).reply, { statusCode: 204 });
    const [run] = world.sql.db
      .prepare("SELECT issue_id, report_json FROM asfound_runs WHERE site_id = ?")
      .all(SITE) as { issue_id: string; report_json: string }[];
    const insert = world.sql.db.prepare(
      "INSERT INTO asfound_runs (site_id, issue_id, run_hash, report_json, posting_state) VALUES (?, ?, ?, ?, 'unposted')",
    );
    for (let index = 0; index < 60; index++)
      insert.run(SITE, run.issue_id, index.toString(16).padStart(64, "0"), run.report_json);
    let largest = 0;
    world.sql.execute = async (statement, parameters) => {
      const result = await execute(statement, parameters);
      largest = Math.max(largest, Buffer.byteLength(JSON.stringify(result.rows) ?? ""));
      return result;
    };
    assert.deepEqual((await reconcileTick(world, 2)).reply, { statusCode: 204 });
    assert.ok(
      largest < 4 * 1024 * 1024,
      `one reconcile statement returned ${largest} bytes, above 4 MiB`,
    );
    t.diagnostic(`largest reconcile SQL response ${largest} bytes with 61 runs`);
  } finally {
    world.close();
  }
});

test("a failed reconcile probe falls back to a full tick and publishes evidence", async (t) => {
  const world = await configuredWorld();
  const originalProbe = Database.prototype.reconcileProbe;
  try {
    await createSample(world);
    const records = await world.db.listRecords(SITE);
    const failure = records.find(
      (entry) =>
        entry.record.kind === "calibration" && entry.record.data.result === "fail",
    );
    assert.ok(failure?.issueId);
    const issue = world.issues.get(failure.issueId)!;
    Database.prototype.reconcileProbe = async () => {
      throw new Error("probe failed");
    };
    const tick = await reconcileTick(world, 1);
    assert.deepEqual(tick.reply, { statusCode: 204 });
    assert.ok(
      issue._props.get("asfound-lookback"),
      "the rejected probe must fall back to a full tick and publish evidence",
    );
    t.diagnostic(`rejected probe reconcile SQL ${tick.statements}`);
  } finally {
    Database.prototype.reconcileProbe = originalProbe;
    world.close();
  }
});

test("hourly privacy run uses at most four SQL statements when there is nothing to report", async (t) => {
  const world = await configuredWorld();
  try {
    const first = await privacyRun(world, 1);
    assert.deepEqual(first.result, { reported: 0, erased: 0 });
    assert.equal(first.reports, 0);
    assert.ok(
      first.statements <= 4,
      `idle privacy run used ${first.statements} SQL statements, above 4`,
    );
    t.diagnostic(
      `idle privacy SQL per run ${first.statements} (before 17); per day per install ${first.statements * 24} (before ${17 * 24})`,
    );
  } finally {
    world.close();
  }
});

test("hourly privacy run settles to four SQL statements after cleanup completes", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    const cleanup = await privacyRun(world, 1);
    assert.deepEqual(cleanup.result, { reported: 0, erased: 0 });
    const idle = await privacyRun(world, 2);
    assert.deepEqual(idle.result, { reported: 0, erased: 0 });
    assert.equal(idle.reports, 0);
    assert.ok(
      idle.statements <= 4,
      `steady privacy run used ${idle.statements} SQL statements, above 4`,
    );
    t.diagnostic(
      `steady privacy SQL per run ${idle.statements} (before 22); cleanup run ${cleanup.statements} (before 94)`,
    );
  } finally {
    world.close();
  }
});

test("an imported case review issue outside the cleanup ledger makes the privacy handler run cleanup", async () => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    const cleanup = await privacyRun(world, 1);
    assert.deepEqual(cleanup.result, { reported: 0, erased: 0 });
    const idle = await privacyRun(world, 2);
    assert.deepEqual(idle.result, { reported: 0, erased: 0 });
    assert.equal(idle.reports, 0);
    world.sql.db.prepare(
      `INSERT INTO asfound_imported_cases
       (site_id, project_id, case_key, case_id, title, policy, source_digest, revision, case_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      SITE,
      PROJECT_ID,
      "case-key-1",
      "case-1",
      "Imported case",
      "step",
      "a".repeat(64),
      "rev-1",
      JSON.stringify({
        document: { id: "case-1" },
        reviews: [
          {
            issueId: "999001",
            label: "asfound-case-review-00000000-0000-0000-0000-000000000099",
          },
        ],
      }),
    );
    let failure: unknown;
    let statements = 0;
    try {
      await privacyRun(world, 3);
    } catch (error: unknown) {
      failure = error;
      statements = world.sql.statements;
    }
    assert.ok(failure, "the imported case review issue made the handler attempt cleanup");
    assert.ok(
      statements > idle.statements,
      `the cleanup run used ${statements} SQL statements, not more than the idle ${idle.statements}`,
    );
    assert.ok(
      world.calls.some((call) => call.path.includes("/rest/api/3/issue/999001")),
      "the cleanup run read the review issue from Jira",
    );
  } finally {
    world.close();
  }
});
