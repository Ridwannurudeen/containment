import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { TaskState, type Task, type ListTasksRequest } from "@a2a-js/sdk";
import { ForgeUser } from "../src/fit.js";
import { ServerCallContext } from "@a2a-js/sdk/server";
import {
  DurableTaskStore,
  taskActor,
  taskNamespace,
  type Continuation,
} from "../src/task-store.js";

const PRINCIPAL = "557058:owner";
const ACTOR = taskActor({ user: owner(PRINCIPAL) });
function owner(principal: string) {
  return new ForgeUser({ principal }, undefined, undefined);
}
const context = (
  namespace = "app:installation:site",
  tenant = "site",
  principal = PRINCIPAL,
) =>
  new ServerCallContext({
    tenant,
    user: owner(principal),
    state: new Map([["namespace", namespace]]),
  });
const namespaceFor = (context: ServerCallContext) =>
  context.state.get("namespace") as string;
const task = (state = TaskState.TASK_STATE_INPUT_REQUIRED): Task => ({
  id: randomUUID(),
  contextId: randomUUID(),
  status: { state, timestamp: "2026-12-02T10:00:00.000Z", message: undefined },
  history: [],
  artifacts: [],
  metadata: undefined,
});
const params = (
  overrides: Partial<ListTasksRequest> = {},
): ListTasksRequest => ({
  tenant: "",
  contextId: "",
  status: TaskState.TASK_STATE_UNSPECIFIED,
  pageToken: "",
  statusTimestampAfter: undefined,
  ...overrides,
});
function fileFor(t: TestContext): string {
  const dir = mkdtempSync(join(process.cwd(), ".task-store-test-"));
  const file = join(dir, "state.db");
  t.after(() => {
    rmSync(file, { force: true });
    rmdirSync(dir);
  });
  return file;
}
const continuation = (contextId: string): Continuation => ({
  contextId,
  phase: "confirm",
  requestedAt: "2026-12-02T10:00:00.000Z",
  cloudId: "cloud-site",
  issueKey: "CAL-42",
});

test("an unacknowledged continuation never routes a context reply to a missing task", async (t) => {
  const file = fileFor(t);
  const saved = task();
  let store = new DurableTaskStore(file, namespaceFor);
  store.saveContinuation(
    namespaceFor(context()),
    saved.id,
    continuation(saved.contextId),
  ACTOR,
  );
  store.close();
  store = new DurableTaskStore(file, namespaceFor);
  try {
    assert.equal(
      store.findActive(namespaceFor(context()), saved.contextId, ACTOR),
      undefined,
    );
    await store.save(saved, context());
    assert.equal(
      store.findActive(namespaceFor(context()), saved.contextId, ACTOR)?.taskId,
      saved.id,
    );
  } finally {
    store.close();
  }
});

test("durable task storage restores paused state but keeps text, metadata and artifacts only in memory", async (t) => {
  const file = fileFor(t);
  let store = new DurableTaskStore(file, namespaceFor);
  const saved = task();
  saved.metadata = {
    accountId: "private-account-sentinel",
    text: "private-text-sentinel",
  };
  saved.history.push({
    messageId: randomUUID(),
    contextId: saved.contextId,
    taskId: saved.id,
    role: 1,
    parts: [
      {
        content: { $case: "text", value: "private-history-sentinel" },
        filename: "",
        mediaType: "",
        metadata: undefined,
      },
    ],
    metadata: undefined,
    referenceTaskIds: [],
    extensions: [],
  });
  saved.status!.message = structuredClone(saved.history[0]);
  saved.artifacts = [
    {
      artifactId: randomUUID(),
      name: "private-artifact-sentinel",
      description: "",
      parts: structuredClone(saved.history[0].parts),
      metadata: undefined,
      extensions: [],
    },
  ];
  await store.save(saved, context());
  assert.deepEqual(await store.load(saved.id, context()), saved);
  assert.equal(
    (await store.list(params({ historyLength: 0 }), context())).tasks[0].history
      .length,
    0,
  );
  assert.equal(
    (await store.list(params(), context())).tasks[0].artifacts.length,
    0,
  );
  assert.deepEqual(
    (
      await store.list(
        params({ includeArtifacts: true, historyLength: 1 }),
        context(),
      )
    ).tasks[0].artifacts,
    saved.artifacts,
  );
  store.saveContinuation(
    namespaceFor(context()),
    saved.id,
    continuation(saved.contextId),
  ACTOR,
  );
  store.close();
  const bytes = readFileSync(file).toString("utf8");
  for (const value of [
    "private-account-sentinel",
    "private-text-sentinel",
    "private-history-sentinel",
    "app:installation:site",
    "private-artifact-sentinel",
  ])
    assert.equal(bytes.includes(value), false, value);
  store = new DurableTaskStore(file, namespaceFor);
  try {
    assert.deepEqual(await store.load(saved.id, context()), {
      ...saved,
      history: [],
      artifacts: [],
      metadata: undefined,
      status: { ...saved.status!, message: undefined },
    });
    assert.deepEqual(
      store.loadContinuation(namespaceFor(context()), saved.id, ACTOR),
      continuation(saved.contextId),
    ACTOR,
    );
    assert.equal(
      store.findActive(namespaceFor(context()), saved.contextId, ACTOR)?.taskId,
      saved.id,
    );
  } finally {
    store.close();
  }
});

test("task load, lists, hashes and continuations isolate app installations and tenants", async (t) => {
  const store = new DurableTaskStore(fileFor(t), namespaceFor);
  try {
    const saved = task();
    await store.save(saved, context());
    store.saveContinuation(
      namespaceFor(context()),
      saved.id,
      continuation(saved.contextId),
    ACTOR,
    );
    store.saveHash(namespaceFor(context()), "CAL-42", "a".repeat(64));
    for (const other of [
      context("twin:installation:site"),
      context("app:other:site"),
      context("app:installation:site", "other-site"),
    ]) {
      assert.equal(await store.load(saved.id, other), undefined);
      assert.equal((await store.list(params(), other)).totalSize, 0);
    }
    assert.equal(store.loadContinuation("other", saved.id, ACTOR), undefined);
    assert.equal(store.findActive("other", saved.contextId, ACTOR), undefined);
    assert.equal(store.hasHash("other", "CAL-42", "a".repeat(64)), false);
    assert.equal(
      store.hasHash(namespaceFor(context()), "CAL-42", "a".repeat(64)),
      true,
    );
  } finally {
    store.close();
  }
});

test("list filters and paginates durable tasks and applies history and artifact options", async (t) => {
  const file = fileFor(t);
  let store = new DurableTaskStore(file, namespaceFor);
  const first = task();
  const second = task(TaskState.TASK_STATE_COMPLETED);
  second.contextId = first.contextId;
  second.status!.timestamp = "2026-12-02T11:00:00.000Z";
  await store.save(first, context());
  await store.save(second, context());
  store.close();
  store = new DurableTaskStore(file, namespaceFor);
  try {
    const page = await store.list(params({ pageSize: 1 }), context());
    assert.equal(page.totalSize, 2);
    assert.equal(page.tasks[0].id, second.id);
    assert.ok(page.nextPageToken);
    const next = await store.list(
      params({ pageSize: 1, pageToken: page.nextPageToken }),
      context(),
    );
    assert.equal(next.tasks[0].id, first.id);
    assert.equal(next.nextPageToken, "");
    assert.equal(
      (
        await store.list(
          params({ status: TaskState.TASK_STATE_COMPLETED }),
          context(),
        )
      ).totalSize,
      1,
    );
    assert.equal(
      (await store.list(params({ contextId: randomUUID() }), context()))
        .totalSize,
      0,
    );
    assert.equal(
      (
        await store.list(
          params({ statusTimestampAfter: second.status!.timestamp }),
          context(),
        )
      ).totalSize,
      1,
    );
    await assert.rejects(
      store.list(params({ pageToken: "bad-token" }), context()),
      /page token/,
    );
    await assert.rejects(
      store.list(params({ pageSize: 101 }), context()),
      /page size/,
    );
    assert.equal(
      store.findActive(namespaceFor(context()), first.contextId, ACTOR),
      undefined,
    );
  } finally {
    store.close();
  }
});

test("continuations use a runtime whitelist and completed tasks clear continuation state", async (t) => {
  const file = fileFor(t);
  const store = new DurableTaskStore(file, namespaceFor);
  try {
    const saved = task();
    await store.save(saved, context());
    store.saveContinuation(namespaceFor(context()), saved.id, {
      ...continuation(saved.contextId),
      text: "private-extra-sentinel",
    } as Continuation, ACTOR);
    assert.equal(
      readFileSync(file).includes(Buffer.from("private-extra-sentinel")),
      false,
    );
    assert.throws(
      () =>
        store.saveContinuation("scope", saved.id, {
          ...continuation(saved.contextId),
          issueKey: "free text",
        }, ACTOR),
      /issue key/,
    );
    assert.throws(
      () =>
        store.saveContinuation("scope", saved.id, {
          ...continuation(saved.contextId),
          phase: "free text",
        } as unknown as Continuation, ACTOR),
      /phase/,
    );
    await assert.rejects(
      store.save(
        { ...saved, contextId: "private-account-sentinel" },
        context(),
      ),
      /UUID/,
    );
    saved.status!.state = TaskState.TASK_STATE_COMPLETED;
    await store.save(saved, context());
    assert.equal(
      store.loadContinuation(namespaceFor(context()), saved.id, ACTOR),
      undefined,
    );
    assert.equal(
      store.findActive(namespaceFor(context()), saved.contextId, ACTOR),
      undefined,
    );
    const db = new DatabaseSync(file);
    assert.deepEqual(
      db
        .prepare("PRAGMA table_info(tasks)")
        .all()
        .map((row) => row.name),
      [
        "namespace_hash",
        "tenant_hash",
        "id",
        "context_id",
        "state",
        "status_at",
        "updated_at",
        "actor_hash",
      ],
    );
    db.close();
  } finally {
    store.close();
  }
});

test("notebook revision pins replace earlier hashes and invalidation survives restart", (t) => {
  const file = fileFor(t);
  let store = new DurableTaskStore(file, namespaceFor);
  const first = "a".repeat(64);
  const second = "b".repeat(64);
  assert.equal(
    store.getNotebookRevision("scope", "private-project-sentinel"),
    null,
  );
  store.setNotebookRevision("scope", "private-project-sentinel", first);
  store.setNotebookRevision("scope", "private-project-sentinel", second);
  assert.equal(
    store.getNotebookRevision("scope", "private-project-sentinel"),
    second,
  );
  assert.equal(
    store.getNotebookRevision("other", "private-project-sentinel"),
    null,
  );
  assert.equal(
    store.hasHash("scope", "notebook:private-project-sentinel", first),
    false,
  );
  store.close();
  store = new DurableTaskStore(file, namespaceFor);
  try {
    assert.equal(
      store.getNotebookRevision("scope", "private-project-sentinel"),
      second,
    );
    store.setNotebookRevision("scope", "private-project-sentinel", null);
    assert.equal(
      store.getNotebookRevision("scope", "private-project-sentinel"),
      null,
    );
    assert.throws(
      () => store.setNotebookRevision("scope", "project", "free-text"),
      /hash/,
    );
    assert.equal(
      readFileSync(file).includes(Buffer.from("private-project-sentinel")),
      false,
    );
  } finally {
    store.close();
  }
});

test("saved notebook onsets persist only for the current installation, project and revision", (t) => {
  const file = fileFor(t);
  const first = "a".repeat(64);
  const second = "b".repeat(64);
  const initial = [{
    calibrationId: "CAL-1",
    onset: {
      date: "2026-07-14T09:00:00.000Z",
      issueId: "10042",
      issueKey: "LAB-42",
      proposedBy: "fictional-proposer",
      approvedBy: "first-approval-sentinel",
    },
  }];
  const updated = [{
    ...initial[0],
    onset: { ...initial[0].onset, approvedBy: "current-approval-sentinel" },
  }];
  const before = new DurableTaskStore(file, namespaceFor);
  try {
    before.setNotebookRevision("scope", "10", first, "7", initial);
    before.setNotebookRevision("other", "10", second, "7", initial);
    before.setNotebookRevision("scope", "11", first, "8", initial);
    before.setNotebookRevision("scope", "10", first, "7");
  } finally {
    before.close();
  }
  const store = new DurableTaskStore(file, namespaceFor);
  try {
    assert.deepEqual(store.getNotebookOnsets("scope", "10", first), initial);
    assert.deepEqual(store.getNotebookOnsets("other", "10", first), []);
    assert.deepEqual(store.getNotebookOnsets("scope", "10", second), []);
    store.setNotebookRevision("scope", "10", second, "7", updated);
    assert.deepEqual(store.getNotebookOnsets("scope", "10", first), []);
    assert.deepEqual(store.getNotebookOnsets("scope", "10", second), updated);
    assert.throws(
      () => store.setNotebookRevision("scope", "10", null, "7", updated),
      /onset/i,
    );
    assert.deepEqual(store.getNotebookOnsets("scope", "10", second), updated);

    store.setNotebookRevision("scope", "10", null, "7");
    assert.deepEqual(store.getNotebookOnsets("scope", "10", second), []);
    assert.deepEqual(store.getNotebookOnsets("scope", "11", first), initial);
    store.purgeNamespace("scope");
    assert.deepEqual(store.getNotebookOnsets("scope", "11", first), []);
    assert.deepEqual(store.getNotebookOnsets("other", "10", second), initial);
    store.purgeNamespace("other");
  } finally {
    store.close();
  }
  const bytes = readFileSync(file);
  assert.ok(!bytes.includes(Buffer.from("first-approval-sentinel")));
  assert.ok(!bytes.includes(Buffer.from("current-approval-sentinel")));
});

test("verified namespace includes app, installation, cloud and environment and rejects mismatched tenants", () => {
  const caller = new ForgeUser(
    {
      app: { id: "app", installationId: "install", environment: { id: "env" } },
      context: { cloudId: "site" },
    },
    undefined,
    undefined,
  );
  const ctx = new ServerCallContext({ user: caller, tenant: "site" });
  assert.equal(
    taskNamespace(ctx),
    JSON.stringify(["app", "install", "site", "env"]),
  );
  assert.throws(
    () =>
      taskNamespace(new ServerCallContext({ user: caller, tenant: "other" })),
    /tenant/,
  );
  assert.throws(() => taskNamespace(new ServerCallContext()), /Verified/);
  const otherApp = new ForgeUser(
    { ...caller.fit, app: { ...caller.fit.app, id: "twin" } },
    undefined,
    undefined,
  );
  assert.notEqual(
    taskNamespace(new ServerCallContext({ user: otherApp, tenant: "site" })),
    taskNamespace(ctx),
  );
});

test("terminal task state and continuation removal commit together", async (t) => {
  const file = fileFor(t);
  const store = new DurableTaskStore(file, namespaceFor);
  try {
    const saved = task();
    await store.save(saved, context());
    store.saveContinuation(
      namespaceFor(context()),
      saved.id,
      continuation(saved.contextId),
    ACTOR,
    );
    const db = new DatabaseSync(file);
    db.exec(
      "CREATE TRIGGER refuse_cleanup BEFORE DELETE ON continuations BEGIN SELECT RAISE(ABORT, 'cleanup interrupted'); END;",
    );
    db.close();
    saved.status!.state = TaskState.TASK_STATE_COMPLETED;
    await assert.rejects(store.save(saved, context()), /cleanup interrupted/);
    assert.equal(
      (await store.load(saved.id, context()))?.status?.state,
      TaskState.TASK_STATE_INPUT_REQUIRED,
    );
    store.close();
    const restarted = new DurableTaskStore(file, namespaceFor);
    try {
      assert.equal(
        (await restarted.load(saved.id, context()))?.status?.state,
        TaskState.TASK_STATE_INPUT_REQUIRED,
      );
      assert.ok(restarted.findActive(namespaceFor(context()), saved.contextId, ACTOR));
    } finally {
      restarted.close();
    }
  } catch (error) {
    store.close();
    throw error;
  }
});

test("notebook anchor is stored with the pin, survives restart and holds only a numeric id", (t) => {
  const file = fileFor(t);
  let store = new DurableTaskStore(file, namespaceFor);
  const revision = "c".repeat(64);
  assert.equal(
    store.getNotebookAnchor("scope", "private-project-sentinel"),
    null,
  );
  store.setNotebookRevision(
    "scope",
    "private-project-sentinel",
    revision,
    "10042",
  );
  assert.equal(
    store.getNotebookAnchor("scope", "private-project-sentinel"),
    "10042",
  );
  assert.equal(
    store.getNotebookAnchor("other", "private-project-sentinel"),
    null,
  );
  store.setNotebookRevision("scope", "private-project-sentinel", null, "10042");
  assert.equal(
    store.getNotebookRevision("scope", "private-project-sentinel"),
    null,
  );
  assert.equal(
    store.getNotebookAnchor("scope", "private-project-sentinel"),
    "10042",
    "revocation keeps the anchor",
  );
  store.close();
  store = new DurableTaskStore(file, namespaceFor);
  try {
    assert.equal(
      store.getNotebookAnchor("scope", "private-project-sentinel"),
      "10042",
    );
    store.setNotebookRevision(
      "scope",
      "private-project-sentinel",
      revision,
      null,
    );
    assert.equal(
      store.getNotebookAnchor("scope", "private-project-sentinel"),
      null,
    );
    for (const bad of ["abc", "1 or 1", "", "1".repeat(21), "-1"])
      assert.throws(
        () => store.setNotebookRevision("scope", "project", revision, bad),
        /anchor/,
        bad,
      );
    assert.equal(
      readFileSync(file).includes(Buffer.from("private-project-sentinel")),
      false,
    );
  } finally {
    store.close();
  }
});

test("evidence receipt inventories survive restart and isolate issue and installation without new stored data", (t) => {
  const file = fileFor(t);
  let store = new DurableTaskStore(file, namespaceFor);
  const key = "evidence-receipts:10042";
  const first = "a".repeat(64);
  const second = "b".repeat(64);
  store.saveHash("private-installation-sentinel", key, second);
  store.saveHash("private-installation-sentinel", key, first);
  store.saveHash("private-installation-sentinel", key, first);
  store.close();
  store = new DurableTaskStore(file, namespaceFor);
  try {
    assert.deepEqual(store.listHashes("private-installation-sentinel", key), [
      first,
      second,
    ]);
    assert.deepEqual(store.listHashes("other-installation", key), []);
    assert.deepEqual(
      store.listHashes(
        "private-installation-sentinel",
        "evidence-receipts:10043",
      ),
      [],
    );
    const bytes = readFileSync(file).toString("utf8");
    assert.equal(bytes.includes("private-installation-sentinel"), false);
    assert.equal(bytes.includes(key), false);
  } finally {
    store.close();
  }
});

for (const releaseFirst of [false, true])
  test(`an observed hash cannot be released by another store connection (${releaseFirst ? "release before acknowledgement" : "acknowledgement before release"})`, (t) => {
    const file = fileFor(t);
    const scope = "private-refusal-installation-sentinel";
    const key = "refusal-post:LAB-900";
    const hash = "8".repeat(64);
    const claimant = new DurableTaskStore(file, namespaceFor);
    const observer = new DurableTaskStore(file, namespaceFor);
    try {
      assert.equal(claimant.saveHash(scope, key, hash), true);
      if (releaseFirst) claimant.removeHash(scope, key, hash);
      observer.acknowledgeHash(scope, key, hash);
      claimant.removeHash(scope, key, hash);
      assert.equal(claimant.hasHash(scope, key, hash), true);
      assert.equal(claimant.saveHash(scope, key, hash), false);
      assert.equal(claimant.saveHash("other-installation", key, hash), true);
      claimant.removeHash("other-installation", key, hash);
      assert.equal(claimant.hasHash("other-installation", key, hash), false);
    } finally {
      observer.close();
      claimant.close();
    }
    const restarted = new DurableTaskStore(file, namespaceFor);
    try {
      restarted.removeHash(scope, key, hash);
      assert.equal(restarted.hasHash(scope, key, hash), true);
      const bytes = readFileSync(file).toString("utf8");
      for (const value of [scope, key, "observed:"])
        assert.equal(bytes.includes(value), false, value);
    } finally {
      restarted.close();
    }
  });

const days = (count: number) => count * 86_400_000;

test("a task belongs to the person who started it: others cannot load, list, save over or continue it", async (t) => {
  const store = new DurableTaskStore(fileFor(t), namespaceFor);
  try {
    const saved = task();
    const owner = context();
    const other = context("app:installation:site", "site", "557058:other");
    await store.save(saved, owner);
    store.saveContinuation(
      namespaceFor(owner),
      saved.id,
      continuation(saved.contextId),
      taskActor(owner),
    );
    assert.equal(await store.load(saved.id, other), undefined);
    assert.equal((await store.list(params(), other)).totalSize, 0);
    await assert.rejects(store.save(saved, other), /Task not found/);
    const otherActor = taskActor(other);
    assert.equal(
      store.loadContinuation(namespaceFor(owner), saved.id, otherActor),
      undefined,
    );
    assert.equal(
      store.findActive(namespaceFor(owner), saved.contextId, otherActor),
      undefined,
    );
    assert.equal((await store.load(saved.id, owner))?.id, saved.id);
    assert.throws(
      () => taskActor({ user: new ForgeUser({}, undefined, undefined) }),
      /invoking user/,
    );
  } finally {
    store.close();
  }
});

test("retention deletes stale tasks, continuations and hashes but keeps notebook pins", async (t) => {
  const file = fileFor(t);
  const store = new DurableTaskStore(file, namespaceFor);
  try {
    const old = task();
    const fresh = task();
    const owner = context();
    await store.save(old, owner);
    await store.save(fresh, owner);
    for (const saved of [old, fresh])
      store.saveContinuation(
        namespaceFor(owner),
        saved.id,
        continuation(saved.contextId),
        ACTOR,
      );
    store.saveHash(namespaceFor(owner), "CAL-1", "a".repeat(64));
    store.setNotebookRevision(namespaceFor(owner), "10", "b".repeat(64), "7");
    const later = Date.now() + days(40);
    // Touch the fresh task as the clock moves on; the old one stays untouched.
    const clock = new Date(later - days(1)).toISOString();
    const db = new DatabaseSync(file);
    db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").run(clock, fresh.id);
    db.prepare("UPDATE continuations SET updated_at = ? WHERE task_id = ?").run(clock, fresh.id);
    db.close();
    const first = store.purgeExpired({ taskDays: 30, hashDays: 90 }, later);
    assert.deepEqual(first, { tasks: 1, continuations: 1, hashes: 0 });
    assert.equal(await store.load(old.id, owner), undefined);
    assert.equal((await store.load(fresh.id, owner))?.id, fresh.id);
    assert.equal(store.loadContinuation(namespaceFor(owner), old.id, ACTOR), undefined);
    assert.ok(store.loadContinuation(namespaceFor(owner), fresh.id, ACTOR));
    const second = store.purgeExpired({ taskDays: 30, hashDays: 90 }, Date.now() + days(100));
    assert.equal(second.hashes, 1);
    assert.equal(store.hasHash(namespaceFor(owner), "CAL-1", "a".repeat(64)), false);
    assert.equal(store.getNotebookRevision(namespaceFor(owner), "10"), "b".repeat(64));
    assert.equal(store.getNotebookAnchor(namespaceFor(owner), "10"), "7");
  } finally {
    store.close();
  }
});

test("another person cannot overwrite a continuation, and an expired task of one installation never removes another's", async (t) => {
  const file = fileFor(t);
  const store = new DurableTaskStore(file, namespaceFor);
  try {
    const mine = context();
    const theirs = context("app:other:site");
    const a = task();
    await store.save(a, mine);
    store.saveContinuation(namespaceFor(mine), a.id, continuation(a.contextId), ACTOR);
    const intruder = taskActor({ user: owner("557058:intruder") });
    assert.throws(() =>
      store.saveContinuation(namespaceFor(mine), a.id, continuation(a.contextId), intruder),
    );
    // The same task id under another installation, whose own task is old, shares nothing.
    const b = { ...task(), id: a.id };
    await store.save(b, theirs);
    store.saveContinuation(namespaceFor(theirs), b.id, continuation(b.contextId), ACTOR);
    const db = new DatabaseSync(file);
    db.prepare("UPDATE tasks SET updated_at = ? WHERE namespace_hash <> ?").run(
      new Date(Date.now() - days(60)).toISOString(),
      createHash("sha256").update(namespaceFor(mine)).digest("hex"),
    );
    db.close();
    store.purgeExpired({ taskDays: 30, hashDays: 90 });
    assert.ok(store.loadContinuation(namespaceFor(mine), a.id, ACTOR));
  } finally {
    store.close();
  }
});

test("erasing an installation removes every row it owns and nothing of another installation", async (t) => {
  const file = fileFor(t);
  const store = new DurableTaskStore(file, namespaceFor);
  try {
    const mine = context();
    const theirs = context("app:other:site");
    const a = task();
    const b = task();
    await store.save(a, mine);
    await store.save(b, theirs);
    store.saveContinuation(namespaceFor(mine), a.id, continuation(a.contextId), ACTOR);
    store.saveHash(namespaceFor(mine), "CAL-1", "a".repeat(64));
    store.saveHash(namespaceFor(theirs), "CAL-1", "a".repeat(64));
    store.setNotebookRevision(namespaceFor(mine), "10", "b".repeat(64), "7");
    assert.deepEqual(store.purgeNamespace(namespaceFor(mine)), { tasks: 1, continuations: 1, hashes: 3 });
    assert.equal(await store.load(a.id, mine), undefined);
    assert.equal(store.getNotebookRevision(namespaceFor(mine), "10"), null);
    assert.equal((await store.load(b.id, theirs))?.id, b.id);
    assert.equal(store.hasHash(namespaceFor(theirs), "CAL-1", "a".repeat(64)), true);
  } finally {
    store.close();
  }
});

test("a database from before tasks were bound to a person drops its unattributable rows", (t) => {
  const file = fileFor(t);
  const db = new DatabaseSync(file);
  db.exec(`
    CREATE TABLE tasks (namespace_hash TEXT NOT NULL, tenant_hash TEXT NOT NULL, id TEXT NOT NULL, context_id TEXT NOT NULL, state INTEGER, status_at TEXT, updated_at TEXT NOT NULL, PRIMARY KEY (namespace_hash, tenant_hash, id));
    CREATE TABLE continuations (namespace_hash TEXT NOT NULL, task_id TEXT NOT NULL, context_id TEXT NOT NULL, descriptor TEXT NOT NULL, updated_at TEXT NOT NULL, PRIMARY KEY (namespace_hash, task_id));
    CREATE TABLE lookback_hashes (namespace_hash TEXT NOT NULL, key_hash TEXT NOT NULL, hash TEXT NOT NULL, PRIMARY KEY (namespace_hash, key_hash, hash));
    INSERT INTO tasks VALUES ('n', 't', 'i', 'c', 1, NULL, '2026-01-01T00:00:00.000Z');
    INSERT INTO continuations VALUES ('n', 'i', 'c', '{}', '2026-01-01T00:00:00.000Z');
    INSERT INTO lookback_hashes VALUES ('n', 'k', 'h');
  `);
  db.close();
  const store = new DurableTaskStore(file, namespaceFor);
  store.close();
  const after = new DatabaseSync(file);
  const count = (table: string) =>
    (after.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  assert.equal(count("tasks"), 0);
  assert.equal(count("continuations"), 0);
  assert.equal(count("lookback_hashes"), 1);
  assert.notEqual(
    (after.prepare("SELECT created_at FROM lookback_hashes").get() as { created_at: string }).created_at,
    "",
  );
  after.close();
  // A pre-upgrade row may be a notebook pin or anchor, which cannot be told from a receipt,
  // so it is never expired by the receipt clock.
  const again = new DurableTaskStore(file, namespaceFor);
  try {
    assert.deepEqual(
      again.purgeExpired({ taskDays: 30, hashDays: 90 }, Date.now() + days(400)),
      { tasks: 0, continuations: 0, hashes: 0 },
    );
  } finally {
    again.close();
  }
  const check = new DatabaseSync(file);
  assert.equal(
    (check.prepare("SELECT COUNT(*) AS n FROM lookback_hashes").get() as { n: number }).n,
    1,
  );
  check.close();
});
