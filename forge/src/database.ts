import { errorCodes, ForgeSQLAPIError, sql } from "@forge/sql";
import { randomUUID } from "node:crypto";
import type { LookBackReport, Measurement } from "../../shared/engine.ts";
import type { ContainmentRecord } from "./containment.ts";
import {
  type AcceptedCheck,
  type LabRecord,
  type SiteSettings,
  parseCheck,
  parseMeasurement,
  parseRecord,
  parseSettings,
} from "./records.ts";

export type SqlValue = string | number | null;

export interface SqlMigration {
  name: string;
  statement: string;
}

export interface SqlAdapter {
  /**
   * Runs the not-yet-applied `migrations` in order, asking `proceed` before
   * each statement, and resolves with how many remain unapplied.
   */
  migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
  ): Promise<number>;
  execute(
    statement: string,
    parameters: SqlValue[],
  ): Promise<{ rows: unknown }>;
}

export interface MappedRecord {
  record: LabRecord;
  issueId?: string;
  issueKey?: string;
  ready: boolean;
}

export type NotebookRegistration = {
  projectId: string;
  revision: string | null;
  anchorIssueId: string | null;
  generation: string;
};

export interface EvidencePostClaim {
  hash: string;
  owner: string;
  commentId?: string;
}

export interface EvidenceRendererInput {
  hash: string;
  receipt: string;
  headline: string;
  evidence: string;
}

export interface EvidenceSource {
  hash: string;
  receipt: string;
}

/** A revert guard still to settle: one per work item and Jira change ("" when the event has no change id). */
export interface ReleaseGuard {
  issueId: string;
  changeId: string;
  from: string;
}

export interface EvidenceConfirmer {
  hash: string;
  accountId: string;
}

const MIGRATIONS: readonly SqlMigration[] = [
  {
    name: "asfound_001_settings",
    statement: `CREATE TABLE IF NOT EXISTS asfound_settings (
      site_id VARCHAR(128) PRIMARY KEY,
      settings_json LONGTEXT NOT NULL,
      resetting BOOLEAN NOT NULL DEFAULT FALSE
    )`,
  },
  {
    name: "asfound_002_records",
    statement: `CREATE TABLE IF NOT EXISTS asfound_records (
      site_id VARCHAR(128) NOT NULL,
      record_kind VARCHAR(16) NOT NULL,
      record_id VARCHAR(128) NOT NULL,
      record_json LONGTEXT NOT NULL,
      issue_id VARCHAR(128),
      issue_key VARCHAR(128),
      ready BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (site_id, record_kind, record_id),
      UNIQUE KEY asfound_records_issue (site_id, issue_id)
    )`,
  },
  {
    name: "asfound_003_measurements",
    statement: `CREATE TABLE IF NOT EXISTS asfound_measurements (
      site_id VARCHAR(128) NOT NULL,
      lot_issue_id VARCHAR(128) NOT NULL,
      row_id VARCHAR(128) NOT NULL,
      row_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, lot_issue_id, row_id)
    )`,
  },
  {
    name: "asfound_004_checks",
    statement: `CREATE TABLE IF NOT EXISTS asfound_checks (
      site_id VARCHAR(128) NOT NULL,
      row_id VARCHAR(128) NOT NULL,
      row_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, row_id)
    )`,
  },
  {
    name: "asfound_005_runs",
    statement: `CREATE TABLE IF NOT EXISTS asfound_runs (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      report_json LONGTEXT NOT NULL,
      comment_id VARCHAR(128),
      PRIMARY KEY (site_id, issue_id, run_hash)
    )`,
  },
  {
    name: "asfound_006_results",
    statement: `CREATE TABLE IF NOT EXISTS asfound_results (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      row_id VARCHAR(128) NOT NULL,
      result_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, issue_id, run_hash, row_id)
    )`,
  },
  {
    name: "asfound_007_leases",
    statement: `CREATE TABLE IF NOT EXISTS asfound_leases (
      site_id VARCHAR(128) NOT NULL,
      lease_name VARCHAR(128) NOT NULL,
      owner VARCHAR(128) NOT NULL,
      expires_at BIGINT NOT NULL,
      PRIMARY KEY (site_id, lease_name)
    )`,
  },
  {
    name: "asfound_008_schema",
    statement: `CREATE TABLE IF NOT EXISTS asfound_schema (
      version INTEGER PRIMARY KEY
    )`,
  },
  {
    name: "asfound_009_containment",
    statement: `CREATE TABLE IF NOT EXISTS asfound_containment (
      site_id VARCHAR(128) NOT NULL,
      lot_issue_id VARCHAR(128) NOT NULL,
      state_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, lot_issue_id)
    )`,
  },
  {
    name: "asfound_010_notebook_sync",
    statement: `CREATE TABLE IF NOT EXISTS asfound_notebook_sync (
      site_id VARCHAR(128) NOT NULL,
      project_id VARCHAR(128) NOT NULL,
      revision CHAR(64),
      anchor_issue_id VARCHAR(128),
      generation VARCHAR(128) NOT NULL,
      pending BOOLEAN NOT NULL DEFAULT TRUE,
      PRIMARY KEY (site_id, project_id)
    )`,
  },
  {
    name: "asfound_011_evidence_posts",
    statement: `CREATE TABLE IF NOT EXISTS asfound_evidence_posts (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      owner VARCHAR(128) NOT NULL,
      comment_id VARCHAR(128),
      PRIMARY KEY (site_id, issue_id, run_hash)
    )`,
  },
  {
    name: "asfound_012_evidence_sources",
    statement: `CREATE TABLE IF NOT EXISTS asfound_evidence_sources (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      receipt CHAR(64) NOT NULL,
      PRIMARY KEY (site_id, issue_id, run_hash, receipt)
    )`,
  },
  {
    name: "asfound_014_evidence_inputs",
    statement: `CREATE TABLE IF NOT EXISTS asfound_evidence_inputs (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      receipt CHAR(64) NOT NULL,
      headline LONGTEXT NOT NULL,
      evidence LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, issue_id, run_hash, receipt)
    )`,
  },
  {
    name: "asfound_015_run_posting_state",
    statement: `ALTER TABLE asfound_runs ADD COLUMN IF NOT EXISTS posting_state VARCHAR(16) NULL`,
  },
  {
    name: "asfound_016_evidence_confirmers",
    statement: `CREATE TABLE IF NOT EXISTS asfound_evidence_confirmers (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      run_hash CHAR(64) NOT NULL,
      account_id VARCHAR(128) NOT NULL,
      PRIMARY KEY (site_id, issue_id, run_hash, account_id)
    )`,
  },
  {
    name: "asfound_017_release_guards",
    statement: `CREATE TABLE IF NOT EXISTS asfound_release_guards (
      site_id VARCHAR(128) NOT NULL,
      issue_id VARCHAR(128) NOT NULL,
      change_id VARCHAR(128) NOT NULL,
      from_status VARCHAR(128) NOT NULL,
      PRIMARY KEY (site_id, issue_id, change_id)
    )`,
  },
  {
    name: "asfound_018_sample_events",
    statement: `CREATE TABLE IF NOT EXISTS asfound_sample_events (
      site_id VARCHAR(128) NOT NULL,
      standard_issue_id VARCHAR(128) NOT NULL,
      setup_json LONGTEXT NOT NULL,
      PRIMARY KEY (site_id, standard_issue_id)
    )`,
  },
  {
    name: "asfound_019_sample_choice",
    statement: `ALTER TABLE asfound_settings ADD COLUMN IF NOT EXISTS sample_id VARCHAR(64) NULL`,
  },
  {
    name: "asfound_020_sample_creating",
    statement: `ALTER TABLE asfound_settings ADD COLUMN IF NOT EXISTS sample_creating BOOLEAN NOT NULL DEFAULT FALSE`,
  },
];

/** One schema step starts at most this many DDL statements (Forge allows 25 a minute). */
const SCHEMA_STEP_STATEMENTS = 8;
/** One schema step starts no statement after this, well inside the 25 s UI invocation limit. */
const SCHEMA_STEP_MS = 10_000;

/** The schema is still being prepared; retrying continues where it stopped. */
export class StoragePendingError extends Error {}

function storagePending(remaining: number): StoragePendingError {
  return new StoragePendingError(
    remaining > 0
      ? `Preparing lab storage for first use: ${MIGRATIONS.length - remaining} of ${MIGRATIONS.length} steps are ready. Retry continues setup.`
      : "Finishing lab storage setup. Retry continues setup.",
  );
}

function missingTable(error: unknown): boolean {
  const debug =
    error instanceof ForgeSQLAPIError ? error.context?.debug : undefined;
  return (
    error instanceof ForgeSQLAPIError &&
    error.code === errorCodes.SQL_EXECUTION_ERROR &&
    typeof debug === "object" &&
    debug !== null &&
    "code" in debug &&
    debug.code === "ER_NO_SUCH_TABLE" &&
    "errno" in debug &&
    debug.errno === 1146
  );
}

/**
 * Forge SQL with a resumable runner over the platform's `__migrations` table:
 * applied names are listed through the DML endpoint, so a warm schema costs no
 * DDL, and each invocation applies only what `proceed` allows.
 */
export function forgeSqlAdapter(
  client: Pick<typeof sql, "prepare" | "executeDDL"> = sql,
): SqlAdapter {
  const pendingMigrations = async (migrations: readonly SqlMigration[]) => {
    const { rows } = await client
      .prepare<{ name: string }>("SELECT name FROM __migrations")
      .execute();
    const applied = new Set(rows.map((row) => row.name));
    return migrations.filter(({ name }) => !applied.has(name));
  };
  return {
    async migrate(migrations, proceed) {
      let pending: readonly SqlMigration[];
      try {
        pending = await pendingMigrations(migrations);
      } catch (error: unknown) {
        if (!missingTable(error)) throw error;
        if (!proceed()) return migrations.length;
        await client.executeDDL(
          "CREATE TABLE IF NOT EXISTS __migrations (id BIGINT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(255) NOT NULL, migratedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)",
        );
        pending = migrations;
      }
      if (!pending.length) return 0;

      // Migration ids are generated positive. Reserve -1 to serialize cold
      // workers sharing a ledger, with server-clock takeover after a timeout.
      const owner = `asfound-migration-lease:${randomUUID()}`;
      await client
        .prepare("INSERT IGNORE INTO __migrations (id, name) VALUES (-1, ?)")
        .bindParams(owner)
        .execute();
      await client
        .prepare(
          `UPDATE __migrations SET name = ?, migratedAt = CURRENT_TIMESTAMP
           WHERE id = -1 AND UNIX_TIMESTAMP(migratedAt) <= UNIX_TIMESTAMP() - 60`,
        )
        .bindParams(owner)
        .execute();
      const { rows: claims } = await client
        .prepare<{ name: string }>("SELECT name FROM __migrations WHERE id = -1")
        .execute();
      if (claims[0]?.name !== owner)
        return (await pendingMigrations(migrations)).length;

      try {
        // A previous owner may have checkpointed more work since the probe.
        pending = await pendingMigrations(migrations);
        let done = 0;
        for (const migration of pending) {
          if (!proceed()) break;
          await client.executeDDL(migration.statement);
          await client
            .prepare("INSERT INTO __migrations (name) VALUES (?)")
            .bindParams(migration.name)
            .execute();
          done++;
        }
        return pending.length - done;
      } finally {
        await client
          .prepare("DELETE FROM __migrations WHERE id = -1 AND name = ?")
          .bindParams(owner)
          .execute();
      }
    },
    async execute(statement, parameters) {
      const result = await client
        .prepare<unknown>(statement)
        .bindParams(...parameters)
        .execute();
      return { rows: result.rows };
    },
  };
}

interface RecordRow {
  record_json: string;
  issue_id: string | null;
  issue_key: string | null;
  ready: number | boolean;
}

export class Database {
  private schema?: { invocationId?: string; ready: Promise<void> };
  private readOnlyView = false;

  constructor(
    private readonly adapter: SqlAdapter = forgeSqlAdapter(),
    private readonly now: () => number = Date.now,
    private readonly options: {
      deferSchema?: boolean;
      invocationId?: () => string;
    } = {},
  ) {}

  readOnly(): Database {
    const view = new Database(
      {
        async migrate() {
          throw new Error("Database is read-only");
        },
        execute: async (statement, parameters) => {
          if (
            !/^\s*SELECT\b/i.test(statement) ||
            statement.includes(";") ||
            /\bFOR\s+(UPDATE|SHARE)\b|\bLOCK\s+IN\s+SHARE\s+MODE\b/i.test(
              statement,
            )
          )
            throw new Error("Database is read-only");
          return this.adapter.execute(statement, parameters);
        },
      },
      this.now,
      this.options,
    );
    view.readOnlyView = true;
    return view;
  }

  async ensureSchema(): Promise<void> {
    const invocationId = this.options.invocationId?.();
    if (!this.schema || this.schema.invocationId !== invocationId)
      this.schema = {
        invocationId,
        ready:
          this.options.deferSchema && !this.readOnlyView
            ? this.requirePreparedSchema()
            : this.initializeSchema(),
      };
    const schema = this.schema;
    try {
      await schema.ready;
    } catch (error: unknown) {
      if (this.schema === schema) this.schema = undefined;
      throw error;
    }
  }

  private async requirePreparedSchema(): Promise<void> {
    let remaining = MIGRATIONS.length;
    try {
      const { rows } = await this.adapter.execute(
        "SELECT name FROM __migrations",
        [],
      );
      if (!Array.isArray(rows))
        throw new Error("SQL migration probe did not return rows");
      const applied = new Set(
        (rows as { name: string }[]).map((row) => row.name),
      );
      remaining = MIGRATIONS.filter(({ name }) => !applied.has(name)).length;
      if (remaining === 0 && (await this.schemaVersionReady())) return;
    } catch (error: unknown) {
      if (!missingTable(error)) throw error;
    }
    throw storagePending(remaining);
  }

  private async schemaVersionReady(): Promise<boolean> {
    const { rows } = await this.adapter.execute(
      "SELECT version FROM asfound_schema WHERE version = ?",
      [4],
    );
    if (!Array.isArray(rows))
      throw new Error("SQL schema probe did not return rows");
    return rows.some(
      (row: unknown) =>
        row !== null &&
        typeof row === "object" &&
        "version" in row &&
        row.version === 4,
    );
  }

  private async initializeSchema(): Promise<void> {
    const started = this.now();
    try {
      const ready = await this.schemaVersionReady();
      if (this.readOnlyView) {
        if (!ready)
          throw new Error(
            "SQL schema version 4 is unavailable for read-only access",
          );
        return;
      }
    } catch (error) {
      if (this.readOnlyView || !missingTable(error)) throw error;
    }
    // Migration 013 is retired: its INSERT/SELECT could claim upgraded runs.
    // New inserts always have a state, so replaying this UPDATE is harmless.
    let statements = 0;
    const remaining = await this.adapter.migrate(
      MIGRATIONS,
      () =>
        statements++ < SCHEMA_STEP_STATEMENTS &&
        this.now() - started < SCHEMA_STEP_MS,
    );
    if (remaining > 0 || this.now() - started >= SCHEMA_STEP_MS)
      throw storagePending(remaining);
    await this.adapter.execute(
      `UPDATE asfound_runs SET posting_state = CASE
         WHEN comment_id IS NULL THEN 'legacy' ELSE 'posted' END
       WHERE posting_state IS NULL`,
      [],
    );
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_schema (version) VALUES (?)",
      [4],
    );
  }

  private async rows<T>(
    statement: string,
    parameters: SqlValue[],
  ): Promise<T[]> {
    await this.ensureSchema();
    const result = await this.adapter.execute(statement, parameters);
    if (!Array.isArray(result.rows))
      throw new Error("SQL query did not return rows");
    return result.rows as T[];
  }

  async getSettings(site: string): Promise<SiteSettings | undefined> {
    const [row] = await this.rows<{ settings_json: string }>(
      "SELECT settings_json FROM asfound_settings WHERE site_id = ?",
      [site],
    );
    return row === undefined
      ? undefined
      : parseSettings(JSON.parse(row.settings_json));
  }

  async getSampleEvents(
    site: string,
    standardIssueId: string,
  ): Promise<unknown | undefined> {
    const [row] = await this.rows<{ setup_json: string }>(
      "SELECT setup_json FROM asfound_sample_events WHERE site_id = ? AND standard_issue_id = ?",
      [site, standardIssueId],
    );
    return row === undefined ? undefined : JSON.parse(row.setup_json);
  }

  async putSampleEvents(
    site: string,
    standardIssueId: string,
    setup: unknown,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_sample_events (site_id, standard_issue_id, setup_json) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE setup_json = VALUES(setup_json)`,
      [site, standardIssueId, JSON.stringify(setup)],
    );
  }

  async getContainment(
    site: string,
    issueId: string,
  ): Promise<ContainmentRecord | undefined> {
    const [row] = await this.rows<{ state_json: string }>(
      "SELECT state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id = ?",
      [site, issueId],
    );
    if (!row) return undefined;
    const value = JSON.parse(row.state_json) as ContainmentRecord;
    if (
      value.version !== 1 ||
      value.lotIssueId !== issueId ||
      typeof value.lotId !== "string"
    )
      throw new Error("Stored containment identity or version is invalid.");
    return value;
  }

  async putContainment(site: string, state: ContainmentRecord): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_containment (site_id, lot_issue_id, state_json) VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE state_json = VALUES(state_json)`,
      [site, state.lotIssueId, JSON.stringify(state)],
    );
  }

  async saveSettings(site: string, settings: SiteSettings): Promise<void> {
    const value = parseSettings(settings);
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_settings (site_id, settings_json) VALUES (?, ?)
       ON DUPLICATE KEY UPDATE settings_json = VALUES(settings_json)`,
      [site, JSON.stringify(value)],
    );
  }

  /** The sample id Create persisted for this site, if any. */
  async getSampleChoice(site: string): Promise<string | undefined> {
    const [row] = await this.rows<{ sample_id: string | null }>(
      "SELECT sample_id FROM asfound_settings WHERE site_id = ?",
      [site],
    );
    return row?.sample_id ?? undefined;
  }

  async setSampleChoice(site: string, sampleId: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "UPDATE asfound_settings SET sample_id = ?, sample_creating = TRUE WHERE site_id = ?",
      [sampleId, site],
    );
  }

  async isSampleCreating(site: string): Promise<boolean> {
    const [row] = await this.rows<{ sample_creating: boolean | number }>(
      "SELECT sample_creating FROM asfound_settings WHERE site_id = ?",
      [site],
    );
    return Boolean(row?.sample_creating);
  }

  async finishSampleCreation(site: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "UPDATE asfound_settings SET sample_creating = FALSE WHERE site_id = ?",
      [site],
    );
  }

  async queueNotebookSync(
    site: string,
    projectId: string,
    revision: string | null,
    anchorIssueId: string | null,
  ): Promise<NotebookRegistration> {
    const generation = randomUUID();
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_notebook_sync (site_id, project_id, revision, anchor_issue_id, generation, pending)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE revision = VALUES(revision), anchor_issue_id = VALUES(anchor_issue_id), generation = VALUES(generation), pending = VALUES(pending)`,
      [site, projectId, revision, anchorIssueId, generation, 1],
    );
    return { projectId, revision, anchorIssueId, generation };
  }

  async pendingNotebookSync(
    site: string,
    includeAcknowledged = false,
  ): Promise<NotebookRegistration[]> {
    const rows = await this.rows<{
      project_id: string;
      revision: string | null;
      anchor_issue_id: string | null;
      generation: string;
    }>(
      `SELECT project_id, revision, anchor_issue_id, generation FROM asfound_notebook_sync WHERE site_id = ?${includeAcknowledged ? "" : " AND pending = ?"} ORDER BY project_id`,
      includeAcknowledged ? [site] : [site, 1],
    );
    return rows.map((row) => ({
      projectId: row.project_id,
      revision: row.revision,
      anchorIssueId: row.anchor_issue_id,
      generation: row.generation,
    }));
  }

  async completeNotebookSync(
    site: string,
    projectId: string,
    generation: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "UPDATE asfound_notebook_sync SET pending = ? WHERE site_id = ? AND project_id = ? AND generation = ?",
      [0, site, projectId, generation],
    );
  }

  async queueReleaseGuard(site: string, guard: ReleaseGuard): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_release_guards (site_id, issue_id, change_id, from_status) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE from_status = VALUES(from_status)`,
      [site, guard.issueId, guard.changeId, guard.from],
    );
  }

  async listReleaseGuards(site: string): Promise<ReleaseGuard[]> {
    const rows = await this.rows<{
      issue_id: string;
      change_id: string;
      from_status: string;
    }>(
      "SELECT issue_id, change_id, from_status FROM asfound_release_guards WHERE site_id = ? ORDER BY issue_id, change_id",
      [site],
    );
    return rows.map((row) => ({
      issueId: row.issue_id,
      changeId: row.change_id,
      from: row.from_status,
    }));
  }

  async completeReleaseGuard(
    site: string,
    issueId: string,
    changeId: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_release_guards WHERE site_id = ? AND issue_id = ? AND change_id = ?",
      [site, issueId, changeId],
    );
  }

  async isResetting(site: string): Promise<boolean> {
    const [row] = await this.rows<{ resetting: number | boolean }>(
      "SELECT resetting FROM asfound_settings WHERE site_id = ?",
      [site],
    );
    return row?.resetting === 1 || row?.resetting === true;
  }

  async setResetting(site: string, resetting: boolean): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "UPDATE asfound_settings SET resetting = ? WHERE site_id = ?",
      [resetting ? 1 : 0, site],
    );
  }

  async listRecords(site: string): Promise<MappedRecord[]> {
    const rows = await this.rows<RecordRow>(
      "SELECT record_json, issue_id, issue_key, ready FROM asfound_records WHERE site_id = ? ORDER BY record_kind, record_id",
      [site],
    );
    return rows.map((row) => ({
      record: parseRecord(JSON.parse(row.record_json)),
      ...(row.issue_id === null ? {} : { issueId: row.issue_id }),
      ...(row.issue_key === null ? {} : { issueKey: row.issue_key }),
      ready: row.ready === 1 || row.ready === true,
    }));
  }

  async putRecord(
    site: string,
    record: LabRecord,
    issueId?: string,
    issueKey?: string,
    ready = false,
  ): Promise<void> {
    const value = parseRecord(record);
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_records (site_id, record_kind, record_id, record_json, issue_id, issue_key, ready)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE record_json = CASE
         WHEN record_kind = VALUES(record_kind) AND record_id = VALUES(record_id)
         THEN VALUES(record_json) ELSE NULL END, issue_id = VALUES(issue_id),
         issue_key = VALUES(issue_key), ready = VALUES(ready)`,
      [
        site,
        value.kind,
        value.data.id,
        JSON.stringify(value),
        issueId ?? null,
        issueKey ?? null,
        ready ? 1 : 0,
      ],
    );
  }

  async deleteRecord(
    site: string,
    kind: LabRecord["kind"],
    id: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_records WHERE site_id = ? AND record_kind = ? AND record_id = ?",
      [site, kind, id],
    );
  }

  async listMeasurements(site: string): Promise<Measurement[]> {
    const rows = await this.rows<{ row_json: string }>(
      "SELECT row_json FROM asfound_measurements WHERE site_id = ? ORDER BY lot_issue_id, row_id",
      [site],
    );
    return rows.map((row) => parseMeasurement(JSON.parse(row.row_json)));
  }

  async putMeasurements(
    site: string,
    rows: { lotIssueId: string; row: Measurement }[],
  ): Promise<void> {
    const values = rows.map(({ lotIssueId, row }) => ({
      lotIssueId,
      row: parseMeasurement(row),
    }));
    if (values.length === 0) return;
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_measurements (site_id, lot_issue_id, row_id, row_json)
       VALUES ${values.map(() => "(?, ?, ?, ?)").join(", ")}
       ON DUPLICATE KEY UPDATE row_json = VALUES(row_json)`,
      values.flatMap(({ lotIssueId, row }) => [
        site,
        lotIssueId,
        row.id,
        JSON.stringify(row),
      ]),
    );
  }

  async listChecks(site: string): Promise<AcceptedCheck[]> {
    const rows = await this.rows<{ row_json: string }>(
      "SELECT row_json FROM asfound_checks WHERE site_id = ? ORDER BY row_id",
      [site],
    );
    return rows.map((row) => parseCheck(JSON.parse(row.row_json)));
  }

  async putChecks(site: string, checks: AcceptedCheck[]): Promise<void> {
    const values = checks.map(parseCheck);
    if (values.length === 0) return;
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_checks (site_id, row_id, row_json)
       VALUES ${values.map(() => "(?, ?, ?)").join(", ")}
       ON DUPLICATE KEY UPDATE row_json = VALUES(row_json)`,
      values.flatMap((row) => [site, row.id, JSON.stringify(row)]),
    );
  }

  async deleteCheck(site: string, id: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_checks WHERE site_id = ? AND row_id = ?",
      [site, id],
    );
  }

  async getRun(
    site: string,
    issueId: string,
    hash: string,
  ): Promise<{ report: LookBackReport; commentId?: string } | undefined> {
    const [row] = await this.rows<{
      report_json: string;
      comment_id: string | null;
    }>(
      "SELECT report_json, comment_id FROM asfound_runs WHERE site_id = ? AND issue_id = ? AND run_hash = ?",
      [site, issueId, hash],
    );
    if (row === undefined) return undefined;
    const report = JSON.parse(row.report_json) as LookBackReport;
    if (report.hash !== hash)
      throw new Error("Stored look-back hash does not match the run");
    return {
      report,
      ...(row.comment_id === null ? {} : { commentId: row.comment_id }),
    };
  }

  async listRuns(site: string, issueId: string): Promise<LookBackReport[]> {
    const rows = await this.rows<{ run_hash: string; report_json: string }>(
      "SELECT run_hash, report_json FROM asfound_runs WHERE site_id = ? AND issue_id = ? ORDER BY run_hash",
      [site, issueId],
    );
    return rows.map((row) => {
      const report = JSON.parse(row.report_json) as LookBackReport;
      if (report.hash !== row.run_hash)
        throw new Error("Stored look-back hash does not match the run");
      return report;
    });
  }

  async saveRun(
    site: string,
    issueId: string,
    report: LookBackReport,
    commentId?: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_runs (site_id, issue_id, run_hash, report_json, comment_id, posting_state) VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE report_json = VALUES(report_json), comment_id = COALESCE(VALUES(comment_id), comment_id)`,
      [
        site,
        issueId,
        report.hash,
        JSON.stringify(report),
        commentId ?? null,
        commentId === undefined ? "unposted" : "posted",
      ],
    );
  }

  async putResults(
    site: string,
    issueId: string,
    report: LookBackReport,
  ): Promise<void> {
    if (report.results.length === 0) return;
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_results (site_id, issue_id, run_hash, row_id, result_json)
       VALUES ${report.results.map(() => "(?, ?, ?, ?, ?)").join(", ")}
       ON DUPLICATE KEY UPDATE result_json = VALUES(result_json)`,
      report.results.flatMap((row) => [
        site,
        issueId,
        report.hash,
        row.measurementId,
        JSON.stringify(row),
      ]),
    );
  }

  async claimEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    owner: string,
  ): Promise<boolean> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT IGNORE INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner)
       SELECT ?, ?, ?, ? WHERE NOT EXISTS (
         SELECT 1 FROM asfound_runs WHERE site_id = ? AND issue_id = ? AND run_hash = ?
         AND posting_state = 'legacy' AND comment_id IS NULL
       )`,
      [site, issueId, hash, owner, site, issueId, hash],
    );
    const [claim] = await this.rows<{
      owner: string;
      comment_id: string | null;
    }>(
      "SELECT owner, comment_id FROM asfound_evidence_posts WHERE site_id = ? AND issue_id = ? AND run_hash = ?",
      [site, issueId, hash],
    );
    return claim?.owner === owner && claim.comment_id === null;
  }

  async listRunComments(
    site: string,
    issueId: string,
  ): Promise<{ hash: string; commentId: string }[]> {
    await this.ensureSchema();
    const rows = await this.rows<{ run_hash: string; comment_id: string }>(
      "SELECT run_hash, comment_id FROM asfound_runs WHERE site_id = ? AND issue_id = ? AND comment_id IS NOT NULL ORDER BY run_hash",
      [site, issueId],
    );
    return rows.map((row) => ({
      hash: row.run_hash,
      commentId: row.comment_id,
    }));
  }

  /** Releases this owner's claim only while it is still unacknowledged. */
  async releaseEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    owner: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_evidence_posts WHERE site_id = ? AND issue_id = ? AND run_hash = ? AND owner = ? AND comment_id IS NULL",
      [site, issueId, hash, owner],
    );
  }

  async acknowledgeEvidencePost(
    site: string,
    issueId: string,
    hash: string,
    commentId: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner, comment_id) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE comment_id = VALUES(comment_id)`,
      [site, issueId, hash, "recovered", commentId],
    );
  }

  async listEvidenceClaims(
    site: string,
    issueId: string,
  ): Promise<EvidencePostClaim[]> {
    const rows = await this.rows<{
      run_hash: string;
      owner: string;
      comment_id: string | null;
    }>(
      `SELECT run_hash, owner, comment_id FROM asfound_evidence_posts WHERE site_id = ? AND issue_id = ?
       UNION ALL
       SELECT r.run_hash, 'legacy' AS owner, r.comment_id FROM asfound_runs r
       WHERE r.site_id = ? AND r.issue_id = ? AND r.posting_state = 'legacy' AND r.comment_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM asfound_evidence_posts p
         WHERE p.site_id = r.site_id AND p.issue_id = r.issue_id AND p.run_hash = r.run_hash)
       ORDER BY run_hash`,
      [site, issueId, site, issueId],
    );
    return rows.map((row) => ({
      hash: row.run_hash,
      owner: row.owner,
      ...(row.comment_id === null ? {} : { commentId: row.comment_id }),
    }));
  }

  async addEvidenceSource(
    site: string,
    issueId: string,
    hash: string,
    receipt: string,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_evidence_sources (site_id, issue_id, run_hash, receipt) VALUES (?, ?, ?, ?)",
      [site, issueId, hash, receipt],
    );
  }

  async listEvidenceSources(
    site: string,
    issueId: string,
  ): Promise<EvidenceSource[]> {
    const rows = await this.rows<{ run_hash: string; receipt: string }>(
      "SELECT run_hash, receipt FROM asfound_evidence_sources WHERE site_id = ? AND issue_id = ? ORDER BY run_hash, receipt",
      [site, issueId],
    );
    return rows.map((row) => ({ hash: row.run_hash, receipt: row.receipt }));
  }

  async saveEvidenceInput(
    site: string,
    issueId: string,
    input: EvidenceRendererInput,
  ): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_evidence_inputs (site_id, issue_id, run_hash, receipt, headline, evidence) VALUES (?, ?, ?, ?, ?, ?)",
      [
        site,
        issueId,
        input.hash,
        input.receipt,
        input.headline,
        input.evidence,
      ],
    );
  }

  async listEvidenceInputs(
    site: string,
    issueId: string,
  ): Promise<EvidenceRendererInput[]> {
    const rows = await this.rows<{
      run_hash: string;
      receipt: string;
      headline: string;
      evidence: string;
    }>(
      "SELECT run_hash, receipt, headline, evidence FROM asfound_evidence_inputs WHERE site_id = ? AND issue_id = ? ORDER BY run_hash, receipt",
      [site, issueId],
    );
    return rows.map((row) => ({
      hash: row.run_hash,
      receipt: row.receipt,
      headline: row.headline,
      evidence: row.evidence,
    }));
  }

  async getEvidenceInput(
    site: string,
    issueId: string,
    hash: string,
    receipt: string,
  ): Promise<Pick<EvidenceRendererInput, "headline" | "evidence"> | undefined> {
    const [row] = await this.rows<{ headline: string; evidence: string }>(
      "SELECT headline, evidence FROM asfound_evidence_inputs WHERE site_id = ? AND issue_id = ? AND run_hash = ? AND receipt = ?",
      [site, issueId, hash, receipt],
    );
    return row && { headline: row.headline, evidence: row.evidence };
  }

  async saveEvidenceConfirmers(
    site: string,
    issueId: string,
    hash: string,
    accountIds: string[],
  ): Promise<void> {
    if (accountIds.length === 0) return;
    if (accountIds.some((id) => !id.trim() || id.length > 128))
      throw new Error("Invalid confirmer account id.");
    await this.ensureSchema();
    await this.adapter.execute(
      `INSERT IGNORE INTO asfound_evidence_confirmers (site_id, issue_id, run_hash, account_id)
       VALUES ${accountIds.map(() => "(?, ?, ?, ?)").join(", ")}`,
      accountIds.flatMap((id) => [site, issueId, hash, id]),
    );
  }

  async listEvidenceConfirmers(
    site: string,
    issueId: string,
  ): Promise<EvidenceConfirmer[]> {
    const rows = await this.rows<{ run_hash: string; account_id: string }>(
      "SELECT run_hash, account_id FROM asfound_evidence_confirmers WHERE site_id = ? AND issue_id = ? ORDER BY run_hash, account_id",
      [site, issueId],
    );
    return rows.map((row) => ({
      hash: row.run_hash,
      accountId: row.account_id,
    }));
  }

  /** Removes the evidence text and confirmers of a deleted work item; hash-only claims and sources stay as guards. */
  async deleteEvidence(site: string, issueId: string): Promise<void> {
    await this.ensureSchema();
    for (const table of [
      "asfound_evidence_inputs",
      "asfound_evidence_confirmers",
    ]) {
      await this.adapter.execute(
        `DELETE FROM ${table} WHERE site_id = ? AND issue_id = ?`,
        [site, issueId],
      );
    }
  }

  async acquireLease(
    site: string,
    name: string,
    owner: string,
    ttlSeconds = 300,
  ): Promise<boolean> {
    if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds <= 0)
      throw new Error("Lease lifetime must be a positive number of seconds");
    await this.ensureSchema();
    await this.adapter.execute(
      "INSERT IGNORE INTO asfound_leases (site_id, lease_name, owner, expires_at) VALUES (?, ?, ?, UNIX_TIMESTAMP() + ?)",
      [site, name, owner, ttlSeconds],
    );
    await this.adapter.execute(
      `UPDATE asfound_leases SET owner = ?, expires_at = UNIX_TIMESTAMP() + ?
       WHERE site_id = ? AND lease_name = ? AND (expires_at <= UNIX_TIMESTAMP() OR owner = ?)`,
      [owner, ttlSeconds, site, name, owner],
    );
    const rows = await this.rows<{ owner: string }>(
      "SELECT owner FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND owner = ? AND expires_at > UNIX_TIMESTAMP()",
      [site, name, owner],
    );
    return rows.length === 1;
  }

  async releaseLease(site: string, name: string, owner: string): Promise<void> {
    await this.ensureSchema();
    await this.adapter.execute(
      "DELETE FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND owner = ?",
      [site, name, owner],
    );
  }

  async probeStorage(site: string): Promise<void> {
    const owner = randomUUID();
    const name = `self-test:${owner}`;
    await this.ensureSchema();
    try {
      if (!(await this.acquireLease(site, name, owner)))
        throw new Error("SQL diagnostic write could not be read back.");
    } finally {
      await this.releaseLease(site, name, owner);
    }
    const remaining = await this.rows<{ owner: string }>(
      "SELECT owner FROM asfound_leases WHERE site_id = ? AND lease_name = ? AND owner = ?",
      [site, name, owner],
    );
    if (remaining.length !== 0)
      throw new Error("SQL diagnostic cleanup could not be verified.");
  }

  async reset(site: string): Promise<void> {
    await this.ensureSchema();
    // Keep uncertain legacy outcomes after their report rows are removed.
    await this.adapter.execute(
      `INSERT IGNORE INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner)
       SELECT site_id, issue_id, run_hash, 'legacy' FROM asfound_runs
       WHERE site_id = ? AND posting_state = 'legacy' AND comment_id IS NULL`,
      [site],
    );
    for (const table of [
      "asfound_containment",
      "asfound_results",
      "asfound_runs",
      "asfound_measurements",
      "asfound_checks",
      "asfound_sample_events",
      "asfound_records",
    ]) {
      await this.adapter.execute(`DELETE FROM ${table} WHERE site_id = ?`, [
        site,
      ]);
    }
    await this.adapter.execute(
      "UPDATE asfound_settings SET sample_id = NULL, sample_creating = FALSE WHERE site_id = ?",
      [site],
    );
    await this.setResetting(site, false);
  }
}
