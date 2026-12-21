import assert from "node:assert/strict";
import { test } from "node:test";
import { ContainmentService } from "../src/containment.ts";
import { Database, type SqlAdapter } from "../src/database.ts";
import { createReconcile } from "../src/index.ts";
import { createPrivacyHandler } from "../src/privacy.ts";
import { LabService } from "../src/service.ts";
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
): Database {
  return new Database(adapter, undefined, {
    deferSchema: true,
    invocationId,
    fastSchema: true,
  });
}

async function reconcileTick(
  world: World,
  tick: number,
): Promise<{
  reply: { statusCode: number };
  statements: number;
}> {
  const invocationId = () => `sqlidle-reconcile-${tick}`;
  const db = freshJobDatabase(world.sql, invocationId);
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

test("scheduled reconcile idle tick uses at most three SQL statements", async (t) => {
  const world = await configuredWorld();
  try {
    const first = await reconcileTick(world, 1);
    assert.deepEqual(first.reply, { statusCode: 204 });
    assert.ok(
      first.statements <= 3,
      `idle reconcile tick used ${first.statements} SQL statements, above 3`,
    );
    const second = await reconcileTick(world, 2);
    assert.deepEqual(second.reply, { statusCode: 204 });
    assert.ok(
      second.statements <= 3,
      `second idle reconcile tick used ${second.statements} SQL statements, above 3`,
    );
    t.diagnostic(
      `idle reconcile SQL per tick ${first.statements} (before 11); per day per install ${first.statements * 288} (before ${11 * 288})`,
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
      second.statements <= 10,
      `unchanged open hold reconcile tick used ${second.statements} SQL statements, above 10`,
    );
    t.diagnostic(
      `one open hold reconcile SQL tick 1 ${first.statements} (before 141), steady tick ${second.statements} (before 135)`,
    );
  } finally {
    world.close();
  }
});

test("an open hold reconcile redoes work after a Jira only change and then settles", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    assert.ok((await reconcileTick(world, 1)).statements > 10);
    assert.ok((await reconcileTick(world, 2)).statements <= 10);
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
    const changed = await reconcileTick(world, 3);
    assert.deepEqual(changed.reply, { statusCode: 204 });
    assert.ok(
      changed.statements > 10,
      `a Jira only change must run the full work; used ${changed.statements}`,
    );
    const settled = await reconcileTick(world, 4);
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
    assert.ok((await reconcileTick(world, 2)).statements <= 10);
    const settings = (await world.db.getSettings(SITE))!;
    await world.db.saveSettings(SITE, {
      ...settings,
      policy: settings.policy === "step" ? "linear" : "step",
    });
    const changed = await reconcileTick(world, 3);
    assert.deepEqual(changed.reply, { statusCode: 204 });
    assert.ok(
      changed.statements > 10,
      `a settings change must run the full work; used ${changed.statements}`,
    );
    const settled = await reconcileTick(world, 4);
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

test("hourly privacy run uses at most two SQL statements when there is nothing to report", async (t) => {
  const world = await configuredWorld();
  try {
    const first = await privacyRun(world, 1);
    assert.deepEqual(first.result, { reported: 0, erased: 0 });
    assert.equal(first.reports, 0);
    assert.ok(
      first.statements <= 2,
      `idle privacy run used ${first.statements} SQL statements, above 2`,
    );
    t.diagnostic(
      `idle privacy SQL per run ${first.statements} (before 17); per day per install ${first.statements * 24} (before ${17 * 24})`,
    );
  } finally {
    world.close();
  }
});

test("hourly privacy run settles to two SQL statements after cleanup completes", async (t) => {
  const world = await configuredWorld();
  try {
    await createSample(world);
    const cleanup = await privacyRun(world, 1);
    assert.deepEqual(cleanup.result, { reported: 0, erased: 0 });
    const idle = await privacyRun(world, 2);
    assert.deepEqual(idle.result, { reported: 0, erased: 0 });
    assert.equal(idle.reports, 0);
    assert.ok(
      idle.statements <= 2,
      `steady privacy run used ${idle.statements} SQL statements, above 2`,
    );
    t.diagnostic(
      `steady privacy SQL per run ${idle.statements} (before 22); cleanup run ${cleanup.statements} (before 94)`,
    );
  } finally {
    world.close();
  }
});
