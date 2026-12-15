import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  TaskState,
  Task,
  ListTasksRequest,
  ListTasksResponse,
} from "@a2a-js/sdk";
import type { TaskStore, ServerCallContext } from "@a2a-js/sdk/server";

import type { NotebookSavedOnsets } from "../../forge/src/notebook.ts";
import type { ForgeUser } from "./fit.js";

export function taskNamespace(
  context: Pick<ServerCallContext, "user" | "tenant">,
): string {
  const user = context.user as ForgeUser | undefined;
  const app = user?.fit?.app;
  const cloudId = user?.fit?.context?.cloudId;
  if (
    !user?.isAuthenticated ||
    !app?.id ||
    !app.installationId ||
    !cloudId ||
    !app.environment?.id
  )
    throw new Error(
      "Verified app installation and cloud identity are required",
    );
  if (context.tenant && context.tenant !== cloudId)
    throw new Error("Task tenant does not match verified cloud identity");
  return JSON.stringify([
    app.id,
    app.installationId,
    cloudId,
    app.environment.id,
  ]);
}

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * The person Forge signed as the invoker, as a digest bound to the site, so the same
 * account cannot be linked across installations. Tasks belong to this actor alone.
 */
export function taskActor(context: Pick<ServerCallContext, "user">): string {
  const user = context.user as ForgeUser | undefined;
  const principal = user?.fit?.principal;
  if (!user?.isAuthenticated || typeof principal !== "string" || !principal.trim())
    throw new Error("Verified invoking user is required");
  return digest(`actor:${user.fit.context?.cloudId ?? ""}:${principal}`);
}

export interface Retention {
  /** Days a task, its continuation and its cached text may sit untouched. */
  taskDays: number;
  /** Days an evidence receipt or claim hash is kept. */
  hashDays: number;
}

export interface PurgeResult {
  tasks: number;
  continuations: number;
  hashes: number;
}

const DAY = 86_400_000;
const uuid = (value: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
const phases = [
  "select-instrument",
  "select-clause",
  "confirm",
  "confirm-reset",
  "running",
  "reenter-chat",
] as const;
export interface Continuation {
  issueKey?: string;
  phase: (typeof phases)[number];
  requestedAt: string;
  cloudId: string;
  contextId: string;
  questionHash?: string;
  contextHash?: string;
  invocationType?: "chat" | "assignment" | "workflow";
}
interface TaskRow {
  id: string;
  context_id: string;
  state: TaskState | null;
  status_at: string | null;
  updated_at: string;
}
const terminal = (state: TaskState | undefined) =>
  state !== undefined && [3, 4, 5, 7].includes(state);
function iso(value: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value) &&
    Number.isFinite(Date.parse(value))
  );
}

export function openStateDatabase(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA secure_delete = ON; PRAGMA journal_mode = DELETE; PRAGMA busy_timeout = 5000;",
  );
  const legacy = [
    "labs",
    "instruments",
    "calibrations",
    "measurements",
    "checks",
    "lookbacks",
  ];
  const tables = new Set(
    db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => row.name),
  );
  const removed = legacy.filter((table) => tables.has(table));
  if (removed.length) {
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const table of removed) db.exec(`DROP TABLE ${table}`);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      db.close();
      throw error;
    }
    db.exec("VACUUM");
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS tasks (
      namespace_hash TEXT NOT NULL, tenant_hash TEXT NOT NULL,
      id TEXT NOT NULL, context_id TEXT NOT NULL, state INTEGER,
      status_at TEXT, updated_at TEXT NOT NULL,
      actor_hash TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (namespace_hash, tenant_hash, id)
    );
    CREATE TABLE IF NOT EXISTS continuations (
      namespace_hash TEXT NOT NULL, task_id TEXT NOT NULL, context_id TEXT NOT NULL,
      descriptor TEXT NOT NULL, updated_at TEXT NOT NULL,
      actor_hash TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (namespace_hash, task_id)
    );
    CREATE TABLE IF NOT EXISTS lookback_hashes (
      namespace_hash TEXT NOT NULL, key_hash TEXT NOT NULL, hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT '',
      retain INTEGER NOT NULL DEFAULT 0,
      notebook_onsets_json TEXT,
      PRIMARY KEY (namespace_hash, key_hash, hash)
    );
    CREATE TABLE IF NOT EXISTS notebook_registrations (
      namespace_hash TEXT NOT NULL, project_hash TEXT NOT NULL,
      sequence INTEGER NOT NULL, payload_hash TEXT,
      PRIMARY KEY (namespace_hash, project_hash)
    );
  `);
  const columns = (table: string) =>
    new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((row) => row.name as string),
    );
  const addColumn = (table: string, name: string, definition: string) => {
    if (!columns(table).has(name))
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  };
  const hadRetain = columns("lookback_hashes").has("retain");
  addColumn("tasks", "actor_hash", "TEXT NOT NULL DEFAULT ''");
  addColumn("continuations", "actor_hash", "TEXT NOT NULL DEFAULT ''");
  addColumn("lookback_hashes", "created_at", "TEXT NOT NULL DEFAULT ''");
  addColumn("lookback_hashes", "retain", "INTEGER NOT NULL DEFAULT 0");
  addColumn("lookback_hashes", "notebook_onsets_json", "TEXT");
  // A row from before retention may be a notebook pin or anchor, which cannot be told
  // from a receipt by its hash. Keep it rather than expire an upgraded install's pin.
  if (!hadRetain) db.exec("UPDATE lookback_hashes SET retain = 1");
  // Rows written before tasks were bound to a person cannot be attributed.
  db.exec(
    "DELETE FROM continuations WHERE actor_hash = ''; DELETE FROM tasks WHERE actor_hash = '';",
  );
  db.prepare("UPDATE lookback_hashes SET created_at = ? WHERE created_at = ''").run(new Date().toISOString());
  return db;
}

export class DurableTaskStore implements TaskStore {
  private readonly db: DatabaseSync;
  private readonly live = new Map<string, { task: Task; at: number }>();
  constructor(
    file: string,
    private readonly namespaceForContext: (
      context: ServerCallContext,
    ) => string,
  ) {
    this.db = openStateDatabase(file);
  }

  async save(task: Task, context: ServerCallContext): Promise<void> {
    if (!uuid(task.id) || !uuid(task.contextId))
      throw new Error("Task and context IDs must be UUIDs");
    const state = task.status?.state;
    if (
      state !== undefined &&
      (!Number.isInteger(state) || state < 0 || state > 8)
    )
      throw new Error("Invalid task state");
    const timestamp = task.status?.timestamp;
    if (timestamp !== undefined && !iso(timestamp))
      throw new Error("Invalid status timestamp");
    const namespace = this.namespace(context);
    const tenant = digest(context.tenant ?? "");
    const actor = taskActor(context);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const written = this.db
        .prepare(
          "INSERT INTO tasks (namespace_hash, tenant_hash, id, context_id, state, status_at, updated_at, actor_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(namespace_hash, tenant_hash, id) DO UPDATE SET context_id = excluded.context_id, state = excluded.state, status_at = excluded.status_at, updated_at = excluded.updated_at WHERE tasks.actor_hash = excluded.actor_hash",
        )
        .run(
          namespace,
          tenant,
          task.id,
          task.contextId,
          state ?? null,
          timestamp ?? null,
          new Date().toISOString(),
          actor,
        );
      if (!written.changes) throw new Error("Task not found");
      if (terminal(state))
        this.clearContinuation(this.namespaceForContext(context), task.id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.live.set(`${namespace}:${tenant}:${task.id}`, {
      task: structuredClone(task),
      at: Date.now(),
    });
  }

  async load(
    taskId: string,
    context: ServerCallContext,
  ): Promise<Task | undefined> {
    const namespace = this.namespace(context);
    const tenant = digest(context.tenant ?? "");
    const row = this.db
      .prepare(
        "SELECT id, context_id, state, status_at, updated_at FROM tasks WHERE namespace_hash = ? AND tenant_hash = ? AND id = ? AND actor_hash = ?",
      )
      .get(namespace, tenant, taskId, taskActor(context)) as unknown as
      | TaskRow
      | undefined;
    return row ? this.materialize(row, namespace, tenant) : undefined;
  }

  async list(
    params: ListTasksRequest,
    context: ServerCallContext,
  ): Promise<ListTasksResponse> {
    const pageSize = params.pageSize ?? 50;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100)
      throw new Error("Invalid page size");
    if (
      params.historyLength !== undefined &&
      (!Number.isInteger(params.historyLength) || params.historyLength < 0)
    )
      throw new Error("Invalid history length");
    if (params.statusTimestampAfter && !iso(params.statusTimestampAfter))
      throw new Error("Invalid status timestamp");
    const namespace = this.namespace(context);
    const tenant = digest(context.tenant ?? "");
    const scope = digest(`${namespace}:${tenant}:${taskActor(context)}`);
    let rows = this.db
      .prepare(
        "SELECT id, context_id, state, status_at, updated_at FROM tasks WHERE namespace_hash = ? AND tenant_hash = ? AND actor_hash = ?",
      )
      .all(namespace, tenant, taskActor(context)) as unknown as TaskRow[];
    rows = rows.filter(
      (row) =>
        (!params.contextId || row.context_id === params.contextId) &&
        (!params.status || row.state === params.status) &&
        (!params.statusTimestampAfter ||
          (row.status_at !== null &&
            Date.parse(row.status_at) >=
              Date.parse(params.statusTimestampAfter))),
    );
    rows.sort(
      (a, b) =>
        (b.status_at ?? "").localeCompare(a.status_at ?? "") ||
        b.id.localeCompare(a.id),
    );
    const totalSize = rows.length;
    if (params.pageToken) {
      let cursor: unknown;
      try {
        cursor = JSON.parse(
          Buffer.from(params.pageToken, "base64url").toString("utf8"),
        );
      } catch {
        throw new Error("Invalid page token");
      }
      if (
        typeof cursor !== "object" ||
        cursor === null ||
        !("id" in cursor) ||
        !("scope" in cursor) ||
        typeof cursor.id !== "string" ||
        cursor.scope !== scope
      )
        throw new Error("Invalid page token");
      const index = rows.findIndex((row) => row.id === cursor.id);
      rows = index < 0 ? [] : rows.slice(index + 1);
    }
    const page = rows.slice(0, pageSize);
    const tasks = page.map((row) => {
      const task = this.materialize(row, namespace, tenant);
      if (!params.includeArtifacts) task.artifacts = [];
      if (params.historyLength !== undefined)
        task.history =
          params.historyLength === 0
            ? []
            : task.history.slice(-params.historyLength);
      return task;
    });
    return {
      tasks,
      pageSize,
      totalSize,
      nextPageToken:
        rows.length > page.length
          ? Buffer.from(
              JSON.stringify({ scope, id: page[page.length - 1].id }),
            ).toString("base64url")
          : "",
    };
  }

  saveContinuation(
    namespace: string,
    taskId: string,
    continuation: Continuation,
    actor: string,
  ): void {
    if (!/^[a-f0-9]{64}$/.test(actor)) throw new Error("Invalid task actor");
    if (!uuid(taskId) || !uuid(continuation.contextId))
      throw new Error("Task and context IDs must be UUIDs");
    if (!phases.includes(continuation.phase))
      throw new Error("Invalid continuation phase");
    if (
      continuation.issueKey !== undefined &&
      !/^[A-Z][A-Z0-9_]{0,63}-[1-9][0-9]{0,19}$/.test(continuation.issueKey)
    )
      throw new Error("Invalid issue key");
    if (!iso(continuation.requestedAt))
      throw new Error("Invalid continuation timestamp");
    if (!/^[a-zA-Z0-9-]{1,128}$/.test(continuation.cloudId))
      throw new Error("Invalid cloud ID");
    if (
      continuation.questionHash !== undefined &&
      !/^[a-f0-9]{64}$/.test(continuation.questionHash)
    )
      throw new Error("Invalid question hash");
    if (
      continuation.contextHash !== undefined &&
      !/^[a-f0-9]{64}$/.test(continuation.contextHash)
    )
      throw new Error("Invalid context hash");
    if (
      continuation.invocationType !== undefined &&
      !["chat", "assignment", "workflow"].includes(continuation.invocationType)
    )
      throw new Error("Invalid invocation type");
    const clean: Continuation = {
      issueKey: continuation.issueKey,
      phase: continuation.phase,
      requestedAt: continuation.requestedAt,
      cloudId: continuation.cloudId,
      contextId: continuation.contextId,
      questionHash: continuation.questionHash,
      contextHash: continuation.contextHash,
      invocationType: continuation.invocationType,
    };
    const written = this.db
      .prepare(
        "INSERT INTO continuations (namespace_hash, task_id, context_id, descriptor, updated_at, actor_hash) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(namespace_hash, task_id) DO UPDATE SET context_id = excluded.context_id, descriptor = excluded.descriptor, updated_at = excluded.updated_at WHERE continuations.actor_hash = excluded.actor_hash",
      )
      .run(
        digest(namespace),
        taskId,
        clean.contextId,
        JSON.stringify(clean),
        new Date().toISOString(),
        actor,
      );
    if (!written.changes) throw new Error("Task not found");
  }

  loadContinuation(
    namespace: string,
    taskId: string,
    actor: string,
  ): Continuation | undefined {
    const row = this.db
      .prepare(
        "SELECT descriptor FROM continuations WHERE namespace_hash = ? AND task_id = ? AND actor_hash = ?",
      )
      .get(digest(namespace), taskId, actor) as
      | { descriptor: string }
      | undefined;
    return row ? (JSON.parse(row.descriptor) as Continuation) : undefined;
  }

  clearContinuation(namespace: string, taskId: string): void {
    this.db
      .prepare(
        "DELETE FROM continuations WHERE namespace_hash = ? AND task_id = ?",
      )
      .run(digest(namespace), taskId);
  }

  findActive(
    namespace: string,
    contextId: string,
    actor: string,
  ): { taskId: string; continuation: Continuation } | undefined {
    const row = this.db
      .prepare(
        "SELECT c.task_id, c.descriptor FROM continuations c JOIN tasks t ON t.namespace_hash = c.namespace_hash AND t.id = c.task_id WHERE c.namespace_hash = ? AND c.context_id = ? AND c.actor_hash = ? AND t.actor_hash = c.actor_hash AND t.state NOT IN (3, 4, 5, 7) ORDER BY c.updated_at DESC, c.task_id DESC LIMIT 1",
      )
      .get(digest(namespace), contextId, actor) as
      | { task_id: string; descriptor: string }
      | undefined;
    return row
      ? {
          taskId: row.task_id,
          continuation: JSON.parse(row.descriptor) as Continuation,
        }
      : undefined;
  }

  hasHash(namespace: string, key: string, hash: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ? AND hash = ?",
        )
        .get(digest(namespace), digest(key), hash) !== undefined
    );
  }

  listHashes(namespace: string, key: string): string[] {
    return this.db
      .prepare(
        "SELECT hash FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ? ORDER BY hash",
      )
      .all(digest(namespace), digest(key))
      .map((row) => row.hash as string);
  }

  saveHash(namespace: string, key: string, hash: string): boolean {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid look-back hash");
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO lookback_hashes (namespace_hash, key_hash, hash, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(digest(namespace), digest(key), hash, new Date().toISOString());
    return Boolean(result.changes);
  }

  acknowledgeHash(namespace: string, key: string, hash: string): void {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error("Invalid look-back hash");
    const scope = digest(namespace);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO lookback_hashes (namespace_hash, key_hash, hash, created_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?)",
      )
      .run(
        scope,
        digest(key),
        hash,
        new Date().toISOString(),
        scope,
        digest(`observed:${key}`),
        hash,
        new Date().toISOString(),
      );
  }

  removeHash(namespace: string, key: string, hash: string): void {
    const scope = digest(namespace);
    this.db
      .prepare(
        "DELETE FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ? AND hash = ? AND NOT EXISTS (SELECT 1 FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ? AND hash = ?)",
      )
      .run(scope, digest(key), hash, scope, digest(`observed:${key}`), hash);
  }

  setNotebookRevision(
    namespace: string,
    projectId: string,
    revision: string | null,
    anchorIssueId?: string | null,
    savedOnsets?: NotebookSavedOnsets,
    sequence?: number,
  ): boolean {
    if (revision !== null && !/^[a-f0-9]{64}$/.test(revision))
      throw new Error("Invalid notebook revision hash");
    if (
      anchorIssueId !== undefined &&
      anchorIssueId !== null &&
      !/^\d{1,20}$/.test(anchorIssueId)
    )
      throw new Error("Invalid notebook anchor issue id");
    if (revision === null && savedOnsets?.length)
      throw new Error("Cannot register saved onsets without a notebook revision");
    if (
      sequence !== undefined &&
      (!Number.isSafeInteger(sequence) || sequence < 1)
    )
      throw new Error("Invalid notebook registration sequence");
    const scope = digest(namespace);
    const project = digest(projectId);
    const payload = digest(
      JSON.stringify({ revision, anchorIssueId, savedOnsets }),
    );
    const key = digest(`notebook:${projectId}`);
    const anchorKey = digest(`notebook-anchor:${projectId}`);
    const now = new Date().toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const previous = this.db
        .prepare(
          "SELECT sequence, payload_hash FROM notebook_registrations WHERE namespace_hash = ? AND project_hash = ?",
        )
        .get(scope, project) as
        | { sequence: number; payload_hash: string | null }
        | undefined;
      if (previous && (sequence === undefined || sequence <= previous.sequence)) {
        this.db.exec("COMMIT");
        return (
          sequence === previous.sequence && payload === previous.payload_hash
        );
      }
      // A null revision is the reset signal: a task paused on the old notebook cannot resume.
      // Receipts and claims stay, because Forge still verifies handoffs already written.
      // Its tasks are cancelled too, so a late "yes" after a re-pin is refused, not restarted.
      if (revision === null) {
        this.purgeScope(scope, { tasks: false, hashes: false });
        this.db
          .prepare(
            "UPDATE tasks SET state = 5, updated_at = ? WHERE namespace_hash = ? AND state IS NOT NULL AND state NOT IN (3, 4, 5, 7)",
          )
          .run(now, scope);
        for (const key of this.live.keys())
          if (key.startsWith(`${scope}:`)) this.live.delete(key);
      }
      this.db
        .prepare(
          "DELETE FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ? AND (? IS NULL OR hash <> ?)",
        )
        .run(scope, key, revision, revision);
      // Older callers can repeat a pin without sending its saved onsets.
      if (revision !== null)
        this.db
          .prepare(
            `INSERT INTO lookback_hashes (namespace_hash, key_hash, hash, created_at, retain, notebook_onsets_json)
             VALUES (?, ?, ?, ?, 1, ?)
             ON CONFLICT(namespace_hash, key_hash, hash) DO UPDATE SET
               created_at = excluded.created_at, retain = excluded.retain,
               notebook_onsets_json = COALESCE(excluded.notebook_onsets_json, lookback_hashes.notebook_onsets_json)`,
          )
          .run(scope, key, revision, now, savedOnsets ? JSON.stringify(savedOnsets) : null);
      if (anchorIssueId !== undefined)
        this.db
          .prepare(
            "DELETE FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ?",
          )
          .run(scope, anchorKey);
      if (anchorIssueId)
        this.db
          .prepare(
            "INSERT INTO lookback_hashes (namespace_hash, key_hash, hash, created_at, retain) VALUES (?, ?, ?, ?, 1)",
          )
          .run(scope, anchorKey, anchorIssueId, now);
      if (sequence !== undefined)
        this.db
          .prepare(
            `INSERT INTO notebook_registrations (namespace_hash, project_hash, sequence, payload_hash)
           VALUES (?, ?, ?, ?) ON CONFLICT(namespace_hash, project_hash) DO UPDATE SET
           sequence = excluded.sequence, payload_hash = excluded.payload_hash`,
          )
          .run(scope, project, sequence, payload);
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  getNotebookRevision(namespace: string, projectId: string): string | null {
    const row = this.db
      .prepare(
        "SELECT hash FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ?",
      )
      .get(digest(namespace), digest(`notebook:${projectId}`)) as
      | { hash: string }
      | undefined;
    return row?.hash ?? null;
  }

  getNotebookOnsets(
    namespace: string,
    projectId: string,
    revision: string,
  ): NotebookSavedOnsets {
    const row = this.db
      .prepare(
        "SELECT notebook_onsets_json FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ? AND hash = ?",
      )
      .get(digest(namespace), digest(`notebook:${projectId}`), revision) as
      | { notebook_onsets_json: string | null }
      | undefined;
    return row?.notebook_onsets_json
      ? (JSON.parse(row.notebook_onsets_json) as NotebookSavedOnsets)
      : [];
  }

  getNotebookAnchor(namespace: string, projectId: string): string | null {
    const row = this.db
      .prepare(
        "SELECT hash FROM lookback_hashes WHERE namespace_hash = ? AND key_hash = ?",
      )
      .get(digest(namespace), digest(`notebook-anchor:${projectId}`)) as
      | { hash: string }
      | undefined;
    return row?.hash ?? null;
  }

  /** Deletes every row of one installation: the uninstall and erase signal. */
  purgeNamespace(namespace: string): PurgeResult {
    const scope = digest(namespace);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = this.purgeScope(scope, { tasks: true, hashes: true });
      this.db
        .prepare(
          "UPDATE notebook_registrations SET payload_hash = NULL WHERE namespace_hash = ?",
        )
        .run(scope);
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Deletes what has sat untouched past its retention window. Pins and anchors are kept. */
  purgeExpired(retention: Retention, now = Date.now()): PurgeResult {
    const taskCutoff = new Date(now - retention.taskDays * DAY).toISOString();
    const hashCutoff = new Date(now - retention.hashDays * DAY).toISOString();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const stale = this.db
        .prepare("SELECT namespace_hash, tenant_hash, id FROM tasks WHERE updated_at < ?")
        .all(taskCutoff) as unknown as {
        namespace_hash: string;
        tenant_hash: string;
        id: string;
      }[];
      const continuations = this.db
        .prepare(
          "DELETE FROM continuations WHERE updated_at < ? OR EXISTS (SELECT 1 FROM tasks WHERE tasks.namespace_hash = continuations.namespace_hash AND tasks.id = continuations.task_id AND tasks.updated_at < ?)",
        )
        .run(taskCutoff, taskCutoff).changes;
      const tasks = this.db
        .prepare("DELETE FROM tasks WHERE updated_at < ?")
        .run(taskCutoff).changes;
      const hashes = this.db
        .prepare("DELETE FROM lookback_hashes WHERE retain = 0 AND created_at < ?")
        .run(hashCutoff).changes;
      this.db.exec("COMMIT");
      for (const row of stale)
        this.live.delete(`${row.namespace_hash}:${row.tenant_hash}:${row.id}`);
      for (const [key, entry] of this.live)
        if (entry.at < now - retention.taskDays * DAY) this.live.delete(key);
      return {
        tasks: Number(tasks),
        continuations: Number(continuations),
        hashes: Number(hashes),
      };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Runs inside the caller transaction. Continuations always go; tasks and hashes on request. */
  private purgeScope(
    scope: string,
    include: { tasks: boolean; hashes: boolean },
  ): PurgeResult {
    const continuations = this.db
      .prepare("DELETE FROM continuations WHERE namespace_hash = ?")
      .run(scope).changes;
    const hashes = include.hashes
      ? this.db
          .prepare("DELETE FROM lookback_hashes WHERE namespace_hash = ?")
          .run(scope).changes
      : 0;
    let tasks = 0;
    if (include.tasks) {
      tasks = Number(
        this.db.prepare("DELETE FROM tasks WHERE namespace_hash = ?").run(scope)
          .changes,
      );
      for (const key of this.live.keys())
        if (key.startsWith(`${scope}:`)) this.live.delete(key);
    }
    return {
      tasks,
      continuations: Number(continuations),
      hashes: Number(hashes),
    };
  }

  close(): void {
    this.live.clear();
    this.db.close();
  }

  private namespace(context: ServerCallContext): string {
    const namespace = this.namespaceForContext(context);
    if (!namespace) throw new Error("Verified task namespace is required");
    return digest(namespace);
  }

  private materialize(row: TaskRow, namespace: string, tenant: string): Task {
    const live = this.live.get(`${namespace}:${tenant}:${row.id}`);
    return live
      ? structuredClone(live.task)
      : {
          id: row.id,
          contextId: row.context_id,
          status:
            row.state === null
              ? undefined
              : {
                  state: row.state,
                  timestamp: row.status_at ?? undefined,
                  message: undefined,
                },
          history: [],
          artifacts: [],
          metadata: undefined,
        };
  }
}
