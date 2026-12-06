import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { TaskState, type Task, type ListTasksRequest } from "@a2a-js/sdk";
import { ForgeUser } from "../src/fit.js";
import { ServerCallContext } from "@a2a-js/sdk/server";
import {
  DurableTaskStore,
  taskNamespace,
  type Continuation,
} from "../src/task-store.js";

const context = (namespace = "app:installation:site", tenant = "site") =>
  new ServerCallContext({ tenant, state: new Map([["namespace", namespace]]) });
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
  );
  store.close();
  store = new DurableTaskStore(file, namespaceFor);
  try {
    assert.equal(
      store.findActive(namespaceFor(context()), saved.contextId),
      undefined,
    );
    await store.save(saved, context());
    assert.equal(
      store.findActive(namespaceFor(context()), saved.contextId)?.taskId,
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
      store.loadContinuation(namespaceFor(context()), saved.id),
      continuation(saved.contextId),
    );
    assert.equal(
      store.findActive(namespaceFor(context()), saved.contextId)?.taskId,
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
    assert.equal(store.loadContinuation("other", saved.id), undefined);
    assert.equal(store.findActive("other", saved.contextId), undefined);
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
      store.findActive(namespaceFor(context()), first.contextId),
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
    } as Continuation);
    assert.equal(
      readFileSync(file).includes(Buffer.from("private-extra-sentinel")),
      false,
    );
    assert.throws(
      () =>
        store.saveContinuation("scope", saved.id, {
          ...continuation(saved.contextId),
          issueKey: "free text",
        }),
      /issue key/,
    );
    assert.throws(
      () =>
        store.saveContinuation("scope", saved.id, {
          ...continuation(saved.contextId),
          phase: "free text",
        } as unknown as Continuation),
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
      store.loadContinuation(namespaceFor(context()), saved.id),
      undefined,
    );
    assert.equal(
      store.findActive(namespaceFor(context()), saved.contextId),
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
      assert.ok(restarted.findActive(namespaceFor(context()), saved.contextId));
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
