import assert from "node:assert/strict";

const FIXED_UNEXPECTED =
  "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, test, type TestContext } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import { canonical, lookBack, rankChecks, type Lab } from "../../shared/engine.ts";
import {
  sampleLab,
  SAMPLE_FAILURE,
  SAMPLES,
  type Sample,
} from "../../shared/sample-lab.ts";
import { reportForCalibration } from "../src/core.ts";
import { ContainmentService, type ContainmentRecord } from "../src/containment.ts";
import { createCaseHandlers, parseCase, type CasePage, type CasePreview, type CaseView } from "../src/case-import.ts";
import { createAdminResolver, createLabResolver, createReleaseValidator } from "../src/index.ts";
import {
  Database,
  claimMigrationLedger,
  forgeSqlAdapter,
  StoragePendingError,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import {
  type LabRecord,
  type SiteSettings,
} from "../src/records.ts";
import {
  Jira,
  JiraError,
  SAMPLE_LABEL,
  commentBody,
  type JiraIssue,
  type JiraTransport,
} from "../src/jira.ts";
import { createPrivacyHandler } from "../src/privacy.ts";
import {
  LabService,
  sampleRecords as seedRecords,
  type LabView,
} from "../src/service.ts";

// These fixtures model a site created with mass-v2, the previous default sample.
const SAMPLE_FAILURE_ID = SAMPLES["mass-v2"].failureId;
const sampleRecords = (sample: Sample = SAMPLES["mass-v2"]) =>
  seedRecords(sample);

class MemorySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly calls: { statement: string; parameters: SqlValue[] }[] = [];
  readonly migrations = new Set<string>();
  readonly executedMigrations: string[] = [];
  readonly migrationStatements: SqlMigration[] = [];
  migrationCalls = 0;
  migrationLimit?: number;
  /** When set, each DDL statement takes this long on `clock` and honours `proceed`. */
  ddlMs?: number;
  clock = 0;
  /** The `clock` time each DDL statement started. */
  readonly ddl: number[] = [];
  overlapMigrations = false;
  now = 1_800_000_000;
  failMigration?: string;
  failBeforeQuery?: string;
  failAfterQuery?: string;
  probeError?: Error;
  beforeQuery?: (statement: string) => Promise<void>;

  constructor() {
    this.db.function("UNIX_TIMESTAMP", () => this.now);
  }

  async migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
  ): Promise<number> {
    this.migrationStatements.push(...migrations);
    this.migrationCalls++;
    const call = this.migrationCalls;
    const history = new Set(this.migrations);
    for (const migration of migrations.slice(0, this.migrationLimit)) {
      if (this.ddlMs !== undefined) {
        if (this.migrations.has(migration.name)) continue;
        if (!proceed()) break;
        this.ddl.push(this.clock);
        this.clock += this.ddlMs;
      }
      if (this.overlapMigrations)
        for (let i = 0; i < call * call * 10; i++)
          await new Promise((r) => setImmediate(r));
      if (
        (this.overlapMigrations ? history : this.migrations).has(migration.name)
      )
        continue;
      assert.doesNotMatch(
        migration.statement,
        /FOREIGN KEY|\bBEGIN\b|\bCOMMIT\b/,
      );
      const column = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) /.exec(
        migration.statement,
      );
      if (
        !column ||
        !this.db
          .prepare(`PRAGMA table_info(${column[1]})`)
          .all()
          .some((row) => row.name === column[2])
      ) {
        let sql = migration.statement
          .replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (")
          .replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN");
        if (this.migrationLimit !== undefined) {
          sql = sql
            .replace(/,\s*sample_id VARCHAR\(64\) NULL/g, "")
            .replace(/,\s*sample_creating BOOLEAN NOT NULL DEFAULT FALSE/g, "")
            .replace(/,\s*sample_operation VARCHAR\(36\) NULL/g, "")
            .replace(/,\s*posting_state VARCHAR\(16\) NULL/g, "");
        }
        this.db.exec(sql);
      }
      this.executedMigrations.push(migration.name);
      if (this.failMigration === migration.name) {
        this.failMigration = undefined;
        throw new Error("Migration acknowledgement interrupted");
      }
      this.migrations.add(migration.name);
      if (this.migrationLimit === undefined) {
        for (const implied of migration.impliedApplied ?? []) {
          this.migrations.add(implied);
        }
      }
    }
    if (this.migrationLimit !== undefined)
      throw new Error("Historical schema prefix installed");
    return migrations.filter((migration) => !this.migrations.has(migration.name))
      .length;
  }

  async execute(
    statement: string,
    parameters: SqlValue[],
  ): Promise<{ rows: unknown }> {
    this.calls.push({ statement, parameters: [...parameters] });
    if (/\bLIMIT \?/i.test(statement))
      throw new ForgeSQLAPIError(
        { status: 400, statusText: "Bad Request" },
        {
          code: "SQL_EXECUTION_ERROR",
          message: "Incorrect arguments to LIMIT",
          context: { debug: { code: "ER_WRONG_ARGUMENTS", errno: 1210, sqlState: "HY000" } },
        },
      );
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.migrations].map((name) => ({ name })) };
    if (!/^\s*(SELECT|INSERT|UPDATE|DELETE)\b/i.test(statement))
      throw new Error(
        "DML endpoint accepts only SELECT, INSERT, UPDATE and DELETE",
      );
    await this.beforeQuery?.(statement);
    const table = /(?:FROM|INTO) (asfound_schema|asfound_release_guards|asfound_settings)\b/.exec(
      statement,
    )?.[1];
    if (table) {
      if (table === "asfound_schema" && this.probeError) throw this.probeError;
      if (
        !this.db
          .prepare("SELECT name FROM sqlite_master WHERE name = ?")
          .get(table)
      ) {
        throw new ForgeSQLAPIError(
          { status: 400, statusText: "Bad Request" },
          {
            code: "SQL_EXECUTION_ERROR",
            message: "Table does not exist",
            context: {
              debug: {
                code: "ER_NO_SUCH_TABLE",
                errno: 1146,
                sqlState: "42S02",
              },
            },
          },
        );
      }
    }
    if (this.failBeforeQuery && statement.includes(this.failBeforeQuery)) {
      this.failBeforeQuery = undefined;
      throw new Error("SQL request interrupted");
    }
    const translated = statement
      .replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO")
      .replace("ON DUPLICATE KEY UPDATE", "ON CONFLICT DO UPDATE SET")
      .replace(/VALUES\((\w+)\)/g, "excluded.$1");
    const statementHandle = this.db.prepare(translated);
    const rows = translated.startsWith("UPDATE asfound_imported_cases")
      ? { affectedRows: Number(statementHandle.run(...parameters).changes) }
      : statementHandle.all(...parameters);
    if (this.failAfterQuery && statement.includes(this.failAfterQuery)) {
      this.failAfterQuery = undefined;
      throw new Error("SQL acknowledgement interrupted");
    }
    return { rows };
  }
}

const stores: MemorySql[] = [];

function fixture() {
  const adapter = new MemorySql();
  stores.push(adapter);
  return { adapter, database: new Database(adapter) };
}

async function earlierSchema(count: number) {
  const { adapter, database } = fixture();
  adapter.migrationLimit = count;
  await assert.rejects(
    database.ensureSchema(),
    /Historical schema prefix installed/,
  );
  adapter.migrationLimit = undefined;
  adapter.db.prepare("INSERT INTO asfound_schema (version) VALUES (?)").run(4);
  return adapter;
}

function legacyRun(
  adapter: MemorySql,
  site: string,
  issueId: string,
  commentId?: string,
) {
  adapter.db
    .prepare(
      "INSERT INTO asfound_runs (site_id, issue_id, run_hash, report_json, comment_id) VALUES (?, ?, ?, ?, ?)",
    )
    .run(site, issueId, report.hash, JSON.stringify(report), commentId ?? null);
}

afterEach(() => {
  for (const adapter of stores.splice(0)) adapter.db.close();
});

const lab = sampleLab();
const settings: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10002",
  policy: "step",
  writeBack: "system",
  recordsMode: "jira",
};
const record: LabRecord = {
  version: 1,
  kind: "instrument",
  sample: true,
  data: lab.instruments[0],
};
const report = lookBack(lab, SAMPLE_FAILURE, "step");
const measurements = lab.measurements.map((row) => ({
  lotIssueId: `LOT-${row.lot}`,
  row,
}));

test("R8-D: the DML adapter rejects DDL before SQLite executes it", async () => {
  const { adapter, database } = fixture();
  for (const statement of [
    "CREATE TABLE forbidden (id INTEGER)",
    "ALTER TABLE forbidden ADD COLUMN value INTEGER",
    "DROP TABLE forbidden",
  ])
    await assert.rejects(adapter.execute(statement, []), /DML endpoint/);
  assert.equal(
    adapter.db
      .prepare("SELECT name FROM sqlite_master WHERE name = 'forbidden'")
      .all().length,
    0,
  );
  await database.ensureSchema();
  assert.ok(
    adapter.migrationStatements.every(({ statement }) =>
      /^(CREATE|ALTER)\b/.test(statement),
    ),
  );
  assert.ok(
    adapter.calls.every(
      ({ statement }) =>
        /^\s*(SELECT|INSERT|UPDATE|DELETE)\b/.test(statement) ||
        /forbidden/.test(statement),
    ),
  );
  assert.ok(
    adapter.calls.every(
      ({ statement }) => !statement.includes("asfound_leases"),
    ),
  );
});

test("R8-D: a delayed legacy backfill cannot claim a new upgraded run", async () => {
  const { adapter, database } = fixture();
  await database.ensureSchema();
  const backfill = adapter.calls.find(({ statement }) =>
    /^UPDATE asfound_runs SET posting_state/.test(statement),
  )?.statement;
  assert.ok(backfill);
  await database.saveRun("site-a", "100", report);
  assert.equal(
    adapter.db.prepare("SELECT posting_state FROM asfound_runs").get()
      ?.posting_state,
    "unposted",
  );
  await adapter.execute(backfill, []);
  assert.deepEqual(await database.listEvidenceClaims("site-a", "100"), []);
  assert.equal(
    await database.claimEvidencePost("site-a", "100", report.hash, "owner"),
    true,
  );
});

test("R8-D: a completed 013/014 history and stale migration lease cannot block upgrade", async () => {
  const adapter = await earlierSchema(13);
  adapter.migrations.add("asfound_013_legacy_evidence_claims");
  legacyRun(adapter, "site-a", "100");
  adapter.db
    .prepare(
      "INSERT INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner) VALUES (?, ?, ?, ?)",
    )
    .run("site-a", "100", report.hash, "legacy");
  adapter.db
    .prepare(
      "INSERT INTO asfound_leases (site_id, lease_name, owner, expires_at) VALUES (?, ?, ?, ?)",
    )
    .run("", "schema-migration", "dead-worker", adapter.now + 120);
  const upgraded = new Database(adapter);
  await upgraded.ensureSchema();
  assert.equal(adapter.migrations.size, 28);
  assert.deepEqual(adapter.executedMigrations.slice(-14), [
    "asfound_015_run_posting_state",
    "asfound_016_evidence_confirmers",
    "asfound_017_release_guards",
    "asfound_018_sample_events",
    "asfound_019_sample_choice",
    "asfound_020_sample_creating",
    "asfound_021_sample_operation",
    "asfound_023_privacy_accounts",
    "asfound_024_property_cleanup",
    "asfound_025_privacy_reset_targets",
    "asfound_026_privacy_progress",
    "asfound_027_lot_customer_conflicts",
    "asfound_022_imported_cases",
    "asfound_028_case_review_bindings",
  ]);
  assert.ok(
    !adapter.executedMigrations.includes("asfound_013_legacy_evidence_claims"),
  );
  assert.ok(
    adapter.calls.every(
      ({ statement }) => !statement.includes("asfound_leases"),
    ),
  );
  await upgraded.saveRun("site-a", "100", report);
  await new Database(adapter).ensureSchema();
  assert.equal(
    await upgraded.claimEvidencePost("site-a", "100", report.hash, "owner"),
    false,
  );
  assert.deepEqual(await upgraded.listEvidenceClaims("site-a", "100"), [
    { hash: report.hash, owner: "legacy" },
  ]);
  await upgraded.saveRun("site-a", "200", report);
  assert.equal(
    await upgraded.claimEvidencePost("site-a", "200", report.hash, "owner"),
    true,
  );
});

test("R8-D: posting-state DDL replays after a lost checkpoint without changing run states", async () => {
  const adapter = await earlierSchema(13);
  legacyRun(adapter, "site-a", "100");
  adapter.failMigration = "asfound_015_run_posting_state";
  const upgraded = new Database(adapter);
  await assert.rejects(
    upgraded.ensureSchema(),
    /Migration acknowledgement interrupted/,
  );
  assert.equal(adapter.migrations.size, 13);
  assert.equal(
    adapter.db.prepare("SELECT posting_state FROM asfound_runs").get()
      ?.posting_state,
    null,
  );
  await upgraded.ensureSchema();
  await upgraded.saveRun("site-a", "100", report);
  await upgraded.saveRun("site-a", "200", report);
  await new Database(adapter).ensureSchema();
  assert.deepEqual(
    adapter.db
      .prepare("SELECT posting_state FROM asfound_runs ORDER BY issue_id")
      .all()
      .map((row) => row.posting_state),
    ["legacy", "unposted"],
  );
  assert.equal(
    adapter.executedMigrations.filter(
      (name) => name === "asfound_015_run_posting_state",
    ).length,
    2,
  );
  assert.equal(
    await upgraded.claimEvidencePost("site-a", "100", report.hash, "owner"),
    false,
  );
  assert.equal(
    await upgraded.claimEvidencePost("site-a", "200", report.hash, "owner"),
    true,
  );
});

for (const interruption of ["before", "after"] as const) {
  test(`R8-D: reset preserves legacy guards when claim persistence fails ${interruption} execution`, async () => {
    const adapter = await earlierSchema(12);
    legacyRun(adapter, "site-a", "100");
    legacyRun(adapter, "site-b", "100");
    const upgraded = new Database(adapter);
    await upgraded.ensureSchema();
    await upgraded.saveRun("site-a", "200", report);
    if (interruption === "before")
      adapter.failBeforeQuery = "INSERT IGNORE INTO asfound_evidence_posts";
    else adapter.failAfterQuery = "INSERT IGNORE INTO asfound_evidence_posts";
    await assert.rejects(upgraded.reset("site-a"), /SQL .* interrupted/);
    assert.ok(await upgraded.getRun("site-a", "100", report.hash));
    await new Database(adapter).reset("site-a");
    assert.equal(
      await upgraded.getRun("site-a", "100", report.hash),
      undefined,
    );
    assert.deepEqual(await upgraded.listEvidenceClaims("site-a", "100"), [
      { hash: report.hash, owner: "legacy" },
    ]);
    assert.deepEqual(await upgraded.listEvidenceClaims("site-b", "100"), [
      { hash: report.hash, owner: "legacy" },
    ]);
    assert.equal(
      await upgraded.claimEvidencePost("site-a", "100", report.hash, "owner"),
      false,
    );
    assert.equal(
      await upgraded.claimEvidencePost("site-a", "200", report.hash, "owner"),
      true,
    );
  });
}

test("R8 durable evidence claims grant one POST across owners, restarts, sites and reset", async () => {
  const { adapter, database } = fixture();
  type Claims = {
    claimEvidencePost(
      site: string,
      issue: string,
      hash: string,
      owner: string,
    ): Promise<boolean>;
    acknowledgeEvidencePost(
      site: string,
      issue: string,
      hash: string,
      comment: string,
    ): Promise<void>;
    listEvidenceClaims(
      site: string,
      issue: string,
    ): Promise<{ hash: string; owner: string; commentId?: string }[]>;
  };
  const claims = database as Database & Claims;
  assert.deepEqual(
    await Promise.all([
      claims.claimEvidencePost("site-a", "100", report.hash, "owner-a"),
      claims.claimEvidencePost("site-a", "100", report.hash, "owner-b"),
    ]),
    [true, false],
  );
  adapter.now += 10000;
  const restarted = new Database(adapter) as Database & Claims;
  assert.equal(
    await restarted.claimEvidencePost("site-a", "100", report.hash, "owner-c"),
    false,
  );
  assert.equal(
    await restarted.claimEvidencePost("site-b", "100", report.hash, "owner-c"),
    true,
  );
  assert.equal(
    await restarted.claimEvidencePost("site-a", "101", report.hash, "owner-c"),
    true,
  );
  await restarted.acknowledgeEvidencePost(
    "site-a",
    "100",
    report.hash,
    "comment-1",
  );
  await restarted.reset("site-a");
  assert.deepEqual(await restarted.listEvidenceClaims("site-a", "100"), [
    { hash: report.hash, owner: "owner-a", commentId: "comment-1" },
  ]);
  assert.equal(
    await restarted.claimEvidencePost("site-a", "100", report.hash, "owner-d"),
    false,
  );
});

test("R8 an interrupted atomic claim never grants a new owner permission to retry POST", async () => {
  const { adapter, database } = fixture();
  type Claims = {
    claimEvidencePost(
      site: string,
      issue: string,
      hash: string,
      owner: string,
    ): Promise<boolean>;
  };
  const claims = database as Database & Claims;
  adapter.failAfterQuery = "INSERT IGNORE INTO asfound_evidence_posts";
  await assert.rejects(
    claims.claimEvidencePost("site-a", "100", report.hash, "owner-a"),
    /acknowledgement interrupted/,
  );
  assert.equal(
    await (new Database(adapter) as Database & Claims).claimEvidencePost(
      "site-a",
      "100",
      report.hash,
      "owner-b",
    ),
    false,
  );
});

describe("Forge SQL schema and bound queries", () => {
  test("cold database instances check pending migrations without rerunning completed statements", async () => {
    const { adapter, database } = fixture();
    await database.ensureSchema();
    const cold = new Database(adapter);
    await Promise.all([cold.ensureSchema(), cold.ensureSchema()]);
    assert.equal(adapter.migrationCalls, 2);
    assert.equal(adapter.executedMigrations.length, 23);
    assert.deepEqual(await cold.listRecords("site-a"), []);
  });

  test("coalesces concurrent migrations, caches success, and retries an interrupted migration", async () => {
    const { adapter, database } = fixture();
    adapter.failMigration = "asfound_003_measurements";
    await assert.rejects(
      database.ensureSchema(),
      /Migration acknowledgement interrupted/,
    );
    assert.equal(adapter.executedMigrations.length, 3);
    assert.equal(adapter.migrations.size, 5);
    await Promise.all([
      database.ensureSchema(),
      database.ensureSchema(),
      database.ensureSchema(),
    ]);
    assert.equal(adapter.migrationCalls, 2);
    assert.equal(adapter.migrations.size, 27);
    await database.ensureSchema();
    assert.equal(adapter.migrationCalls, 2);
    assert.equal((await database.listRecords("site-a")).length, 0);
  });

  test("does not mark schema ready when the final migration acknowledgement is interrupted", async () => {
    const { adapter, database } = fixture();
    adapter.failMigration = "asfound_012_evidence_sources";
    await assert.rejects(
      database.ensureSchema(),
      /Migration acknowledgement interrupted/,
    );
    assert.equal(adapter.executedMigrations.length, 12);
    assert.equal(adapter.migrations.size, 15);
    assert.deepEqual(
      adapter.db.prepare("SELECT version FROM asfound_schema").all(),
      [],
    );
    await new Database(adapter).ensureSchema();
    assert.equal(adapter.migrationCalls, 2);
    assert.equal(adapter.migrations.size, 27);
    assert.equal(
      adapter.db.prepare("SELECT version FROM asfound_schema").all().length,
      1,
    );
  });

  test("schema probes propagate transport, permission, syntax and unstructured failures without attempting DDL", async () => {
    for (const error of [
      new Error("Transport unavailable"),
      new Error("Table does not exist"),
      new ForgeSQLAPIError(
        { status: 403, statusText: "Forbidden" },
        {
          code: "SQL_EXECUTION_ERROR",
          message: "Permission denied",
          context: {
            debug: { code: "ER_TABLEACCESS_DENIED_ERROR", errno: 1142 },
          },
        },
      ),
      new ForgeSQLAPIError(
        { status: 400, statusText: "Bad Request" },
        {
          code: "SQL_EXECUTION_ERROR",
          message: "Parse failed",
          context: { debug: { code: "ER_PARSE_ERROR", errno: 1064 } },
        },
      ),
      new ForgeSQLAPIError(
        { status: 400, statusText: "Bad Request" },
        {
          code: "SQL_EXECUTION_ERROR",
          message: "Missing structured details",
          context: { debug: "ER_NO_SUCH_TABLE" },
        },
      ),
      new ForgeSQLAPIError(
        { status: 500, statusText: "Internal Server Error" },
        {
          code: "UNKNOWN_ERROR",
          message: "Unavailable",
          context: { debug: { code: "ER_NO_SUCH_TABLE", errno: 1146 } },
        },
      ),
    ]) {
      const { adapter, database } = fixture();
      adapter.probeError = error;
      await assert.rejects(
        database.ensureSchema(),
        (thrown) => thrown === error,
      );
      assert.equal(adapter.migrationCalls, 0);
      adapter.probeError = undefined;
      await database.ensureSchema();
      assert.equal(adapter.migrationCalls, 1);
    }
  });

  test("keeps settings, identical domain ids and issue mappings isolated by site", async () => {
    const { database } = fixture();
    assert.equal(await database.getSettings("site-a"), undefined);
    await database.saveSettings("site-a", settings);
    await database.saveSettings("site-b", {
      ...settings,
      policy: "bounded",
      recordsMode: "forge-storage",
    });
    await database.putRecord("site-a", record, "100", "LAB-1");
    await database.putRecord("site-b", record, "100", "OTHER-1", true);
    assert.deepEqual(await database.getSettings("site-a"), settings);
    assert.equal(
      (await database.getSettings("site-b"))?.recordsMode,
      "forge-storage",
    );
    assert.deepEqual(await database.listRecords("site-a"), [
      { record, issueId: "100", issueKey: "LAB-1", ready: false },
    ]);
    assert.deepEqual(await database.listRecords("site-b"), [
      { record, issueId: "100", issueKey: "OTHER-1", ready: true },
    ]);
    await database.deleteRecord("site-a", record.kind, record.data.id);
    assert.deepEqual(await database.listRecords("site-a"), []);
    assert.equal((await database.listRecords("site-b")).length, 1);
  });

  test("persists a create intent, then its Jira id, then its completed links", async () => {
    const { database } = fixture();
    await database.putRecord("site-a", record);
    assert.deepEqual(await database.listRecords("site-a"), [
      { record, ready: false },
    ]);
    await database.putRecord("site-a", record, "100", "LAB-1");
    assert.equal((await database.listRecords("site-a"))[0].ready, false);
    await database.putRecord("site-a", record, "100", "LAB-1", true);
    assert.deepEqual(await database.listRecords("site-a"), [
      { record, issueId: "100", issueKey: "LAB-1", ready: true },
    ]);
    await database.putRecord("site-b", record, undefined, undefined, true);
    assert.deepEqual(await database.listRecords("site-b"), [
      { record, ready: true },
    ]);
  });

  test("rejects mapping a different sample identity to an already mapped Jira issue", async () => {
    const { database } = fixture();
    const different: LabRecord = {
      ...record,
      data: { ...record.data, id: "ANOTHER-STANDARD" },
    };
    await database.putRecord("site-a", record, "100", "LAB-1", true);
    await assert.rejects(
      database.putRecord("site-a", different, "100", "LAB-1", true),
    );
    assert.deepEqual(await database.listRecords("site-a"), [
      { record, issueId: "100", issueKey: "LAB-1", ready: true },
    ]);
  });

  test("binds hostile strings as data and includes site in every data query", async () => {
    const { adapter, database } = fixture();
    const site = "site-a' OR 1=1 --";
    await database.saveSettings(site, settings);
    await database.putRecord(site, record, "100", "LAB-1", true);
    await database.putMeasurements(site, measurements.slice(0, 1));
    await database.putChecks(site, lab.checks!);
    await database.saveRun(site, "100", report);
    await database.putResults(site, "100", report);
    await database.acquireLease(site, "sample", "owner");
    await database.releaseLease(site, "sample", "owner");
    assert.deepEqual(await database.getSettings("site-b"), undefined);
    assert.deepEqual(await database.listRecords("site-b"), []);
    assert.equal((await database.listMeasurements(site)).length, 1);
    assert.equal((await database.listChecks(site)).length, 1);
    assert.equal(
      (await database.getRun(site, "100", report.hash))?.report.hash,
      report.hash,
    );
    await database.reset(site);
    for (const call of adapter.calls) {
      assert.doesNotMatch(call.statement, /site-a'|OR 1=1/);
      if (call.statement.includes("asfound_schema")) continue;
      if (call.statement.includes("asfound_case_review_bindings") &&
          call.parameters.some((parameter) => parameter === "migration:ready:v2" || parameter === "migration:cursor:v2"))
        continue;
      if (call.statement.includes("WHERE (site_id, project_id, case_key) > (?, ?, ?)")) {
        assert.deepEqual(call.parameters, ["", "", ""]);
        assert.match(call.statement, /\bLIMIT 50\b/);
        continue;
      }
      if (/^UPDATE asfound_runs SET posting_state/.test(call.statement)) {
        assert.match(call.statement, /WHERE posting_state IS NULL$/);
        assert.deepEqual(call.parameters, []);
        continue;
      }
      if (call.statement.startsWith("UPDATE asfound_settings SET sample_operation")) {
        assert.match(call.statement, /WHERE sample_creating = TRUE AND sample_operation IS NULL$/);
        assert.match(String(call.parameters[0]), /^[a-f0-9-]{36}$/);
        continue;
      }
      assert.match(call.statement, /site_id/);
      assert.ok(
        call.parameters.includes(site) || call.parameters.includes("site-b"),
      );
      assert.doesNotMatch(call.statement, /\bBEGIN\b|\bCOMMIT\b/);
    }
  });
});

describe("W1 cold database preparation", () => {
  test("an opening request observes cold storage and an interrupted upgrade without running DDL", async () => {
    const adapter = new MemorySql();
    stores.push(adapter);
    adapter.ddlMs = 1500;
    const opening = new Database(adapter, () => adapter.clock, {
      deferSchema: true,
    });
    const preparation = new Database(adapter, () => adapter.clock);

    await assert.rejects(opening.getSettings("site-a"), /0 of 23/);
    assert.equal(adapter.migrationCalls, 0);
    await assert.rejects(preparation.ensureSchema(), /7 of 23/);
    await assert.rejects(opening.getSettings("site-a"), /7 of 23/);
    assert.equal(adapter.migrationCalls, 1);
    await assert.rejects(preparation.ensureSchema(), /14 of 23/);
    await assert.rejects(preparation.ensureSchema(), /21 of 23/);
    await preparation.ensureSchema();
    assert.equal(await opening.getSettings("site-a"), undefined);
    assert.equal(adapter.migrationCalls, 4);
  });

  test("a previous schema version remains pending until sample setup columns are prepared", async () => {
    const adapter = await earlierSchema(17);
    const opening = new Database(adapter, Date.now, { deferSchema: true });
    await assert.rejects(opening.getSettings("site-a"), /13 of 23/);
    assert.equal(adapter.migrationCalls, 1);
    await new Database(adapter).ensureSchema();
    assert.equal(await opening.getSampleChoice("site-a"), undefined);
    assert.equal(await opening.isSampleCreating("site-a"), false);
  });

  test("release validation distinguishes held and unheld lots while case and privacy migrations are pending", async () => {
    const adapter = await earlierSchema(20);
    adapter.db.exec("UPDATE asfound_schema SET version = 5");
    const site = "site-a";
    const configured = { ...settings, releaseStatus: "Quality released" };
    adapter.db.prepare("INSERT INTO asfound_settings (site_id, settings_json) VALUES (?, ?)")
      .run(site, JSON.stringify(configured));
    const lot = sampleRecords().find((entry) => entry.kind === "lot")!;
    adapter.db.prepare("INSERT INTO asfound_records (site_id, record_kind, record_id, record_json, issue_id, ready) VALUES (?, ?, ?, ?, ?, ?)")
      .run(site, lot.kind, lot.data.id, JSON.stringify(lot), "100", 1);
    adapter.db.prepare("INSERT INTO asfound_containment (site_id, lot_issue_id, state_json) VALUES (?, ?, ?)")
      .run(site, "101", JSON.stringify({
        version: 1,
        lotId: "held-lot",
        lotIssueId: "101",
        hold: {
          calibrationIssueId: "300",
          hash: report.hash,
          revision: "saved-revision",
          generation: "saved-generation",
          by: "first-reviewer",
          ready: true,
        },
      }));
    const database = new Database(adapter, Date.now, { deferSchema: true });
    const jira = new Jira(async (path) => {
      assert.match(path, /^\/rest\/api\/3\/issue\/100\?/);
      return Response.json({ fields: { labels: [] } });
    });
    const containment = new ContainmentService(database, jira, {
      async panelUnderLease() {
        return {
          settings: configured,
          lab,
          revision: "saved-revision",
          records: [],
          failures: [],
          lots: [],
          report: null,
          reports: null,
        };
      },
    });
    const validate = createReleaseValidator({
      appContext: () => ({}),
      jira: { status: async (id) => ({ name: id === "200" ? "Quality released" : "In review" }) },
      containment,
    });
    const transition = (issueId: string, targetId: string) => validate({
      context: { cloudId: site },
      issue: { id: issueId },
      transition: { to: { id: targetId } },
    });
    const unrelated = await transition("101", "201");
    const unheld = await transition("100", "200");
    const held = await transition("101", "200");
    assert.deepEqual([unrelated.result, unheld.result, held.result], [true, true, false]);
    assert.equal(held.errorMessage,
      "No current approval covers this lot. If the lot panel shows Hold or Repair hold, use it. Then a different person chooses Approve release.");

    const readOnly = database.readOnly();
    assert.deepEqual(await readOnly.getSettings(site), configured);
    await assert.rejects(readOnly.getImportedCase(site, settings.projectId, "case-a"), StoragePendingError);
    await assert.rejects(database.listImportedCases(site, settings.projectId), StoragePendingError);
    assert.equal(adapter.migrationCalls, 1);
    assert.equal(adapter.calls.some(({ statement }) => statement.includes("FROM asfound_imported_cases")), false);

    await new Database(adapter).ensureSchema();
    assert.equal(await readOnly.getImportedCase(site, settings.projectId, "case-a"), undefined);
    assert.deepEqual(await transition("100", "200"), { result: true });

    adapter.db.exec("DROP TABLE asfound_containment");
    const missingCoreTable = await transition("100", "200");
    assert.equal(missingCoreTable.result, false);
    assert.match(missingCoreTable.errorMessage!, /could not verify current evidence/);
  });

  test("an upgraded site waits for the privacy schema before saving new actor identities", async () => {
    const adapter = await earlierSchema(20);
    adapter.db.exec("UPDATE asfound_schema SET version = 5");
    const database = new Database(adapter, Date.now, { deferSchema: true });
    const state = {
      version: 1 as const,
      lotId: "LOT-01",
      lotIssueId: "100",
      hold: {
        calibrationIssueId: "200",
        hash: report.hash,
        revision: "saved-revision",
        generation: "saved-generation",
        by: "first-reviewer",
        ready: true,
      },
    };
    const hold = () => database.putContainment("site-a", state);
    const confirm = () => database.saveEvidenceConfirmers("site-a", "200", report.hash, ["second-reviewer"]);
    await assert.rejects(hold, StoragePendingError);
    await assert.rejects(confirm, StoragePendingError);
    assert.equal(await database.getContainment("site-a", "100"), undefined);
    assert.deepEqual(await database.listEvidenceConfirmers("site-a", "200"), []);
    await new Database(adapter).ensureSchema("core");
    await hold();
    await confirm();
    assert.deepEqual(
      (await database.privacyAccounts("site-a")).map(({ accountId }) => accountId),
      ["first-reviewer", "second-reviewer"],
    );
  });

  test("onset attribution is tracked and erased while the approved date survives", async () => {
    const { adapter, database } = fixture();
    const site = "site-a";
    const key = "asfound-onset:calibration";
    const source = { date: "2026-07-14T09:00:00.000Z", issueId: "200", issueKey: "LAB-2" };
    const state: ContainmentRecord = {
      version: 1,
      lotId: "onset",
      lotIssueId: key,
      onset: {
        proposal: { ...source, generation: "proposal", summary: "Dated event", by: "first-reviewer" },
        applied: { ...source, proposedBy: "first-reviewer", approvedBy: "second-reviewer" },
        approval: { generation: "proposal", baseRevision: "before", fixtureRevision: "after", phase: "hold" },
      },
    };
    await database.putContainment(site, state);
    await database.putContainment("site-b", state);
    assert.deepEqual((await database.duePrivacyAccounts(site, Date.now())).map(({ accountId }) => accountId), [
      "first-reviewer", "second-reviewer",
    ]);

    await database.recordPrivacyReport(site, "second-reviewer", 1, "closed");
    const scrubbed = {
      applied: { ...source, proposedBy: "first-reviewer", approvedBy: "asfound-erased-holder" },
    };
    const cold = new Database(adapter);
    assert.deepEqual((await cold.getContainment(site, key))?.onset, scrubbed);
    await assert.rejects(cold.putContainment(site, state), /privacy request/);
    await cold.erasePersonalData(site, "second-reviewer");
    assert.deepEqual((await cold.getContainment(site, key))?.onset, scrubbed);
    assert.deepEqual(await cold.getContainment("site-b", key), state);

    await cold.recordPrivacyReport(site, "first-reviewer", 1, "updated");
    await cold.erasePersonalData(site, "first-reviewer");
    assert.deepEqual((await cold.getContainment(site, key))?.onset?.applied, {
      ...source, proposedBy: "asfound-erased-holder", approvedBy: "asfound-erased-holder",
    });
    assert.deepEqual(await cold.privacyAccounts(site), []);
  });

  for (const change of ["applied", "reversal"] as const) {
    test(`onset ${change} rationale and both actors are erased from durable storage while its revision survives`, async () => {
      const { adapter, database } = fixture();
      const site = "site-a";
      const key = "asfound-onset:calibration";
      const proposedBy = `${change}-proposer`;
      const approvedBy = `${change}-approver`;
      const rationale = `Written reason from ${proposedBy}`;
      const source = { date: "2026-07-14T09:00:00.000Z", issueId: "200", issueKey: "LAB-2" };
      const state: ContainmentRecord = {
        version: 1,
        lotId: "onset",
        lotIssueId: key,
        onset: {
          revision: `${change}-technical-generation`,
          ...(change === "applied"
            ? { applied: { ...source, proposedBy, approvedBy, rationale } }
            : { reversal: { proposedBy, approvedBy, rationale } }),
          approval: { generation: "approved-generation", baseRevision: "before", phase: "complete" },
        },
      };
      await database.putContainment(site, state);
      await database.putContainment("site-b", state);
      assert.deepEqual(
        (await database.duePrivacyAccounts(site, Date.now())).map(({ accountId }) => accountId),
        [approvedBy, proposedBy],
      );
      assert.deepEqual(await new Database(adapter).getContainment(site, key), state);

      // Reconstruct the privacy census from persisted containment, as on an older installation.
      adapter.db.prepare("DELETE FROM asfound_privacy_accounts WHERE site_id = ?").run(site);
      assert.deepEqual(
        (await new Database(adapter).privacyAccounts(site)).map(({ accountId }) => accountId),
        [approvedBy, proposedBy],
      );

      for (const accountId of [approvedBy, proposedBy]) {
        const cold = new Database(adapter);
        await cold.recordPrivacyReport(site, accountId, 1, "closed");
        await assert.rejects(cold.putContainment(site, state), /privacy request/);
        assert.equal(await cold.erasePersonalData(site, accountId), true);
        const persisted = adapter.db.prepare(
          "SELECT state_json FROM asfound_containment WHERE site_id = ? AND lot_issue_id = ?",
        ).get(site, key);
        assert.ok(persisted);
        assert.doesNotMatch(String(persisted.state_json), new RegExp(accountId));
        const reopened = await new Database(adapter).getContainment(site, key);
        assert.equal(reopened?.onset?.revision, state.onset!.revision);
        const attribution = reopened?.onset?.[change];
        assert.ok(attribution);
        assert.equal(attribution.approvedBy, "asfound-erased-holder");
        assert.equal(attribution.proposedBy, accountId === proposedBy ? "asfound-erased-holder" : proposedBy);
        assert.equal(attribution.rationale, accountId === proposedBy ? undefined : rationale);
        if (change === "applied") assert.deepEqual(reopened?.onset?.applied, {
          ...source,
          proposedBy: attribution.proposedBy,
          approvedBy: "asfound-erased-holder",
          ...(accountId === proposedBy ? {} : { rationale }),
        });
        assert.deepEqual(await new Database(adapter).getContainment("site-b", key), state);
      }
      assert.deepEqual(await new Database(adapter).privacyAccounts(site), []);
    });
  }

  test("core preparation can finish while optional case DDL fails", async () => {
    const adapter = await earlierSchema(20);
    adapter.failMigration = "asfound_022_imported_cases";
    const database = new Database(adapter, Date.now, { deferSchema: true });
    const preparation = new Database(adapter);
    await assert.rejects(database.getSettings("site-a"), StoragePendingError);
    await preparation.ensureSchema("core");
    assert.equal(await database.getSettings("site-a"), undefined);
    await assert.rejects(preparation.ensureSchema(), /Migration acknowledgement interrupted/);
    await assert.rejects(database.readOnly().listImportedCases("site-a", settings.projectId), StoragePendingError);
    assert.equal(await database.readOnly().getSettings("site-a"), undefined);
  });

  for (const interruption of ["backfill error", "last DDL budget cutoff"]) {
    test(`a legacy evidence claim stays blocked after a ${interruption}`, async () => {
      const adapter = await earlierSchema(12);
      legacyRun(adapter, "site-a", "100");
      let cutoff = false;
      if (interruption === "backfill error") {
        adapter.failBeforeQuery = "UPDATE asfound_runs SET posting_state";
      } else {
        const migrate = adapter.migrate.bind(adapter);
        adapter.migrate = async (...args) => {
          const remaining = await migrate(...args);
          assert.equal(remaining, 0);
          cutoff = true;
          return remaining;
        };
      }
      const preparation = new Database(adapter, () => cutoff ? 10_000 : 0);
      await assert.rejects(
        preparation.ensureSchema(),
        interruption === "backfill error" ? /SQL request interrupted/ : StoragePendingError,
      );
      const opening = new Database(adapter, Date.now, { deferSchema: true });
      await assert.rejects(
        opening.claimEvidencePost("site-a", "100", report.hash, "owner"),
        StoragePendingError,
      );
      await assert.rejects(
        opening.readOnly().getRun("site-a", "100", report.hash),
        /schema.*unavailable/,
      );
      await preparation.ensureSchema();
      assert.equal(
        await opening.claimEvidencePost("site-a", "100", report.hash, "owner"),
        false,
      );
      await opening.saveRun("site-a", "200", report);
      assert.equal(
        await opening.claimEvidencePost("site-a", "200", report.hash, "owner"),
        true,
      );
    });
  }

  test("a warm runtime probes each invocation's database before serving it", async () => {
    const warm = fixture();
    const cold = fixture();
    await warm.database.ensureSchema();
    let active = warm.adapter;
    let invocation = "first-installation";
    const adapter: SqlAdapter = {
      migrate: (migrations, proceed) => active.migrate(migrations, proceed),
      execute: (...args) => active.execute(...args),
    };
    const db = new Database(adapter, Date.now, {
      deferSchema: true,
      invocationId: () => invocation,
    });
    const readOnly = db.readOnly();
    assert.equal(await db.getSettings("site-a"), undefined);
    assert.equal(await readOnly.getSettings("site-a"), undefined);

    active = cold.adapter;
    invocation = "second-installation";
    await assert.rejects(db.getSettings("site-b"), StoragePendingError);
    await assert.rejects(readOnly.getSettings("site-b"), ForgeSQLAPIError);
    assert.equal(cold.adapter.migrationCalls, 0);
    assert.equal(cold.adapter.calls.some(({ statement }) =>
      statement.includes("FROM asfound_settings")), false);
  });

  test("a cold database prepares in bounded steps with honest progress inside Forge's limits", async () => {
    const adapter = new MemorySql();
    stores.push(adapter);
    adapter.ddlMs = 1500;
    const database = new Database(adapter, () => adapter.clock);
    const messages: string[] = [];
    for (let step = 0; step < 10; step++) {
      const started = adapter.clock;
      const before = adapter.ddl.length;
      try {
        await database.getSettings("site-a");
        break;
      } catch (error: unknown) {
        assert.ok(error instanceof StoragePendingError);
        messages.push(error.message);
      }
      assert.ok(adapter.ddl.length - before <= 8);
      assert.ok(adapter.ddl.slice(before).every((at) => at - started < 10_000));
      assert.ok(adapter.clock - started <= 10_000 + adapter.ddlMs);
      if (adapter.migrations.has("asfound_008_schema"))
        assert.deepEqual(
          adapter.db.prepare("SELECT version FROM asfound_schema").all(),
          [],
        );
      adapter.clock += 10_000;
    }
    assert.deepEqual(messages, [
      "Preparing lab storage for first use: 7 of 23 steps are ready. Retry continues setup.",
      "Preparing lab storage for first use: 14 of 23 steps are ready. Retry continues setup.",
      "Preparing lab storage for first use: 21 of 23 steps are ready. Retry continues setup.",
    ]);
    assert.equal(adapter.migrations.size, 27);
    assert.equal(new Set(adapter.executedMigrations).size, 23);
    assert.equal(adapter.executedMigrations.length, 23);
    assert.equal(
      Number(/of (\d+) steps are ready/.exec(messages[0])?.[1]),
      adapter.executedMigrations.length,
      "the fresh-install total equals the DDL steps that actually run",
    );
    for (const [index, at] of adapter.ddl.entries())
      assert.ok(
        adapter.ddl.filter((other, j) => j >= index && other - at < 60_000)
          .length <= 25,
      );
    assert.equal(await database.getSettings("site-a"), undefined);
    const ddl = adapter.ddl.length;
    await new Database(adapter, () => adapter.clock).ensureSchema();
    assert.equal(adapter.ddl.length, ddl);
  });

  function forgeLedger(t: TestContext) {
    const ledger = new DatabaseSync(":memory:");
    t.after(() => ledger.close());
    let millis = 1_800_000_000_000;
    let latency = 0;
    ledger.function("TEST_TIMESTAMP", () => new Date(Math.floor(millis / 1000) * 1000).toISOString());
    ledger.function("UNIX_TIMESTAMP", { varargs: true }, (value) =>
      typeof value === "string"
        ? Date.parse(value.includes("T") ? value : `${value.replace(" ", "T")}Z`) / 1000
        : Math.floor(millis / 1000),
    );
    const applied = () => ledger.prepare("SELECT name FROM __migrations WHERE name NOT LIKE 'asfound-%' ORDER BY id").all().map(({ name }) => name);
    const ddl: string[] = [];
    const ddlTimes: number[] = [];
    let table = false;
    let rejectDdl = false;
    let pauseDdl: (() => Promise<void>) | undefined;
    const statement = (query: string) => {
      let parameters: unknown[] = [];
      return {
        bindParams(...values: unknown[]) {
          parameters = values;
          return this;
        },
        async execute() {
          millis += latency;
          const missing = /\bFROM\s+(__migrations|asfound_\w+)/i.exec(query)?.[1];
          if (
            (missing === "__migrations" && !table) ||
            (missing && !ledger.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(missing))
          ) {
            throw new ForgeSQLAPIError(
              { status: 400, statusText: "Bad Request" },
              {
                code: "SQL_EXECUTION_ERROR",
                message: "Table does not exist",
                context: { debug: { code: "ER_NO_SUCH_TABLE", errno: 1146 } },
              },
            );
          }
          return {
            rows: ledger.prepare(query
              .replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO")
              .replaceAll("CURRENT_TIMESTAMP", "TEST_TIMESTAMP()"))
              .all(...parameters.map(String)),
          };
        },
      };
    };
    const client = {
      prepare: statement,
      async executeDDL(query: string) {
        ddl.push(query);
        ddlTimes.push(millis);
        millis += latency;
        if (query.includes("__migrations")) {
          ledger.exec("CREATE TABLE IF NOT EXISTS __migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, migratedAt TEXT NOT NULL DEFAULT (TEST_TIMESTAMP()))");
          table = true;
        } else if (rejectDdl) {
          throw new Error("DDL response interrupted");
        } else if (pauseDdl) {
          const pause = pauseDdl;
          pauseDdl = undefined;
          await pause();
          ledger.exec(query.replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (").replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"));
        } else {
          ledger.exec(query.replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (").replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"));
        }
        return { rows: [] };
      },
    } as unknown as NonNullable<Parameters<typeof forgeSqlAdapter>[0]>;
    const slots = new Set<number>();
    const worker = () => forgeSqlAdapter(client, async (slot: number) => {
      if (slots.has(slot)) return false;
      slots.add(slot);
      return true;
    });
    return {
      ledger, applied, ddl, ddlTimes, worker,
      pause(action: () => Promise<void>) { pauseDdl = action; },
      reject(value: boolean) { rejectDdl = value; },
      advance(value: number) { millis += value * 1000; },
      delay(value: number) { latency = value; },
      now: () => millis,
    };
  }

  test("the Forge runner resumes a cut-off step and serializes overlapping workers", async (t) => {
    const { ledger, applied, ddl, worker: newWorker, pause } = forgeLedger(t);
    const adapter = newWorker();
    const migrations = ["a", "b", "c"].map((name) => ({
      name,
      statement: `CREATE TABLE IF NOT EXISTS ${name} (id INTEGER)`,
    }));
    let allowed = 2;
    assert.equal(await adapter.migrate(migrations, () => false), 3);
    assert.equal(ddl.length, 0);
    assert.equal(
      await adapter.migrate(migrations, () => allowed-- > 0),
      2,
    );
    assert.deepEqual(applied(), ["a"]);
    assert.equal(ddl.length, 2);
    assert.match(ddl[0], /^CREATE TABLE IF NOT EXISTS __migrations/);
    assert.equal(await adapter.migrate(migrations, () => true), 0);
    assert.deepEqual(applied(), ["a", "b", "c"]);
    assert.equal(ddl.length, 4);
    assert.equal(await adapter.migrate(migrations, () => true), 0);
    assert.equal(ddl.length, 4);

    migrations.push({ name: "d", statement: "CREATE TABLE IF NOT EXISTS d (id INTEGER)" });
    ledger.exec("INSERT INTO __migrations (id, name, migratedAt) VALUES (-1, 'interrupted', '2000-01-01 00:00:00')");
    let start!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => { start = resolve; });
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    pause(() => {
      start();
      return finished;
    });
    const worker = adapter.migrate(migrations, () => true);
    await started;
    try {
      assert.equal(await adapter.migrate(migrations, () => true), 1);
      assert.equal(ddl.length, 5);
    } finally {
      finish();
      await worker;
    }
    assert.deepEqual(applied(), ["a", "b", "c", "d"]);
    assert.equal(ledger.prepare("SELECT name FROM __migrations WHERE id = -1").get(), undefined);
  });

  test("simultaneous cold workers share one initial ledger CREATE across adapters", async (t) => {
    const { applied, ddl, worker } = forgeLedger(t);
    const migrations = Array.from({ length: 20 }, (_, i) => ({
      name: `change_${i}`,
      statement: `CREATE TABLE change_${i} (id INTEGER)`,
    }));
    await Promise.all(Array.from({ length: 7 }, () => worker().migrate(migrations, () => true)));
    assert.equal(await worker().migrate(migrations, () => true), 0);
    assert.equal(ddl.filter((query) => query.includes("__migrations")).length, 1);
    assert.equal(ddl.length, 21);
    assert.deepEqual(applied(), migrations.map(({ name }) => name));
  });

  test("the Jira bootstrap election preserves current and unrelated keys and clears stale keys", async () => {
    const calls: string[] = [];
    const installation = "fictional-installation";
    const prefix = "asfound-sql-ledger-e6cee34c9b08de5905028bb9-";
    const keys = new Set([`${prefix}9`, `${prefix}10`, `${prefix}11`, "another-key"]);
    const request: JiraTransport = async (path, options) => {
      calls.push(`${options.method} ${path}`);
      if (options.method === "GET") {
        assert.equal(path, "/rest/forge/1/app/properties");
        return { status: 200, ok: true, async text() {
          return JSON.stringify({ keys: [...keys].map((key) => ({ key })) });
        } };
      }
      const key = path.split("/").at(-1)!;
      const status = options.method === "DELETE" ? (keys.delete(key) ? 204 : 404)
        : keys.has(key) ? 200 : 201;
      if (options.method === "PUT") keys.add(key);
      return { status, ok: status < 400, async text() { return ""; } };
    };
    const results = await Promise.all([
      claimMigrationLedger(request, installation, 12),
      claimMigrationLedger(request, installation, 12),
    ]);
    assert.deepEqual(results.sort(), [false, true]);
    assert.deepEqual([...keys], [`${prefix}11`, "another-key", `${prefix}12`]);
    assert.equal(calls.filter((call) => call.startsWith("PUT ")).length, 2);
  });

  test("failed DDL consumes the shared rolling minute budget until it expires", async (t) => {
    const storage = forgeLedger(t);
    const migrations = [{ name: "a", statement: "CREATE TABLE a (id INTEGER)" }];
    let remainingDdl = 1;
    assert.equal(await storage.worker().migrate(migrations, () => remainingDdl-- > 0), 1);
    storage.reject(true);
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        assert.equal(await storage.worker().migrate(migrations, () => true), 1);
      } catch (error: unknown) {
        assert.match(String(error), /Platform transport failed/);
      }
    }
    assert.equal(storage.ddl.length, 23);
    storage.reject(false);
    assert.equal(await storage.worker().migrate(migrations, () => true), 1);
    storage.advance(75);
    assert.equal(await storage.worker().migrate(migrations, () => true), 0);
    assert.deepEqual(storage.applied(), ["a"]);
  });

  test("slow SQL reads and writes leave room for migration progress on every retry", async (t) => {
    const storage = forgeLedger(t);
    const migrations = [{ name: "placeholder", statement: "CREATE TABLE placeholder (id INTEGER)" }];
    let allowed = 1;
    assert.equal(await storage.worker().migrate(migrations, () => allowed-- > 0), 1);
    assert.deepEqual(storage.applied(), []);
    storage.delay(1150);
    let ready = false;
    for (let invocation = 0; invocation < 30 && !ready; invocation++) {
      const before = storage.applied().length;
      const started = storage.now();
      const ddlBefore = storage.ddlTimes.length;
      try {
        await new Database(storage.worker(), storage.now).ensureSchema();
        ready = true;
      } catch (error: unknown) {
        assert.ok(error instanceof StoragePendingError);
      }
      assert.ok(storage.applied().length > before || before === 27, `No progress on invocation ${invocation + 1}`);
      assert.ok(storage.ddlTimes.slice(ddlBefore).every((at) => at - started < 10_000));
    }
    assert.equal(ready, true);
    assert.equal(storage.applied().length, 27);
    assert.equal(storage.ddl.length, 24);
    for (const at of storage.ddlTimes)
      assert.ok(storage.ddlTimes.filter((later) => later >= at && later - at < 60_000).length <= 25);
  });

  test("a fast schema step stops at eight DDL statements before its clock budget expires", async () => {
    const { adapter } = fixture();
    adapter.ddlMs = 0;
    const database = new Database(adapter, () => adapter.clock);
    await assert.rejects(database.ensureSchema(), /8 of 23/);
    assert.equal(adapter.ddl.length, 8);
    await assert.rejects(database.ensureSchema(), /16 of 23/);
    assert.equal(adapter.ddl.length, 16);
    await database.ensureSchema();
    assert.equal(adapter.ddl.length, 23);
    assert.equal(adapter.clock, 0);
  });

  test("the persisted sample choice is per site and Reset clears it", async () => {
    const { adapter, database } = fixture();
    await database.saveSettings("site-a", settings);
    await database.saveSettings("site-b", settings);
    assert.equal(await database.getSampleChoice("site-a"), undefined);
    await database.setSampleChoice("site-a", "mass-v3");
    await database.setSampleChoice("site-b", "thermal");
    assert.equal(await new Database(adapter).isSampleCreating("site-a"), true);
    await database.finishSampleCreation("site-b");
    assert.equal(await database.isSampleCreating("site-b"), false);
    await database.saveSettings("site-a", { ...settings, policy: "linear" });
    assert.equal(await database.getSampleChoice("site-a"), "mass-v3");
    await database.reset("site-a");
    assert.equal(await database.getSampleChoice("site-a"), undefined);
    assert.equal(await database.isSampleCreating("site-a"), false);
    assert.equal(await database.getSampleChoice("site-b"), "thermal");
    assert.equal((await database.getSettings("site-a"))?.policy, "linear");
  });

  test("an upgraded in-progress sample keeps one operation until completion or Reset", async () => {
    const adapter = await earlierSchema(19);
    adapter.db
      .prepare(
        "INSERT INTO asfound_settings (site_id, settings_json, sample_id, sample_creating) VALUES (?, ?, ?, ?)",
      )
      .run("site-a", JSON.stringify(settings), "mass-v3", 1);
    const database = new Database(adapter);
    await database.ensureSchema();
    const operation = await database.getSampleOperation("site-a");
    assert.match(operation ?? "", /^[a-f0-9-]{36}$/);
    const reopened = new Database(adapter, Date.now, { deferSchema: true });
    assert.equal(await reopened.getSampleOperation("site-a"), operation);
    assert.equal(await reopened.getSampleChoice("site-a"), "mass-v3");
    await reopened.finishSampleCreation("site-a");
    assert.equal(await database.getSampleOperation("site-a"), undefined);
    assert.equal(await database.getSampleOperation("site-a", true), operation);

    await database.setSampleChoice("site-a", "mass-v3", "new-operation");
    await database.saveSettings("site-a", { ...settings, policy: "linear" });
    assert.equal(await reopened.getSampleOperation("site-a"), "new-operation");
    await reopened.setResetting("site-a", true, "reset-operation");
    assert.equal(await database.isResetting("site-a"), true);
    assert.equal(await database.getSampleOperation("site-a", true), "reset-operation");
    await reopened.reset("site-a");
    assert.equal(await database.getSampleOperation("site-a"), undefined);
    assert.equal(await database.getSampleOperation("site-a", true), undefined);
    assert.equal(await database.isResetting("site-a"), false);
    assert.equal(await database.getSampleChoice("site-a"), undefined);
  });
});

describe("native upgrade of legacy notebook storage", () => {
  test("upgrades version two preserving lab state and migration history without queuing any export", async () => {
    const { adapter, database } = fixture();
    await database.saveSettings("site-a", settings);
    await database.putRecord("site-a", record, "100", "LAB-1", true);
    adapter.db.exec(
      "DELETE FROM asfound_schema; INSERT INTO asfound_schema (version) VALUES (2); DROP TABLE IF EXISTS asfound_notebook_sync",
    );
    adapter.migrations.delete("asfound_010_notebook_sync");
    const upgraded = new Database(adapter);
    await upgraded.ensureSchema();
    assert.equal(adapter.migrationCalls, 2);
    assert.equal(adapter.migrations.has("asfound_010_notebook_sync"), true);
    assert.deepEqual(adapter.db.prepare("SELECT * FROM asfound_notebook_sync").all(), []);
    assert.deepEqual(await upgraded.getSettings("site-a"), settings);
    assert.deepEqual(await upgraded.listRecords("site-a"), [
      { record, issueId: "100", issueKey: "LAB-1", ready: true },
    ]);
    assert.equal(
      adapter.db
        .prepare("SELECT version FROM asfound_schema WHERE version = 6")
        .all().length,
      1,
    );
    await new Database(adapter).ensureSchema();
    assert.equal(adapter.migrationCalls, 3);
  });
});

describe("durable observations and results", () => {
  test("upgrades an existing version-one database before accepting containment writes", async () => {
    const { adapter, database } = fixture();
    await database.ensureSchema();
    adapter.db.exec(
      "DELETE FROM asfound_schema; INSERT INTO asfound_schema (version) VALUES (1); DROP TABLE asfound_containment",
    );
    adapter.migrations.delete("asfound_009_containment");
    const upgraded = new Database(adapter);
    await upgraded.putContainment("site-a", {
      version: 1,
      lotId: "LOT-01",
      lotIssueId: "100",
    });
    assert.equal(adapter.migrationCalls, 2);
    assert.equal(
      (await upgraded.getContainment("site-a", "100"))?.lotId,
      "LOT-01",
    );
    assert.equal(
      adapter.db
        .prepare("SELECT version FROM asfound_schema WHERE version = 6")
        .all().length,
      1,
    );
  });

  test("containment survives an interrupted acknowledgement, is site isolated, and resets with the sample", async () => {
    const { adapter, database } = fixture();
    const value = {
      version: 1 as const,
      lotId: "LOT-01",
      lotIssueId: "100",
      hold: {
        calibrationIssueId: "200",
        hash: "a".repeat(64),
        revision: "b".repeat(64),
        generation: "fictional-generation",
        by: "fictional-holder",
        ready: false,
      },
    };
    adapter.failAfterQuery = "INSERT INTO asfound_containment";
    await assert.rejects(
      database.putContainment("site-a", value),
      /acknowledgement interrupted/,
    );
    await database.putContainment("site-a", value);
    await database.putContainment("site-b", { ...value, lotId: "LOT-02" });
    assert.deepEqual(
      await new Database(adapter).getContainment("site-a", "100"),
      value,
    );
    assert.equal(await database.getContainment("site-a", "999"), undefined);
    assert.equal(
      (await database.getContainment("site-b", "100"))?.lotId,
      "LOT-02",
    );
    await database.reset("site-a");
    assert.equal(await database.getContainment("site-a", "100"), undefined);
    assert.equal(
      (await database.getContainment("site-b", "100"))?.lotId,
      "LOT-02",
    );
  });

  test("bulk observation writes retry without duplicates after an acknowledgement is lost", async () => {
    const { adapter, database } = fixture();
    adapter.failAfterQuery = "INSERT INTO asfound_measurements";
    await assert.rejects(
      database.putMeasurements("site-a", measurements),
      /acknowledgement interrupted/,
    );
    await database.putMeasurements("site-a", measurements);
    const rows = await database.listMeasurements("site-a");
    assert.equal(rows.length, lab.measurements.length);
    assert.deepEqual(
      new Map(rows.map((row) => [row.id, row])),
      new Map(lab.measurements.map((row) => [row.id, row])),
    );
    const row = {
      ...measurements[0].row,
      value: measurements[0].row.value + 5,
    };
    await database.putMeasurements("site-a", [
      { lotIssueId: measurements[0].lotIssueId, row },
    ]);
    assert.equal(
      (await database.listMeasurements("site-a")).find(
        (item) => item.id === row.id,
      )?.value,
      row.value,
    );
    await database.putChecks("site-a", lab.checks!);
    await database.putChecks("site-a", lab.checks!);
    assert.deepEqual(await database.listChecks("site-a"), lab.checks);
    assert.deepEqual(await database.listMeasurements("site-b"), []);
    assert.deepEqual(await database.listChecks("site-b"), []);
    assert.equal(
      adapter.calls.filter((call) =>
        call.statement.includes("INSERT INTO asfound_measurements"),
      ).length,
      3,
    );
    assert.equal(
      adapter.calls.find((call) =>
        call.statement.includes("INSERT INTO asfound_measurements"),
      )?.parameters.length,
      lab.measurements.length * 4,
    );
  });

  test("rejects malformed rows before executing a partially valid bulk write", async () => {
    const { adapter, database } = fixture();
    const invalid = {
      ...measurements[1],
      row: { ...measurements[1].row, U: -1 },
    };
    await assert.rejects(
      database.putMeasurements("site-a", [measurements[0], invalid]),
      /U/,
    );
    await assert.rejects(
      database.putChecks("site-a", [{ ...lab.checks![0], k: 0 }]),
      /k/,
    );
    assert.equal(adapter.calls.length, 0);
    assert.equal(adapter.migrationCalls, 0);
    await database.putMeasurements("site-a", []);
    await database.putChecks("site-a", []);
    await database.putResults("site-a", "100", { ...report, results: [] });
    assert.equal(adapter.calls.length, 0);
  });

  test("replays a run and preserves its acknowledged comment across retries", async () => {
    const { adapter, database } = fixture();
    assert.equal(
      await database.getRun("site-a", "100", report.hash),
      undefined,
    );
    await database.saveRun("site-a", "100", report);
    await database.putResults("site-a", "100", report);
    assert.deepEqual(await database.getRun("site-a", "100", report.hash), {
      report,
    });
    await database.saveRun("site-a", "100", report, "comment-1");
    await database.saveRun("site-a", "100", report);
    await database.putResults("site-a", "100", report);
    assert.deepEqual(await database.getRun("site-a", "100", report.hash), {
      report,
      commentId: "comment-1",
    });
    assert.equal(
      await database.getRun("site-b", "100", report.hash),
      undefined,
    );
    assert.equal(
      await database.getRun("site-a", "101", report.hash),
      undefined,
    );
    assert.equal(
      await database.getRun("site-a", "100", "0".repeat(64)),
      undefined,
    );
    const stored = adapter.db
      .prepare(
        "SELECT result_json FROM asfound_results WHERE site_id = ? AND issue_id = ? AND run_hash = ? ORDER BY row_id",
      )
      .all("site-a", "100", report.hash);
    assert.equal(stored.length, report.results.length);
    assert.deepEqual(
      new Map(
        stored.map((row) => {
          const value = JSON.parse(
            String(row.result_json),
          ) as (typeof report.results)[number];
          return [value.measurementId, value];
        }),
      ),
      new Map(report.results.map((row) => [row.measurementId, row])),
    );
    const resultCalls = adapter.calls.filter((call) =>
      call.statement.includes("INSERT INTO asfound_results"),
    );
    assert.equal(resultCalls.length, 2);
    assert.equal(resultCalls[0].parameters.length, report.results.length * 5);
  });

  test("validates stored versioned records on reads", async () => {
    const { adapter, database } = fixture();
    await database.putRecord("site-a", record);
    adapter.db
      .prepare("UPDATE asfound_records SET record_json = ? WHERE site_id = ?")
      .run(JSON.stringify({ ...record, version: 99 }), "site-a");
    await assert.rejects(database.listRecords("site-a"), /version/);
  });
});

describe("leases and reset recovery", () => {
  test("Reset preserves privacy cleanup after caller and app 404s and a project change", async () => {
    const { adapter, database } = fixture();
    const site = "site-a";
    const issueId = "100";
    const operation = "164cac38-8e9d-4c57-a855-4dccabef6764";
    const calibration = sampleRecords().find(({ kind }) => kind === "calibration")!;
    const accountId = "former-confirmer";
    let comment = commentBody("Historic evidence", accountId);
    const lastChunk = `asfound-evidence-${"b".repeat(64)}-1`;
    const keys = new Set([
      "asfound-notebook",
      `asfound-notebook-${"a".repeat(64)}-0`,
      lastChunk,
    ]);
    await database.saveSettings(site, settings);
    await database.putRecord(site, calibration, issueId, "LAB-1", true);
    await database.saveRun(site, issueId, report);
    await database.saveEvidenceInput(site, issueId, {
      hash: report.hash, receipt: "b".repeat(64), headline: "Historic", evidence: "Historic evidence",
    });
    adapter.db.prepare(
      "INSERT INTO asfound_notebook_sync (site_id, project_id, anchor_issue_id, generation) VALUES (?, ?, ?, ?)",
    ).run(site, settings.projectId, issueId, operation);
    await database.setResetting(site, true, operation);

    let visible = false;
    let property404 = true;
    const unavailableReads: string[] = [];
    const transport = (identity: string): JiraTransport => async (path, options) => {
      const { pathname } = new URL(path, "https://fictional.invalid");
      const respond = (status: number, body?: unknown) => ({
        status, ok: status < 400, text: async () => body === undefined ? "" : JSON.stringify(body),
      });
      if (pathname === "/rest/api/3/myself")
        return respond(200, { accountId: "app", accountType: "app" });
      if (!visible) {
        assert.equal(options.method, "GET");
        assert.equal(pathname, `/rest/api/3/issue/${issueId}`);
        unavailableReads.push(identity);
        return respond(404);
      }
      const issuePath = `/rest/api/3/issue/${issueId}`;
      if (pathname === issuePath && options.method === "GET")
        return respond(200, {
          id: issueId, key: "LAB-1",
          fields: { project: { id: settings.projectId }, labels: [SAMPLE_LABEL] },
          properties: { asfound: calibration },
        });
      if (pathname === `${issuePath}/properties` && options.method === "GET")
        return respond(200, { keys: [...keys].map((key) => ({ key })) });
      if (pathname.startsWith(`${issuePath}/properties/`) && options.method === "DELETE") {
        const key = pathname.split("/").at(-1)!;
        if (property404 && key === lastChunk) {
          property404 = false;
          return respond(404);
        }
        assert.equal(keys.delete(key), true);
        return respond(204);
      }
      if (pathname === `${issuePath}/comment` && options.method === "GET")
        return respond(200, { total: 1, comments: [{ id: "9", body: comment, author: { accountId: "app" } }] });
      if (pathname === `${issuePath}/comment/9` && options.method === "PUT") {
        comment = JSON.parse(options.body!).body;
        return respond(200, { id: "9" });
      }
      assert.fail(`Unexpected ${identity} request ${options.method} ${path}`);
    };
    const jira = new Jira(transport("app"));
    const user = new Jira(transport("caller"));
    const admin = createAdminResolver({
      db: database,
      jira,
      user: {
        issue: user.issue.bind(user),
        async requireAdmin() {},
        async requirePermission(projectId) { assert.equal(projectId, settings.projectId); },
      },
      service: new LabService(database, jira),
      appContext: () => ({}),
      recordsMode: settings.recordsMode,
      selectable: [],
      async prepareStorage() { assert.fail("Reset does not prepare storage"); },
      async preflightWorkflow() { assert.fail("Reset does not check workflows"); },
      async installGate() { assert.fail("Reset does not install a workflow gate"); },
      async selfTest() { assert.fail("Reset does not run self-test"); },
      async resetItemRetired(id) {
        try {
          await jira.issue(id);
          return false;
        } catch (error: unknown) {
          if (error instanceof JiraError && error.status === 404) return true;
          throw error;
        }
      },
    });
    const reset = () => admin({
      call: { functionKey: "resetSample", payload: { operation } },
      context: { cloudId: site },
    }, {});
    adapter.failAfterQuery = "INTO asfound_privacy_reset_targets";
    assert.deepEqual(await reset(), { ok: false, error: FIXED_UNEXPECTED });
    assert.equal((await database.listRecords(site))[0]?.issueId, issueId);
    assert.deepEqual(await reset(), { ok: true, value: { done: false, message: "Sample reset is in progress.", operation } });
    assert.deepEqual(await reset(), { ok: true, value: { done: true, message: "Sample lab reset. Settings retained." } });
    assert.deepEqual(unavailableReads, ["caller", "app", "app", "caller", "app", "app"]);
    const restarted = new Database(adapter);
    assert.deepEqual(await restarted.listRecords(site), []);
    assert.deepEqual(await restarted.listEvidenceInputs(site, issueId), []);
    assert.equal(await restarted.getRun(site, issueId, report.hash), undefined);
    assert.equal(adapter.db.prepare("SELECT anchor_issue_id FROM asfound_notebook_sync WHERE site_id = ?").get(site)?.anchor_issue_id, null);
    assert.deepEqual(await restarted.privacyIssueIds(site), [issueId]);
    assert.deepEqual(await restarted.privacyIssueIds("site-b"), []);
    assert.deepEqual(await restarted.privacyResetTargets(site), new Map([[issueId, settings.projectId]]));

    await restarted.saveSettings(site, { ...settings, projectId: "20000" });
    visible = true;
    const reportBatches: string[][] = [];
    const privacy = createPrivacyHandler({
      database: restarted,
      jira,
      report: async (accounts) => {
        reportBatches.push(accounts.map(({ accountId }) => accountId));
        return { updates: accounts.map(({ accountId }) => ({ accountId, status: "closed" })), cycleSeconds: 86400 };
      },
    });
    for (let tick = 0; tick < 4; tick++) await privacy(site);
    assert.equal(keys.size, 0);
    assert.deepEqual(reportBatches, [[accountId]]);
    assert.doesNotMatch(JSON.stringify(comment), /former-confirmer/);
    assert.match(JSON.stringify(comment), /Former user/);
  });

  test("reports remaining lease time using the SQL clock and the exact installation", async () => {
    const { adapter, database } = fixture();
    const name = "sample-create-rate-limit";
    assert.equal(await database.leaseSecondsRemaining("site-a", name), 0);
    assert.equal(
      await database.acquireLease("site-a", name, "owner-a", 8),
      true,
    );
    assert.equal(await database.leaseSecondsRemaining("site-a", name), 8);
    assert.equal(await database.leaseSecondsRemaining("site-b", name), 0);
    adapter.now += 7;
    assert.equal(await database.leaseSecondsRemaining("site-a", name), 1);
    adapter.now++;
    assert.equal(await database.leaseSecondsRemaining("site-a", name), 0);
  });

  test("allows exactly one concurrent lease owner and isolates owners and sites", async () => {
    const { database } = fixture();
    const acquired = await Promise.all([
      database.acquireLease("site-a", "sample", "owner-a"),
      database.acquireLease("site-a", "sample", "owner-b"),
    ]);
    assert.deepEqual(acquired, [true, false]);
    assert.equal(
      await database.acquireLease("site-b", "sample", "owner-b"),
      true,
    );
    await database.releaseLease("site-a", "sample", "owner-b");
    assert.equal(
      await database.acquireLease("site-a", "sample", "owner-b"),
      false,
    );
    await database.releaseLease("site-a", "sample", "owner-a");
    assert.equal(
      await database.acquireLease("site-a", "sample", "owner-b"),
      true,
    );
  });

  test("takes over only after server-clock expiry, and an expired owner cannot release its replacement", async () => {
    const { adapter, database } = fixture();
    assert.equal(
      await database.acquireLease("site-a", "sample", "owner-a"),
      true,
    );
    adapter.now += 299;
    assert.equal(
      await database.acquireLease("site-a", "sample", "owner-b"),
      false,
    );
    adapter.now++;
    assert.equal(
      await database.acquireLease("site-a", "sample", "owner-b"),
      true,
    );
    await database.releaseLease("site-a", "sample", "owner-a");
    assert.equal(
      await database.acquireLease("site-a", "sample", "owner-c"),
      false,
    );
    for (const ttl of [0, -1, 0.5, Infinity]) {
      await assert.rejects(
        database.acquireLease("site-a", "invalid", "owner", ttl),
        /lifetime/,
      );
    }
  });

  test("reset retries after interruption and preserves configuration, another site's lab and its active lock", async () => {
    const { adapter, database } = fixture();
    for (const site of ["site-a", "site-b"]) {
      await database.saveSettings(site, settings);
      await database.putRecord(site, record, "100", "LAB-1", true);
      await database.putMeasurements(site, measurements);
      await database.putChecks(site, lab.checks!);
      await database.saveRun(site, "100", report, "comment-1");
      await database.putResults(site, "100", report);
    }
    await database.acquireLease("site-a", "sample", "reset-owner");
    await database.setResetting("site-a", true);
    assert.equal(await new Database(adapter).isResetting("site-a"), true);
    assert.equal(await database.isResetting("site-b"), false);
    adapter.failBeforeQuery = "DELETE FROM asfound_checks";
    await assert.rejects(database.reset("site-a"), /request interrupted/);
    assert.equal(await database.isResetting("site-a"), true);
    await database.reset("site-a");
    assert.equal(await database.isResetting("site-a"), false);
    assert.deepEqual(await database.getSettings("site-a"), settings);
    assert.deepEqual(await database.listRecords("site-a"), []);
    assert.deepEqual(await database.listMeasurements("site-a"), []);
    assert.deepEqual(await database.listChecks("site-a"), []);
    assert.equal(
      await database.getRun("site-a", "100", report.hash),
      undefined,
    );
    assert.equal(
      await database.acquireLease("site-a", "sample", "other-owner"),
      false,
    );
    assert.equal((await database.listRecords("site-b")).length, 1);
    assert.equal(
      (await database.listMeasurements("site-b")).length,
      lab.measurements.length,
    );
    assert.equal(
      (await database.listChecks("site-b")).length,
      lab.checks!.length,
    );
    assert.equal(
      (await database.getRun("site-b", "100", report.hash))?.commentId,
      "comment-1",
    );
    const rows = adapter.db
      .prepare("SELECT site_id FROM asfound_results")
      .all();
    assert.equal(rows.length, report.results.length);
    assert.ok(rows.every((row) => row.site_id === "site-b"));
  });
});

for (const policy of ["step", "linear", "bounded"] as const) {
  test(`real SQL notebook and LabService post first ${policy} evidence despite delayed legacy backfill`, async () => {
    const { adapter, database } = fixture();
    const site = "parity-site";
    const records = sampleRecords();
    const issues = new Map<string, JiraIssue>();
    const issueIds = new Map(
      records.map((record, index) => [
        `${record.kind}:${record.data.id}`,
        String(20_000 + index),
      ]),
    );
    await database.saveSettings(site, { ...settings, policy });
    for (const record of records) {
      const id = issueIds.get(`${record.kind}:${record.data.id}`)!;
      const targets =
        record.kind === "calibration"
          ? [
              record.data.instrumentId,
              ...(record.data.standardId ? [record.data.standardId] : []),
            ]
          : record.kind === "lot"
            ? record.data.instrumentIds
            : [];
      issues.set(id, {
        id,
        key: `LAB-${id}`,
        fields: {
          project: { id: settings.projectId },
          status: { name: "To Do" },
          labels: [SAMPLE_LABEL],
          issuelinks: targets.map((target) => ({
            type: { id: settings.linkTypeId },
            outwardIssue: { id: issueIds.get(`instrument:${target}`)! },
          })),
        },
        properties: { asfound: record },
      });
      await database.putRecord(site, record, id, `LAB-${id}`, true);
    }
    await database.putMeasurements(
      site,
      lab.measurements.map((row) => ({
        lotIssueId: issueIds.get(`lot:${row.lot}`)!,
        row,
      })),
    );
    await database.putChecks(site, lab.checks!);
    const appAuthor = {
      accountType: "app",
      accountId: "fictional-asfound-app",
    };
    const comments: {
      id: string;
      body: unknown;
      author: typeof appAuthor;
    }[] = [];
    const transport: JiraTransport = async (path, options) => {
      const url = new URL(path, "https://fictional.invalid");
      if (url.pathname === "/rest/api/3/myself") {
        assert.equal(options.method, "GET");
        return {
          status: 200,
          ok: true,
          text: async () => JSON.stringify(appAuthor),
        };
      }
      const match = /^\/rest\/api\/3\/issue\/(\d+)(.*)$/.exec(url.pathname);
      assert.ok(match, `Unexpected mock path ${path}`);
      const issue = issues.get(match[1]);
      assert.ok(issue);
      const body: unknown = options.body ? JSON.parse(options.body) : undefined;
      let value: unknown;
      if (
        match[2] === "/properties/asfound-lookback" &&
        options.method === "PUT"
      ) {
        assert.deepEqual(body, { hash: expected.hash });
        issue.properties = {
          ...issue.properties,
          "asfound-lookback": { hash: expected.hash },
        };
      } else if (match[2] === "/comment" && options.method === "GET")
        value = { comments, total: comments.length };
      else if (match[2] === "/comment" && options.method === "POST") {
        const comment = {
          id: `comment-${comments.length + 1}`,
          body: (body as { body: unknown }).body,
          author: appAuthor,
        };
        comments.push(comment);
        value = comment;
      } else {
        assert.equal(match[2], "");
        assert.equal(options.method, "GET");
        value = issue;
      }
      return {
        status: 200,
        ok: true,
        text: async () => (value === undefined ? "" : JSON.stringify(value)),
      };
    };
    const service = new LabService(database, new Jira(transport));
    const issueId = issueIds.get(`calibration:${SAMPLE_FAILURE_ID}`)!;
    const backfill = adapter.calls.find(({ statement }) =>
      /^UPDATE asfound_runs SET posting_state/.test(statement),
    )?.statement;
    assert.ok(backfill);
    let delayed = false;
    adapter.beforeQuery = async (statement) => {
      if (statement.startsWith("INSERT IGNORE INTO asfound_evidence_posts")) {
        adapter.beforeQuery = undefined;
        assert.ok(await database.getRun(site, issueId, expected.hash));
        await adapter.execute(backfill, []);
        delayed = true;
      }
    };
    const byTime = (a: { at: string; id: string }, b: { at: string; id: string }) =>
      a.at.localeCompare(b.at) || a.id.localeCompare(b.id);
    const expected = lookBack(
      {
        instruments: lab.instruments.toSorted((a, b) => a.id.localeCompare(b.id)),
        calibrations: lab.calibrations.toSorted(byTime),
        measurements: lab.measurements.toSorted(byTime),
        checks: lab.checks!.toSorted(byTime),
      },
      { ...SAMPLE_FAILURE, dateSource: "Jira calibration property" },
      policy,
    );
    const actual = await service.run(site, issueId);
    assert.equal(delayed, true);
    assert.ok(actual);
    assert.equal(actual.hash, expected.hash);
    assert.deepEqual(actual.results, expected.results);
    assert.equal((await service.run(site, issueId))?.hash, expected.hash);
    assert.equal(comments.length, 1);
    assert.equal(
      (await database.getRun(site, issueId, expected.hash))?.commentId,
      "comment-1",
    );
    assert.equal(
      adapter.db
        .prepare(
          "SELECT row_id FROM asfound_results WHERE site_id = ? AND issue_id = ? AND run_hash = ?",
        )
        .all(site, issueId, expected.hash).length,
      expected.results.length,
    );
  });
}

test("R8-D review: saved run comments are listed and only an unacknowledged owner claim is released", async () => {
  const { database } = fixture();
  await database.saveRun("site-a", "100", report, "comment-9");
  await database.saveRun("site-a", "101", report);
  assert.deepEqual(await database.listRunComments("site-a", "100"), [
    { hash: report.hash, commentId: "comment-9" },
  ]);
  assert.deepEqual(await database.listRunComments("site-a", "101"), []);
  assert.equal(
    await database.claimEvidencePost("site-a", "100", report.hash, "owner-a"),
    true,
  );
  await database.releaseEvidencePost("site-a", "100", report.hash, "owner-b");
  assert.equal(
    await database.claimEvidencePost("site-a", "100", report.hash, "owner-c"),
    false,
  );
  await database.releaseEvidencePost("site-a", "100", report.hash, "owner-a");
  assert.equal(
    await database.claimEvidencePost("site-a", "100", report.hash, "owner-c"),
    true,
  );
  await database.acknowledgeEvidencePost("site-a", "100", report.hash, "c-1");
  await database.releaseEvidencePost("site-a", "100", report.hash, "owner-c");
  assert.equal((await database.listEvidenceClaims("site-a", "100")).length, 1);
});

test("R8-D review: the version four upgrade preserves the legacy marker and backfills NULL-comment runs", async () => {
  const adapter = await earlierSchema(12);
  assert.equal(adapter.migrations.size, 12);
  assert.deepEqual(
    adapter.db
      .prepare("SELECT version FROM asfound_schema")
      .all()
      .map((row) => row.version),
    [4],
  );
  legacyRun(adapter, "site-a", "100");
  legacyRun(adapter, "site-a", "101", "comment-1");
  legacyRun(adapter, "site-b", "100");
  legacyRun(adapter, "site-a", "103");
  adapter.db
    .prepare(
      "INSERT INTO asfound_evidence_posts (site_id, issue_id, run_hash, owner) VALUES (?, ?, ?, ?)",
    )
    .run("site-a", "103", report.hash, "existing");
  const upgraded = new Database(adapter);
  assert.equal(
    await upgraded.claimEvidencePost("site-a", "100", report.hash, "owner"),
    false,
  );
  assert.deepEqual(await upgraded.listEvidenceClaims("site-a", "100"), [
    { hash: report.hash, owner: "legacy" },
  ]);
  assert.deepEqual(await upgraded.listEvidenceClaims("site-b", "100"), [
    { hash: report.hash, owner: "legacy" },
  ]);
  assert.deepEqual(await upgraded.listEvidenceClaims("site-a", "103"), [
    { hash: report.hash, owner: "existing" },
  ]);
  assert.deepEqual(await upgraded.listEvidenceClaims("site-a", "101"), []);
  assert.equal(
    (await upgraded.getRun("site-a", "101", report.hash))?.commentId,
    "comment-1",
  );
  assert.equal(
    await upgraded.claimEvidencePost("site-a", "102", report.hash, "owner"),
    true,
  );
  assert.equal(adapter.migrationCalls, 2);
  assert.equal(adapter.migrations.size, 27);
  await new Database(adapter).ensureSchema();
  assert.equal(adapter.executedMigrations.length, 27);
  assert.deepEqual(
    adapter.db
      .prepare("SELECT version FROM asfound_schema")
      .all()
      .map((row) => row.version),
    [4, 6],
  );
});

test("R8-D review: the version four upgrade retries an interrupted legacy backfill acknowledgement without duplicating claims", async () => {
  const adapter = await earlierSchema(12);
  legacyRun(adapter, "site-a", "100");
  adapter.failAfterQuery = "UPDATE asfound_runs SET posting_state";
  const upgraded = new Database(adapter);
  await assert.rejects(
    upgraded.ensureSchema(),
    /SQL acknowledgement interrupted/,
  );
  assert.equal(adapter.migrations.size, 27);
  assert.equal(
    adapter.db
      .prepare(
        "SELECT run_hash FROM asfound_runs WHERE posting_state = 'legacy'",
      )
      .all().length,
    1,
  );
  assert.deepEqual(
    adapter.db
      .prepare("SELECT version FROM asfound_schema")
      .all()
      .map((row) => row.version),
    [4],
  );
  assert.equal(
    await upgraded.claimEvidencePost("site-a", "100", report.hash, "owner-a"),
    false,
  );
  assert.equal(
    await new Database(adapter).claimEvidencePost(
      "site-a",
      "100",
      report.hash,
      "owner-b",
    ),
    false,
  );
  assert.deepEqual(await upgraded.listEvidenceClaims("site-a", "100"), [
    { hash: report.hash, owner: "legacy" },
  ]);
  assert.equal(adapter.migrations.size, 27);
  assert.equal(
    adapter.calls.filter(({ statement }) =>
      statement.startsWith("UPDATE asfound_runs SET posting_state"),
    ).length,
    3,
  );
});

for (const [version, migrationCount] of [
  [1, 8],
  [2, 9],
  [3, 10],
  [4, 12],
] as const) {
  test(`R8-D review: actual schema ${version} upgrades every missing migration and preserves existing lab state`, async () => {
    const adapter = await earlierSchema(migrationCount);
    if (version !== 4)
      adapter.db.prepare("UPDATE asfound_schema SET version = ?").run(version);
    assert.equal(adapter.migrations.size, migrationCount);
    adapter.db
      .prepare(
        "INSERT INTO asfound_settings (site_id, settings_json) VALUES (?, ?)",
      )
      .run("site-a", JSON.stringify(settings));
    adapter.db
      .prepare(
        "INSERT INTO asfound_records (site_id, record_kind, record_id, record_json, issue_id, issue_key, ready) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "site-a",
        record.kind,
        record.data.id,
        JSON.stringify(record),
        "100",
        "LAB-1",
        1,
      );
    legacyRun(adapter, "site-a", "200");
    const upgraded = new Database(adapter);
    await upgraded.ensureSchema();
    assert.equal(adapter.migrationCalls, 2);
    assert.equal(adapter.migrations.size, 27);
    assert.equal(adapter.executedMigrations.length, 27);
    assert.deepEqual(await upgraded.getSettings("site-a"), settings);
    assert.deepEqual(await upgraded.listRecords("site-a"), [
      { record, issueId: "100", issueKey: "LAB-1", ready: true },
    ]);
    assert.deepEqual(await upgraded.getRun("site-a", "200", report.hash), {
      report,
    });
    assert.equal(
      await upgraded.claimEvidencePost("site-a", "200", report.hash, "owner"),
      false,
    );
    assert.deepEqual(await upgraded.listEvidenceClaims("site-a", "200"), [
      { hash: report.hash, owner: "legacy" },
    ]);
    assert.deepEqual(await upgraded.listEvidenceSources("site-a", "200"), []);
    assert.deepEqual(await upgraded.listEvidenceInputs("site-a", "200"), []);
    assert.deepEqual(
      await upgraded.listEvidenceConfirmers("site-a", "200"),
      [],
    );
    assert.equal(await upgraded.getContainment("site-a", "300"), undefined);
    assert.equal(
      adapter.db
        .prepare("SELECT version FROM asfound_schema WHERE version = ?")
        .all(version).length,
      1,
    );
  });
}

test("R8 stored renderer inputs survive cold reads, reset and lost acknowledgements without confirmer ids", async () => {
  const { adapter, database } = fixture();
  const input = {
    hash: report.hash,
    receipt: "b".repeat(64),
    headline: "Stored context",
    evidence: `https://example.invalid/procedure\nlook-back ${report.hash}`,
  };
  adapter.failAfterQuery = "INSERT IGNORE INTO asfound_evidence_inputs";
  await assert.rejects(
    database.saveEvidenceInput("site-a", "100", input),
    /acknowledgement interrupted/,
  );
  await new Database(adapter).saveEvidenceInput("site-a", "100", input);
  assert.deepEqual(
    await new Database(adapter).listEvidenceInputs("site-a", "100"),
    [input],
  );
  assert.deepEqual(await database.listEvidenceInputs("site-b", "100"), []);
  assert.deepEqual(await database.listEvidenceInputs("site-a", "101"), []);
  await database.reset("site-a");
  assert.deepEqual(await database.listEvidenceInputs("site-a", "100"), [input]);
  const columns = adapter.db
    .prepare("PRAGMA table_info(asfound_evidence_inputs)")
    .all()
    .map((row) => row.name);
  assert.deepEqual(columns, [
    "site_id",
    "issue_id",
    "run_hash",
    "receipt",
    "headline",
    "evidence",
  ]);
});

test("R8 renderer input migration retries safely after its acknowledgement is lost", async () => {
  const adapter = await earlierSchema(12);
  adapter.failMigration = "asfound_014_evidence_inputs";
  const upgraded = new Database(adapter);
  await assert.rejects(
    upgraded.ensureSchema(),
    /Migration acknowledgement interrupted/,
  );
  await upgraded.ensureSchema();
  assert.equal(adapter.migrations.size, 27);
  assert.deepEqual(await upgraded.listEvidenceInputs("site-a", "100"), []);
  assert.equal(
    adapter.executedMigrations.filter(
      (name) => name === "asfound_014_evidence_inputs",
    ).length,
    2,
  );
});

test("R8-D review: overlapping cold upgrades never give a new run a legacy claim", async () => {
  const adapter = await earlierSchema(12);
  legacyRun(adapter, "site-a", "100");
  adapter.overlapMigrations = true;
  const first = new Database(adapter);
  const second = new Database(adapter);
  const written = first
    .ensureSchema()
    .then(() => first.saveRun("site-a", "200", report));
  await Promise.all([written, second.ensureSchema()]);
  assert.deepEqual(await second.listEvidenceClaims("site-a", "100"), [
    { hash: report.hash, owner: "legacy" },
  ]);
  assert.deepEqual(await second.listEvidenceClaims("site-a", "200"), []);
  assert.equal(
    await second.claimEvidencePost("site-a", "200", report.hash, "owner"),
    true,
  );
  assert.equal(
    adapter.db.prepare("SELECT owner FROM asfound_leases").all().length,
    0,
  );
});

test("R8-D round ten: confirmers are stored exactly and uncapped, site-isolated, and survive reset and lost acknowledgements", async () => {
  const { adapter, database } = fixture();
  const ids = Array.from(
    { length: 101 },
    (_, i) => `fictional-c-${String(i).padStart(3, "0")}`,
  );
  adapter.failAfterQuery = "INSERT IGNORE INTO asfound_evidence_confirmers";
  await assert.rejects(
    database.saveEvidenceConfirmers("site-a", "100", report.hash, ids),
    /acknowledgement interrupted/,
  );
  await new Database(adapter).saveEvidenceConfirmers(
    "site-a",
    "100",
    report.hash,
    ids,
  );
  await database.saveEvidenceConfirmers(
    "site-a",
    "100",
    report.hash,
    ids.slice(0, 3),
  );
  const stored = ids.map((accountId) => ({ hash: report.hash, accountId }));
  assert.deepEqual(
    await new Database(adapter).listEvidenceConfirmers("site-a", "100"),
    stored,
  );
  assert.deepEqual(await database.listEvidenceConfirmers("site-b", "100"), []);
  assert.deepEqual(await database.listEvidenceConfirmers("site-a", "101"), []);
  await database.reset("site-a");
  assert.deepEqual(
    await database.listEvidenceConfirmers("site-a", "100"),
    stored,
  );
  for (const invalid of ["", "  ", "x".repeat(129)])
    await assert.rejects(
      database.saveEvidenceConfirmers("site-a", "100", report.hash, [
        "fictional-valid",
        invalid,
      ]),
      /Invalid confirmer account id/,
    );
  assert.equal(
    (await database.listEvidenceConfirmers("site-a", "100")).length,
    101,
  );
  assert.ok(
    adapter.calls
      .filter(({ statement }) =>
        statement.includes("asfound_evidence_confirmers"),
      )
      .every(({ statement }) => statement.includes("site_id")),
  );
});

test("R8-D follow-up: one stored input is read by site, issue, hash and receipt", async () => {
  const { adapter, database } = fixture();
  const input = (receipt: string, headline: string) => ({
    hash: report.hash,
    receipt,
    headline,
    evidence: `${headline} context\nlook-back ${report.hash}`,
  });
  for (const [site, issueId, receipt, headline] of [
    ["site-a", "100", "b".repeat(64), "First"],
    ["site-a", "100", "c".repeat(64), "Second"],
    ["site-a", "101", "b".repeat(64), "Other issue"],
    ["site-b", "100", "b".repeat(64), "Other site"],
  ])
    await database.saveEvidenceInput(site, issueId, input(receipt, headline));
  assert.deepEqual(
    await database.getEvidenceInput(
      "site-a",
      "100",
      report.hash,
      "c".repeat(64),
    ),
    { headline: "Second", evidence: input("c", "Second").evidence },
  );
  for (const [site, issueId, hash, receipt] of [
    ["site-c", "100", report.hash, "b".repeat(64)],
    ["site-a", "102", report.hash, "b".repeat(64)],
    ["site-a", "100", "d".repeat(64), "b".repeat(64)],
    ["site-a", "100", report.hash, "e".repeat(64)],
  ])
    assert.equal(
      await database.getEvidenceInput(site, issueId, hash, receipt),
      undefined,
    );
  assert.deepEqual(adapter.calls.at(-1), {
    statement:
      "SELECT headline, evidence FROM asfound_evidence_inputs WHERE site_id = ? AND issue_id = ? AND run_hash = ? AND receipt = ?",
    parameters: ["site-a", "100", report.hash, "e".repeat(64)],
  });
});

test("R8-D follow-up: deleting a work item's evidence is site and issue scoped, keeps hash-only guards and retries after interruption", async () => {
  const { adapter, database } = fixture();
  const input = {
    hash: report.hash,
    receipt: "b".repeat(64),
    headline: "Stored context",
    evidence: `https://example.invalid/procedure\nlook-back ${report.hash}`,
  };
  const targets = [
    ["site-a", "100"],
    ["site-a", "101"],
    ["site-b", "100"],
  ];
  const lot = sampleRecords().find(({ kind }) => kind === "lot");
  assert.ok(lot?.kind === "lot");
  for (const [site, issueId] of targets) {
    await database.saveEvidenceInput(site, issueId, input);
    await database.saveEvidenceConfirmers(site, issueId, report.hash, [
      "fictional-alice",
    ]);
    await database.preserveLotCustomerConflict(site, issueId, {
      projectId: settings.projectId,
      lotId: lot.data.id,
      jiraCustomer: "Corrected customer",
      sqlCustomer: lot.data.customer,
    });
  }
  await database.addEvidenceSource("site-a", "100", report.hash, input.receipt);
  assert.equal(
    await database.claimEvidencePost("site-a", "100", report.hash, "owner"),
    true,
  );
  adapter.failAfterQuery = "DELETE FROM asfound_evidence_confirmers";
  await assert.rejects(
    database.deleteEvidence("site-a", "100"),
    /acknowledgement interrupted/,
  );
  await new Database(adapter).deleteEvidence("site-a", "100");
  assert.deepEqual(await database.listEvidenceInputs("site-a", "100"), []);
  assert.deepEqual(await database.listEvidenceConfirmers("site-a", "100"), []);
  assert.deepEqual([...(await database.lotCustomerConflicts("site-a")).keys()], ["101"]);
  assert.deepEqual([...(await database.lotCustomerConflicts("site-b")).keys()], ["100"]);
  for (const [site, issueId] of targets.slice(1)) {
    assert.deepEqual(await database.listEvidenceInputs(site, issueId), [input]);
    assert.deepEqual(await database.listEvidenceConfirmers(site, issueId), [
      { hash: report.hash, accountId: "fictional-alice" },
    ]);
  }
  assert.deepEqual(await database.listEvidenceSources("site-a", "100"), [
    { hash: report.hash, receipt: input.receipt },
  ]);
  assert.deepEqual(await database.listEvidenceClaims("site-a", "100"), [
    { hash: report.hash, owner: "owner" },
  ]);
  const deletes = adapter.calls.filter(({ statement }) =>
    statement.startsWith("DELETE FROM asfound_evidence_"),
  );
  assert.equal(deletes.length, 4);
  assert.ok(
    deletes.every(
      ({ statement, parameters }) =>
        statement.endsWith("WHERE site_id = ? AND issue_id = ?") &&
        parameters.join() === "site-a,100",
    ),
  );
});

test("R8-D round ten: the confirmer migration retries safely after its acknowledgement is lost", async () => {
  const adapter = await earlierSchema(14);
  adapter.failMigration = "asfound_016_evidence_confirmers";
  const upgraded = new Database(adapter);
  await assert.rejects(
    upgraded.ensureSchema(),
    /Migration acknowledgement interrupted/,
  );
  await upgraded.ensureSchema();
  assert.equal(adapter.migrations.size, 27);
  assert.deepEqual(await upgraded.listEvidenceConfirmers("site-a", "100"), []);
  assert.equal(
    adapter.executedMigrations.filter(
      (name) => name === "asfound_016_evidence_confirmers",
    ).length,
    2,
  );
  assert.ok(
    adapter.migrationStatements
      .find(({ name }) => name === "asfound_016_evidence_confirmers")!
      .statement.startsWith(
        "CREATE TABLE IF NOT EXISTS asfound_evidence_confirmers",
      ),
  );
});

test("pending revert guards are kept per work item and change until completed", async () => {
  const database = new Database(new MemorySql());
  await database.queueReleaseGuard("site-a", {
    issueId: "200",
    changeId: "9",
    from: "41",
  });
  await database.queueReleaseGuard("site-a", {
    issueId: "200",
    changeId: "9",
    from: "42",
  });
  await database.queueReleaseGuard("site-a", {
    issueId: "100",
    changeId: "",
    from: "41",
  });
  await database.queueReleaseGuard("site-b", {
    issueId: "100",
    changeId: "",
    from: "41",
  });
  assert.deepEqual(await database.listReleaseGuards("site-a"), [
    { issueId: "100", changeId: "", from: "41" },
    { issueId: "200", changeId: "9", from: "42" },
  ]);
  await database.completeReleaseGuard("site-a", "200", "9");
  assert.deepEqual(await database.listReleaseGuards("site-a"), [
    { issueId: "100", changeId: "", from: "41" },
  ]);
  assert.equal((await database.listReleaseGuards("site-b")).length, 1);
});

test("release intake journals a guard before its table exists and survives upgrade", async () => {
  const adapter = await earlierSchema(15);
  const database = new Database(adapter, undefined, { deferSchema: true });
  const guard = { issueId: "200", changeId: "9", from: "41" };
  await adapter.execute(
    "INSERT INTO asfound_settings (site_id, settings_json) VALUES (?, ?)",
    ["site-a", JSON.stringify(settings)],
  );
  const intake = database.releaseGuardIntake();
  const migrations = adapter.migrationCalls;
  assert.deepEqual(await intake.getSettings("site-a"), settings);
  await intake.queueReleaseGuard("site-a", guard);
  await intake.queueReleaseGuard("site-a", guard);
  await assert.rejects(database.listReleaseGuards("site-a"), StoragePendingError);
  assert.equal(adapter.migrationCalls, migrations);

  await new Database(adapter).ensureSchema();
  assert.deepEqual(await database.listReleaseGuards("site-a"), [guard]);
  assert.deepEqual(await database.listReleaseGuards("site-b"), []);
  await database.reset("site-a");
  assert.deepEqual(await database.listReleaseGuards("site-a"), [guard]);
  // The same change can be delivered again once the ordinary queue exists.
  await intake.queueReleaseGuard("site-a", guard);
  assert.deepEqual(await database.listReleaseGuards("site-a"), [guard]);
  await database.completeReleaseGuard("site-a", guard.issueId, guard.changeId);
  assert.deepEqual(await database.listReleaseGuards("site-a"), []);
});

test("accepted checks retain reference, source and assessment atomically across a lost acknowledgement", async () => {
  const { adapter, database } = fixture();
  const check = {
    ...lab.checks![0],
    instrumentId: "BAL-01",
    at: "2026-08-05T00:00:00.000Z",
    referenceId: "REF-B",
    source: "Independent reference certificate 42",
    assessment: {
      calibrationId: "FAILED-1",
      checkStability: "since-calibration" as const,
    },
  };
  adapter.failAfterQuery = "INSERT INTO asfound_checks";
  await assert.rejects(
    database.putChecks("site-a", [check]),
    /acknowledgement interrupted/,
  );
  const cold = new Database(adapter);
  assert.deepEqual(await cold.listChecks("site-a"), [check]);
  await cold.putChecks("site-a", [check]);
  assert.deepEqual(await cold.listChecks("site-a"), [check]);
  assert.deepEqual(await cold.listChecks("site-b"), []);
  const calibration = {
    id: "FAILED-1",
    instrumentId: SAMPLE_FAILURE.instrumentId,
    at: SAMPLE_FAILURE.at,
    link: "relative" as const,
    result: "fail" as const,
    asFound: SAMPLE_FAILURE.asFound,
    asFoundU: SAMPLE_FAILURE.asFoundU,
    k: 2,
    adjusted: false,
  };
  const replay = reportForCalibration(
    { ...lab, checks: await cold.listChecks("site-a") },
    calibration,
    "bounded",
  );
  assert.deepEqual(
    replay,
    reportForCalibration({ ...lab, checks: [check] }, calibration, "bounded"),
  );
  assert.deepEqual(replay.stableChecks, [check.id]);
  await cold.putChecks("site-a", [
    {
      ...check,
      assessment: { ...check.assessment, calibrationId: "ANOTHER-FAILURE" },
    },
  ]);
  const unrelated = reportForCalibration(
    { ...lab, checks: await cold.listChecks("site-a") },
    calibration,
    "bounded",
  );
  assert.doesNotMatch(
    unrelated.assumptions.join("\n"),
    /Check stability since calibration/,
  );
  assert.notEqual(unrelated.hash, replay.hash);
});

test("accepted check rollback deletes only its site and id and safely retries a lost acknowledgement", async () => {
  const { adapter, database } = fixture();
  const check = {
    ...lab.checks![0],
    id: "conflicting-check",
    referenceId: "REF-B",
    source: "Independent reference certificate 42",
    assessment: {
      calibrationId: "FAILED-1",
      checkStability: "since-calibration" as const,
    },
  };
  const previous = { ...check, id: "previously-accepted" };
  const hostileSite = "site-a' OR 1=1 --";
  const hostileId = "conflicting-check' OR 1=1 --";
  await database.putChecks("site-a", [check, previous]);
  await database.putChecks("site-b", [check]);
  await database.putChecks(hostileSite, [check]);
  await database.deleteCheck("site-a", hostileId);
  assert.equal((await database.listChecks("site-a")).length, 2);
  adapter.failAfterQuery = "DELETE FROM asfound_checks";
  await assert.rejects(
    database.deleteCheck("site-a", check.id),
    /acknowledgement interrupted/,
  );
  const cold = new Database(adapter);
  assert.deepEqual(await cold.listChecks("site-a"), [previous]);
  await cold.deleteCheck("site-a", check.id);
  await cold.deleteCheck("site-a", check.id);
  assert.deepEqual(await cold.listChecks("site-a"), [previous]);
  assert.deepEqual(await cold.listChecks("site-b"), [check]);
  assert.deepEqual(await cold.listChecks(hostileSite), [check]);
  await cold.deleteCheck(hostileSite, check.id);
  assert.deepEqual(await cold.listChecks(hostileSite), []);
  assert.deepEqual(await cold.listChecks("site-b"), [check]);
  const deletes = adapter.calls.filter(({ statement }) =>
    statement.startsWith("DELETE FROM asfound_checks"),
  );
  assert.deepEqual(
    deletes.map(({ parameters }) => parameters),
    [
      ["site-a", hostileId],
      ["site-a", check.id],
      ["site-a", check.id],
      ["site-a", check.id],
      [hostileSite, check.id],
    ],
  );
  assert.ok(
    deletes.every(
      ({ statement }) =>
        statement ===
        "DELETE FROM asfound_checks WHERE site_id = ? AND row_id = ?",
    ),
  );
});

test("read-only database views use only SELECT on cold reads and refuse mutation before adapter execution", async () => {
  const { adapter, database } = fixture();
  await database.saveSettings("site-a", settings);
  await database.putRecord("site-a", record, "100", "LAB-1", true);
  await database.putChecks("site-a", lab.checks!);
  const migrations = adapter.migrationCalls;
  adapter.calls.length = 0;
  const readonly = new Database(adapter).readOnly();
  await Promise.all([readonly.ensureSchema(), readonly.ensureSchema()]);
  assert.deepEqual(await readonly.getSettings("site-a"), settings);
  assert.deepEqual(await readonly.listRecords("site-a"), [
    { record, issueId: "100", issueKey: "LAB-1", ready: true },
  ]);
  assert.deepEqual(await readonly.listChecks("site-a"), lab.checks);
  assert.equal(
    adapter.calls.filter(({ statement }) =>
      statement.includes("FROM asfound_schema"),
    ).length,
    1,
  );
  for (const action of [
    () => readonly.saveSettings("site-a", settings),
    () => readonly.setResetting("site-a", true),
    () => readonly.deleteRecord("site-a", record.kind, record.data.id),
    () => readonly.acquireLease("site-a", "sample", "preview"),
    () => readonly.putChecks("site-a", lab.checks!),
    () => readonly.deleteCheck("site-a", lab.checks![0].id),
    () => readonly.reset("site-a"),
  ])
    await assert.rejects(action(), /read-only/);
  assert.equal(adapter.migrationCalls, migrations);
  assert.ok(
    adapter.calls.every(({ statement }) => /^\s*SELECT\b/i.test(statement)),
  );
  await database.setResetting("site-a", true);
  assert.equal(await readonly.isResetting("site-a"), true);
});

test("read-only database views refuse locking reads and stacked statements before adapter execution", async () => {
  const { adapter } = fixture();
  const readonly = new Database(adapter).readOnly()["adapter"];
  for (const statement of [
    "SELECT settings_json FROM asfound_settings WHERE site = ? FOR UPDATE",
    "select * from asfound_records\nfor   share",
    "SELECT * FROM asfound_records LOCK IN SHARE MODE",
    "SELECT 1; DELETE FROM asfound_records",
    "SELECT 1;",
    "SELECT ';'",
  ])
    await assert.rejects(
      readonly.execute(statement, []),
      /read-only/,
      statement,
    );
  assert.equal(adapter.calls.length, 0);
  await readonly.execute("SELECT 1", []);
  assert.equal(adapter.calls.length, 1);
});

test("read-only database views never initialize missing or old schema and can retry once it exists", async () => {
  const { adapter, database } = fixture();
  const readonly = database.readOnly();
  await assert.rejects(readonly.getSettings("site-a"), /Table does not exist/);
  assert.equal(adapter.migrationCalls, 0);
  assert.equal(adapter.calls.length, 1);
  await database.saveSettings("site-a", settings);
  assert.deepEqual(await readonly.getSettings("site-a"), settings);
  adapter.db.prepare("UPDATE asfound_schema SET version = 3").run();
  const migrations = adapter.migrationCalls;
  adapter.calls.length = 0;
  await assert.rejects(
    new Database(adapter).readOnly().ensureSchema(),
    /schema.*unavailable/,
  );
  assert.equal(adapter.migrationCalls, migrations);
  assert.deepEqual(adapter.calls, [
    {
      statement: "SELECT version FROM asfound_schema WHERE version IN (?, ?)",
      parameters: [5, 6],
    },
  ]);
});

for (const recordsMode of ["jira", "forge-storage"] as const) {
  for (const access of ["allowed", "browse-denied", "hidden-item"] as const) {
    test(`cold SQL ${recordsMode} what-if resolver makes no writes when ${access}`, async () => {
      const { adapter, database } = fixture();
      const site = "preview-site";
      const configured = { ...settings, recordsMode };
      const records = sampleRecords();
      const issues = new Map<string, JiraIssue>();
      const issueIds = new Map(
        records.map((record, index) => [
          `${record.kind}:${record.data.id}`,
          String(30_000 + index),
        ]),
      );
      await database.saveSettings(site, configured);
      for (const record of records) {
        const id = issueIds.get(`${record.kind}:${record.data.id}`)!;
        const targets =
          record.kind === "calibration"
            ? [
                record.data.instrumentId,
                ...(record.data.standardId ? [record.data.standardId] : []),
              ]
            : record.kind === "lot"
              ? record.data.instrumentIds
              : [];
        issues.set(id, {
          id,
          key: `LAB-${id}`,
          fields: {
            project: { id: configured.projectId },
            status: { name: "To Do" },
            labels: [SAMPLE_LABEL],
            issuelinks: targets.map((target) => ({
              type: { id: configured.linkTypeId },
              outwardIssue: { id: issueIds.get(`instrument:${target}`)! },
            })),
          },
          properties: { asfound: record },
        });
        await database.putRecord(site, record, id, `LAB-${id}`, true);
      }
      await database.putMeasurements(
        site,
        lab.measurements.map((row) => ({
          lotIssueId: issueIds.get(`lot:${row.lot}`)!,
          row,
        })),
      );
      await database.putChecks(site, lab.checks!);
      const failure = records.find(
        (record) =>
          record.kind === "calibration" && record.data.id === SAMPLE_FAILURE_ID,
      )!;
      assert.equal(failure.kind, "calibration");
      if (failure.kind !== "calibration")
        assert.fail("Expected failed calibration");
      const issueId = issueIds.get(`calibration:${failure.data.id}`)!;
      const hiddenId = issueIds.get("instrument:BAL-01")!;
      const jiraCalls: { path: string; method: string }[] = [];
      const transport =
        (asUser: boolean): JiraTransport =>
        async (path, options) => {
          jiraCalls.push({ path, method: options.method });
          assert.equal(options.method, "GET");
          const url = new URL(path, "https://fictional.invalid");
          if (url.pathname === "/rest/api/3/mypermissions") {
            assert.equal(asUser, true);
            assert.equal(
              url.searchParams.get("permissions"),
              "BROWSE_PROJECTS",
            );
            assert.equal(
              url.searchParams.get("projectId"),
              configured.projectId,
            );
            return {
              status: 200,
              ok: true,
              text: async () =>
                JSON.stringify({
                  permissions: {
                    BROWSE_PROJECTS: {
                      havePermission: access !== "browse-denied",
                    },
                  },
                }),
            };
          }
          const match = /^\/rest\/api\/3\/issue\/(\d+)$/.exec(url.pathname);
          assert.ok(match, `Unexpected mock path ${path}`);
          const issue = issues.get(match[1]);
          assert.ok(issue);
          if (asUser && access === "hidden-item" && issue.id === hiddenId)
            return { status: 403, ok: false, text: async () => "Issue hidden" };
          return {
            status: 200,
            ok: true,
            text: async () => JSON.stringify(issue),
          };
        };
      const jira = new Jira(transport(false));
      const user = new Jira(transport(true));
      let mutations = 0;
      const migrations = adapter.migrationCalls;
      adapter.calls.length = 0;
      adapter.migrate = async () => {
        mutations++;
        assert.fail("Preview attempted a schema migration");
      };
      adapter.beforeQuery = async (statement) => {
        if (!/^\s*SELECT\b/i.test(statement)) {
          mutations++;
          assert.fail(`Preview attempted SQL mutation ${statement}`);
        }
      };
      const cold = new Database(adapter);
      const service = new LabService(cold, jira);
      const readService = new LabService(
        new Database(adapter).readOnly(),
        user,
      );
      const resolver = createLabResolver({
        db: cold,
        readDb: cold.readOnly(),
        readService,
        user,
        service,
        appContext: () => ({}),
        containment: new ContainmentService(cold, jira, service),
      });
      const input = {
        error: 60,
        pinnedOnset: "2026-06-15T00:00:00.000Z",
        checkStability: "since-calibration" as const,
        check: {
          id: "preview-check",
          instrumentId: "BAL-01",
          referenceId: "REF-B",
          at: "2026-08-05T00:00:00.000Z",
          value: 0.2,
          U: 0.1,
          k: 2,
          lower: -1,
          upper: 1,
          point: 100_000,
        },
      };
      const result = (await resolver(
        {
          call: {
            functionKey: "whatIf",
            payload: {
              ...input,
              revision:
                access === "allowed"
                  ? (
                      await new LabService(
                        new Database(adapter).readOnly(),
                        jira,
                      ).panelUnderLease(site, issueId)
                    ).revision
                  : "a".repeat(64),
            },
          },
          context: {
            cloudId: site,
            extension: {
              project: { id: configured.projectId },
              issue: { id: issueId },
            },
          },
        },
        { principal: { accountId: "fictional-reviewer" } },
      )) as {
        ok: boolean;
        error?: string;
        value?: Awaited<ReturnType<LabService["whatIf"]>>;
      };
      if (access === "allowed") {
        assert.equal(result.ok, true, result.error);
        const byTime = (
          a: { at: string; id: string },
          b: { at: string; id: string },
        ) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id);
        const expectedLab: Lab = {
          instruments: [...lab.instruments].sort((a, b) =>
            a.id.localeCompare(b.id),
          ),
          calibrations: [...lab.calibrations].sort(byTime),
          measurements: [...lab.measurements].sort(byTime),
          checks: [...lab.checks!].sort(byTime),
        };
        const calibration = { ...failure.data, asFound: input.error };
        const failureInput = {
          instrumentId: calibration.instrumentId,
          at: calibration.at,
          asFound: calibration.asFound,
          asFoundU: calibration.asFoundU,
          k: calibration.k,
          point: calibration.point,
          dateSource: "Jira calibration property",
        };
        const expected = {
          saved: false,
          report: lookBack(
            { ...expectedLab, checks: [...expectedLab.checks!, input.check] },
            failureInput,
            configured.policy,
            calibration,
            input,
          ),
          ranking: rankChecks(
            expectedLab,
            failureInput,
            [input.check],
            configured.policy,
            calibration,
            input,
          ),
        };
        assert.deepEqual(result.value, JSON.parse(JSON.stringify(expected)));
        assert.deepEqual(
          await new LabService(
            new Database(adapter).readOnly(),
            jira,
          ).whatIf(site, issueId, input),
          expected,
        );
      } else {
        assert.deepEqual(result, {
          ok: false,
          error: "The requested evidence is unavailable.",
        });
        assert.equal(
          adapter.calls.some(({ statement }) =>
            statement.includes("FROM asfound_measurements"),
          ),
          false,
        );
      }
      assert.ok(adapter.calls.length > 0);
      assert.ok(
        adapter.calls.every(({ statement }) => /^\s*SELECT\b/i.test(statement)),
      );
      assert.equal(adapter.migrationCalls, migrations);
      assert.equal(mutations, 0);
      assert.ok(jiraCalls.every(({ method }) => method === "GET"));
    });
  }
}

test("R12 SQL reset clears a thermal site's records, rows, checks and event ledger and keeps another site", async () => {
  const { database } = fixture();
  for (const [site, sample] of [
    ["site-thermal", SAMPLES.thermal],
    ["site-mass", SAMPLES["mass-v2"]],
  ] as const) {
    for (const [index, record] of sampleRecords(sample).entries())
      await database.putRecord(
        site,
        record,
        String(500 + index),
        `LAB-${index}`,
        true,
      );
    const lab = sample.lab();
    await database.putMeasurements(
      site,
      lab.measurements.map((row) => ({ lotIssueId: "999", row })),
    );
    await database.putChecks(site, lab.checks ?? []);
    await database.putSampleEvents(site, "500", {
      version: 1,
      standardIssueId: "500",
      projectId: "10000",
      instrumentId: lab.instruments[0].id,
      events: [],
    });
  }
  await database.reset("site-thermal");
  assert.deepEqual(await database.listRecords("site-thermal"), []);
  assert.deepEqual(await database.listMeasurements("site-thermal"), []);
  assert.deepEqual(await database.listChecks("site-thermal"), []);
  assert.equal(
    await database.getSampleEvents("site-thermal", "500"),
    undefined,
  );
  assert.equal(await database.isResetting("site-thermal"), false);
  assert.equal(
    (await database.listRecords("site-mass")).length,
    sampleRecords(SAMPLES["mass-v2"]).length,
  );
  assert.ok(await database.getSampleEvents("site-mass", "500"));
});

test("sample event ownership ledger survives lost acknowledgements and stays site and standard isolated", async () => {
  const { adapter, database } = fixture();
  const setup = {
    version: 1,
    standardIssueId: "100",
    projectId: "10000",
    instrumentId: "REF-100G",
    events: [{ id: "event-1", pending: true }],
  };
  assert.equal(await database.getSampleEvents("site-a", "100"), undefined);
  adapter.failAfterQuery = "INSERT INTO asfound_sample_events";
  await assert.rejects(
    database.putSampleEvents("site-a", "100", setup),
    /acknowledgement interrupted/,
  );
  const cold = new Database(adapter);
  assert.deepEqual(await cold.getSampleEvents("site-a", "100"), setup);
  await cold.putSampleEvents("site-a", "100", setup);
  const recovered = {
    ...setup,
    events: [{ id: "event-1", pending: false, issueId: "200" }],
  };
  await cold.putSampleEvents("site-a", "100", recovered);
  assert.deepEqual(
    await new Database(adapter).getSampleEvents("site-a", "100"),
    recovered,
  );
  assert.equal(await cold.getSampleEvents("site-a", "101"), undefined);
  assert.equal(await cold.getSampleEvents("site-b", "100"), undefined);
  await cold.putSampleEvents("site-a", "101", {
    ...setup,
    standardIssueId: "101",
  });
  await cold.putSampleEvents("site-b", "100", setup);
  await assert.rejects(
    cold.readOnly().putSampleEvents("site-a", "100", recovered),
    /read-only/,
  );
  const hostile = "100' OR 1=1 --";
  await cold.putSampleEvents(hostile, hostile, setup);
  assert.deepEqual(await cold.getSampleEvents(hostile, hostile), setup);
  for (const { statement, parameters } of adapter.calls.filter(
    ({ statement }) => statement.includes("asfound_sample_events"),
  )) {
    assert.doesNotMatch(statement, /OR 1=1/);
    assert.ok(
      parameters.includes("site-a") ||
        parameters.includes("site-b") ||
        parameters.includes(hostile),
    );
  }
  adapter.failAfterQuery = "DELETE FROM asfound_sample_events";
  await assert.rejects(cold.reset("site-a"), /acknowledgement interrupted/);
  await new Database(adapter).reset("site-a");
  assert.equal(await cold.getSampleEvents("site-a", "100"), undefined);
  assert.equal(await cold.getSampleEvents("site-a", "101"), undefined);
  assert.deepEqual(await cold.getSampleEvents("site-b", "100"), setup);
  assert.deepEqual(await cold.getSampleEvents(hostile, hostile), setup);
});

test("sample event ledger migration retries after lost acknowledgement before marking the upgrade ready", async () => {
  const adapter = await earlierSchema(16);
  adapter.failMigration = "asfound_018_sample_events";
  const database = new Database(adapter);
  await assert.rejects(
    database.getSampleEvents("site-a", "100"),
    /Migration acknowledgement interrupted/,
  );
  assert.equal(await database.getSampleEvents("site-a", "100"), undefined);
  assert.equal(adapter.migrations.size, 27);
  assert.deepEqual(adapter.executedMigrations.slice(-12), [
    "asfound_018_sample_events",
    "asfound_018_sample_events",
    "asfound_019_sample_choice",
    "asfound_020_sample_creating",
    "asfound_021_sample_operation",
    "asfound_023_privacy_accounts",
    "asfound_024_property_cleanup",
    "asfound_025_privacy_reset_targets",
    "asfound_026_privacy_progress",
    "asfound_027_lot_customer_conflicts",
    "asfound_022_imported_cases",
    "asfound_028_case_review_bindings",
  ]);
  assert.deepEqual(
    adapter.db
      .prepare("SELECT version FROM asfound_schema")
      .all()
      .map((row) => row.version),
    [4, 6],
  );
});

async function caseFixture(reviewJira = new Jira(async () => {
  throw new Error("Unexpected Jira work-item request");
})) {
  const { adapter, database } = fixture();
  const site = "case-site";
  await database.saveSettings(site, settings);
  const json = readFileSync("test/fixtures/cases/pressure.json", "utf8");
  let allowed = true;
  let editable = true;
  let canCreate = true;
  let onPermission: (() => Promise<void>) | undefined;
  const jira = new Jira(async (path) => {
    if (path === `/rest/api/3/mypermissions?permissions=CREATE_ISSUES&projectId=${settings.projectId}`)
      return { status: 200, ok: true, text: async () => JSON.stringify({
        permissions: { CREATE_ISSUES: { havePermission: canCreate } },
      }) };
    throw new Error("Unexpected Jira work-item request");
  });
  const service = new LabService(database, jira);
  const readDb = database.readOnly();
  const user = {
    issue: jira.issue.bind(jira),
    evidenceHandoff: jira.evidenceHandoff.bind(jira),
    evidenceComment: jira.evidenceComment.bind(jira),
    evidenceReceipts: jira.evidenceReceipts.bind(jira),
    async requirePermission(project: string, permission: string) {
      if (!allowed || (permission === "EDIT_ISSUES" && !editable))
        throw new Error("Permission denied");
      if (permission === "CREATE_ISSUES") await jira.requirePermission(project, permission);
      await onPermission?.();
    },
  };
  const appContext = () => ({});
  const resolver = createLabResolver({
    db: database,
    readDb,
    user,
    service,
    readService: new LabService(readDb, jira),
    appContext,
    containment: new ContainmentService(database, jira, service),
    caseHandlers: createCaseHandlers({
      readDb, db: database, user, appContext, reviewJira,
      labPath: (key: string) => `/jira/software/projects/${key}/apps/test/env`,
    }),
  });
  async function invoke<T>(
    functionKey: string,
    payload?: Record<string, unknown>,
    project = settings.projectId,
    cloudId = site,
    authenticated = true,
  ) {
    const reply = (await resolver(
      {
        call: { functionKey, payload },
        context: {
          cloudId,
          accountId: "untrusted-reviewer",
          extension: { project: { id: project } },
        },
      },
      authenticated ? { principal: { accountId: "reviewer" } } : {},
    )) as { ok: true; value: T } | { ok: false; error: string };
    if (!reply.ok) throw new Error(reply.error);
    return reply.value;
  }
  return {
    adapter,
    database,
    site,
    json,
    invoke,
    onPermission: (callback: () => Promise<void>) => {
      onPermission = callback;
    },
    denyBrowse: () => {
      allowed = false;
    },
    denyEdit: () => {
      editable = false;
    },
    allowCreate: (allowed: boolean) => {
      canCreate = allowed;
    },
  };
}

test("a definitive Jira review rejection clears only its claim across settings and case changes", async () => {
  let posts = 0;
  let rejectCreate: () => Promise<void>;
  const jira = new Jira(async (path, request) => {
    if (path === `/rest/api/3/project/${settings.projectId}`)
      return { status: 200, ok: true, text: async () => JSON.stringify({
        id: settings.projectId, key: "LAB", self: `https://jira.example${path}`,
      }) };
    assert.equal(path, "/rest/api/3/issue");
    assert.equal(request.method, "POST");
    if (++posts === 1) {
      await rejectCreate();
      return { status: 429, ok: false, text: async () => "" };
    }
    return { status: 200, ok: true, text: async () => JSON.stringify({ id: "321" }) };
  });
  const { adapter, database, site, json, invoke } = await caseFixture(jira);
  const preview = await invoke<CasePreview>("previewCase", { json });
  const saved = await invoke<CaseView>("importCase", { json, digest: preview.digest });
  const review = {
    caseId: saved.caseId, revision: saved.revision, calibrationId: saved.calibrationId,
    reportHash: saved.report!.hash, acknowledged: true,
  };
  const otherReview = {
    revision: saved.revision, calibrationId: saved.calibrationId!,
    reportHash: "a".repeat(64), label: "asfound-case-review-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    issueId: "456",
  };
  rejectCreate = async () => {
    await database.saveSettings(site, { ...settings, policy: "linear" });
    adapter.beforeQuery = async (statement) => {
      if (!statement.startsWith("UPDATE asfound_imported_cases")) return;
      adapter.beforeQuery = undefined;
      const current = (await database.getImportedCase(site, settings.projectId, saved.caseId))!;
      const snapshot = (await database.getSettingsSnapshot(site))!;
      assert.equal(await database.updateImportedCase(
        site, settings.projectId, JSON.parse(current.json), current, current.revision,
        snapshot.json, [...current.reviews, otherReview],
      ), true);
    };
  };
  await assert.rejects(invoke("createCaseReview", review), /rate limit \(HTTP 429\)/);
  const remaining = await database.getImportedCase(site, settings.projectId, saved.caseId);
  assert.deepEqual(remaining?.reviews, [otherReview]);
  const created = await invoke<CaseView>("createCaseReview", review);
  assert.equal(created.reviews?.find(({ reportHash }) => reportHash === review.reportHash)?.state, "current");
  assert.equal(posts, 2);
});

for (const [mode, title] of [
  ["ordinary", "imported case reviews require acknowledgement, bind evidence, and survive amendment as stale"],
  ["jira", "uncertain Jira review creation is recovered without a second POST and stale labels can be retried"],
  ["indexed", "an amendment recovers and marks an indexed pending Jira review stale"],
  ["sql", "an interrupted SQL claim acknowledgement still permits exactly one Jira review"],
] as const) {
test(title, async () => {
  const interrupted = mode === "jira" || mode === "indexed";
  const writes: { path: string; method: string; body: Record<string, unknown> }[] = [];
  let issueLabels: string[] = [];
  let issueDescription: unknown;
  let issueProperties: JiraIssue["properties"];
  let liveIssue: "available" | "unavailable" | "changed labels" | "changed description" | "moved" = "available";
  let allowStaleLabel = mode !== "jira";
  let searchFindsIssue = false;
  const jira = new Jira(async (path, request) => {
    let response: unknown;
    if (path === `/rest/api/3/project/${settings.projectId}`)
      response = {
        id: settings.projectId,
        key: "LAB",
        self: `https://jira.example/rest/api/3/project/${settings.projectId}`,
      };
    else if (path.startsWith("/rest/api/3/issue/321?")) {
      if (liveIssue === "unavailable") return { status: 404, ok: false, text: async () => "" };
      response = {
        id: "321", key: "LAB-321", properties: issueProperties,
        fields: {
          project: { id: liveIssue === "moved" ? "999" : settings.projectId },
          labels: liveIssue === "changed labels" ? ["asfound-case-review"] : issueLabels,
          description: liveIssue === "changed description" ? undefined : issueDescription,
        },
      };
    }
    else if (path === "/rest/api/3/search/jql") {
      assert.match(JSON.parse(request.body!).jql, /^project = 10000 AND labels = "asfound-case-review-[0-9a-f-]{36}"$/);
      response = { issues: searchFindsIssue ? [{
        id: "321", key: "LAB-321", fields: {
          project: { id: settings.projectId }, labels: issueLabels, description: issueDescription,
        },
      }] : [] };
    }
    else if (request.method === "POST" && path === "/rest/api/3/issue") {
      const body = JSON.parse(request.body!);
      writes.push({ path, method: request.method, body });
      issueLabels = body.fields.labels;
      issueDescription = body.fields.description;
      issueProperties = Object.fromEntries(
        (body.properties ?? []).map(({ key, value }: { key: string; value: unknown }) => [key, value]),
      );
      if (interrupted) throw new Error("Jira create acknowledgement interrupted");
      response = { id: "321", key: "LAB-321" };
    } else if (request.method === "PUT" && path === "/rest/api/3/issue/321") {
      const body = JSON.parse(request.body!);
      writes.push({ path, method: request.method, body });
      if (!allowStaleLabel) return { status: 403, ok: false, text: async () => "" };
      issueLabels.push(body.update.labels[0].add);
    } else throw new Error(`Unexpected Jira request ${request.method} ${path}`);
    return { status: 200, ok: true, text: async () => response ? JSON.stringify(response) : "" };
  });
  const { adapter, database, site, json, invoke, denyEdit, allowCreate } = await caseFixture(jira);
  const preview = await invoke<CasePreview>("previewCase", { json });
  const saved = await invoke<CaseView>("importCase", { json, digest: preview.digest });
  const review = {
    caseId: saved.caseId, revision: saved.revision,
    calibrationId: saved.calibrationId, reportHash: saved.report!.hash,
    acknowledged: true,
  };
  const { acknowledged: _acknowledged, ...check } = review;
  await assert.rejects(invoke("checkCaseReview", check), /no longer available/i);
  await assert.rejects(invoke("createCaseReview", { ...review, acknowledged: false }), /acknowledge/i);
  await assert.rejects(invoke("createCaseReview", { ...review, reportHash: "old" }), /changed/i);
  allowCreate(false);
  await assert.rejects(invoke("createCaseReview", review), {
    message: "Create work items permission is required for this lab.",
  });
  allowCreate(true);
  assert.equal(writes.length, 0);
  if (mode === "sql") adapter.failAfterQuery = "UPDATE asfound_imported_cases";
  const requests = await Promise.allSettled([
    invoke<CaseView>("createCaseReview", review),
    invoke<CaseView>("createCaseReview", review),
  ]);
  const [{ id, instrumentId, at, value, lot }] = saved.measurements;
  const amendment = {
    caseId: saved.caseId, revision: saved.revision,
    rows: [{ id, instrumentId, at, value: value + 1, lot }],
  };
  if (interrupted) {
    assert.ok(requests.every((result) => result.status === "rejected"));
    await assert.rejects(invoke("checkCaseReview", check), /yet to confirm/i);
    assert.equal((await invoke<CaseView>("openCase", { caseId: saved.caseId })).reviews?.[0].state, "pending");
    if (mode === "indexed") {
      searchFindsIssue = true;
      for (liveIssue of ["unavailable", "changed labels", "moved"] as const) {
        await assert.rejects(invoke("checkCaseReview", check), /unavailable|does not match/i, liveIssue);
        const [pending] = (await invoke<CaseView>("openCase", { caseId: saved.caseId })).reviews!;
        assert.equal(pending.state, "pending");
        assert.equal(pending.hasIssue, false);
      }
      // A new create marker remains useful through ordinary description edits.
      liveIssue = "changed description";
      const recovered = await invoke<CaseView>("checkCaseReview", check);
      assert.equal(recovered.reviews?.[0].state, "pending");
      assert.equal(recovered.reviews?.[0].hasIssue, true);
      liveIssue = "available";
    }
  } else {
    assert.ok(requests.some((result) => result.status === "fulfilled"));
    const created = await invoke<CaseView>("createCaseReview", review);
    assert.equal(created.reviews?.[0].state, "current");
    assert.equal(await invoke("openCaseReview", check), "LAB-321");
  }
  assert.equal(writes.length, 1);
  const fields = writes[0].body.fields as {
    project: unknown; issuetype: unknown; description: unknown;
  };
  assert.deepEqual(fields.project, { id: settings.projectId });
  assert.deepEqual(fields.issuetype, { id: settings.issueTypeId });
  assert.deepEqual(fields.description, {
    type: "doc",
    version: 1,
    content: [
      ...[
        `Imported case: ${saved.caseId}`,
        `Case revision: ${saved.revision}`,
        `Failed calibration: ${saved.calibrationId}`,
        "Saved policy: step",
        `Assessment evidence: ${saved.report!.hash}`,
        "Look-back verdicts: 1 still conforms, 0 not made worse, 0 not accepted at release, 0 indeterminate, 2 now fails.",
        "Affected lots: SEAL-2605-A, SEAL-2606-B.",
        "Affected measurements: PRS-READ-001, PRS-READ-003.",
        "Dated evidence IDs: PRS-MAINT-0722, PRS-DEV-1019.",
        "The requester acknowledged this saved evidence for human review. Review issues carry no release or hold authority.",
      ].map((text) => ({ type: "paragraph", content: [{ type: "text", text }] })),
      {
        type: "paragraph",
        content: [{
          type: "text", text: "Open Containment Lab",
          marks: [{ type: "link", attrs: { href: "https://jira.example/jira/software/projects/LAB/apps/test/env" } }],
        }],
      },
    ],
  });
  assert.doesNotMatch(JSON.stringify(writes[0].body), /Harbor Components|asfound-sample-v1/);
  if (mode === "indexed") searchFindsIssue = true;
  const reviewed = await invoke<CaseView>("previewCaseAmendment", amendment);
  await assert.rejects(
    invoke("amendCaseMeasurements", { ...amendment, digest: saved.digest }),
    /calculation semantics changed.*preview/i,
  );
  assert.equal((await invoke<CaseView>("openCase", { caseId: saved.caseId })).revision, saved.revision);
  assert.equal(writes.length, 1);
  const amended = await invoke<CaseView>("amendCaseMeasurements", { ...amendment, digest: reviewed.digest });
  assert.equal(amended.reviews?.[0].state, "stale");
  assert.equal(amended.reviews?.[0].jiraStalePending, mode === "jira");
  assert.deepEqual(writes.map(({ method }) => method), mode === "jira" ? ["POST"] : ["POST", "PUT"]);
  const stale = {
    caseId: amended.caseId, revision: amended.revision, calibrationId: saved.calibrationId,
    reviewRevision: saved.revision, reportHash: saved.report!.hash,
  };
  if (mode === "jira") {
    assert.ok(!issueLabels.includes("asfound-case-review-stale"));
    await assert.rejects(invoke("syncStaleCaseReview", stale), /yet to confirm/i);
    searchFindsIssue = true;
    await assert.rejects(
      invoke("syncStaleCaseReview", stale),
      /The requested evidence is unavailable\./,
    );
    allowStaleLabel = true;
    const synced = await invoke<CaseView>("syncStaleCaseReview", stale);
    assert.equal(synced.reviews?.[0].jiraStalePending, false);
    assert.equal(synced.reviews?.[0].state, "stale");
    assert.deepEqual(writes.map(({ method }) => method), ["POST", "PUT", "PUT"]);
  }
  assert.ok(issueLabels.includes("asfound-case-review-stale"));
  if (mode === "ordinary") {
    issueLabels = issueLabels.filter((label) => label !== "asfound-case-review-stale");
    await invoke("syncStaleCaseReview", stale);
    await invoke("syncStaleCaseReview", stale);
    assert.ok(issueLabels.includes("asfound-case-review-stale"));
    assert.deepEqual(writes.map(({ method }) => method), ["POST", "PUT", "PUT"]);
  }
  await assert.rejects(invoke("createCaseReview", review), /changed/i);
  assert.deepEqual(await database.listRecords(site), []);
  const issue = await jira.issue("321");
  assert.equal(Object.hasOwn(issue.properties ?? {}, "asfound"), false);
  assert.equal(Object.hasOwn(issue.properties ?? {}, "asfound-containment"), false);
  const containment = new ContainmentService(database, jira, new LabService(database, jira));
  assert.equal(await containment.validateRelease(site, "321", "Released"), false);
  assert.equal(await containment.queueReleaseGuard(site, "321", { id: "1", from: "10" }), false);
  assert.equal(await database.getContainment(site, "321"), undefined);
  denyEdit();
  await assert.rejects(invoke("createCaseReview", { ...review, revision: amended.revision, reportHash: amended.report!.hash }), /Containment stopped on an unexpected reply from Jira or storage/);
});
}

test("a create response after amendment recovery returns the confirmed stale review", async () => {
  let issue: JiraIssue;
  let amendDuringCreate: () => Promise<void>;
  const jira = new Jira(async (path, request) => {
    let response: unknown;
    if (path === `/rest/api/3/project/${settings.projectId}`)
      response = { id: settings.projectId, key: "LAB", self: `https://jira.example${path}` };
    else if (path === "/rest/api/3/issue" && request.method === "POST") {
      const body = JSON.parse(request.body!) as {
        fields: JiraIssue["fields"]; properties: { key: string; value: unknown }[];
      };
      issue = {
        id: "321", key: "LAB-321", fields: body.fields,
        properties: Object.fromEntries(body.properties.map(({ key, value }) => [key, value])),
      };
      await amendDuringCreate();
      response = { id: issue.id };
    } else if (path === "/rest/api/3/search/jql") {
      response = { issues: [issue] };
    } else if (path.startsWith("/rest/api/3/issue/321?")) {
      response = issue;
    } else if (path === "/rest/api/3/issue/321" && request.method === "PUT") {
      issue.fields.labels.push(JSON.parse(request.body!).update.labels[0].add);
    } else throw new Error(`Unexpected Jira request ${request.method} ${path}`);
    return { status: 200, ok: true, text: async () => response ? JSON.stringify(response) : "" };
  });
  const { adapter, json, invoke } = await caseFixture(jira);
  const preview = await invoke<CasePreview>("previewCase", { json });
  const saved = await invoke<CaseView>("importCase", { json, digest: preview.digest });
  const [{ id, instrumentId, at, value, lot }] = saved.measurements;
  const amendment = {
    caseId: saved.caseId, revision: saved.revision,
    rows: [{ id, instrumentId, at, value: value + 1, lot }],
  };
  const reviewed = await invoke<CaseView>("previewCaseAmendment", amendment);
  amendDuringCreate = async () => {
    const amended = await invoke<CaseView>("amendCaseMeasurements", { ...amendment, digest: reviewed.digest });
    assert.equal(amended.reviews?.[0].jiraStalePending, false);
    // The amendment already saved the issue reference and stale label.
    adapter.failBeforeQuery = "UPDATE asfound_imported_cases";
  };
  const created = await invoke<CaseView>("createCaseReview", {
    caseId: saved.caseId, revision: saved.revision, calibrationId: saved.calibrationId,
    reportHash: saved.report!.hash, acknowledged: true,
  });
  assert.notEqual(created.revision, saved.revision);
  assert.equal(created.reviews?.[0].state, "stale");
  assert.equal(created.reviews?.[0].jiraStalePending, false);
});

test("pressure comparisons retain distinct measurement and shipment effects", async () => {
  const { json, invoke } = await caseFixture();
  const preview = await invoke<CasePreview>("previewCase", { json });
  const saved = await invoke<CaseView>("importCase", { json, digest: preview.digest });
  const [first, second] = saved.measurements;
  const rows = [
    { id: first.id, instrumentId: first.instrumentId, at: first.at, lot: first.lot, value: second.value },
    { id: second.id, instrumentId: second.instrumentId, at: second.at, lot: second.lot, value: first.value },
  ];
  const proposed = await invoke<CaseView>("previewCaseAmendment", { caseId: saved.caseId, revision: saved.revision, rows });
  const swap = proposed.comparison!;
  assert.deepEqual(swap.savedFailures, ["PRS-READ-001", "PRS-READ-003"]);
  assert.deepEqual(swap.proposedFailures, ["PRS-READ-002", "PRS-READ-003"]);
  assert.deepEqual(swap.measurements.map(({ id }) => id), ["PRS-READ-001", "PRS-READ-002"]);
  assert.deepEqual(swap.measurements.map(({ saved, proposed }) => [saved?.corrected, proposed?.corrected]), [
    ["102", "100"], ["100", "102"],
  ]);
  const customers = [{ customer: "Harbor Components", lots: ["SEAL-2605-A"] }];
  assert.deepEqual(swap.savedCustomers, customers);
  assert.deepEqual(swap.proposedCustomers, customers);
  const alternate = JSON.parse(json);
  alternate.lots[0].shipped = false;
  const shipment = (await invoke<CasePreview>("previewCase", { json: JSON.stringify(alternate) })).comparison!;
  assert.deepEqual(shipment.savedFailures, ["PRS-READ-001", "PRS-READ-003"]);
  assert.deepEqual(shipment.proposedFailures, ["PRS-READ-001", "PRS-READ-003"]);
  assert.deepEqual(shipment.savedCustomers, customers);
  assert.deepEqual(shipment.proposedCustomers, []);
  assert.deepEqual(shipment.measurements.map(({ id }) => id), ["PRS-READ-001", "PRS-READ-002"]);
  assert.deepEqual(shipment.measurements.map(({ saved, proposed }) => [
    saved?.corrected, proposed?.corrected, saved?.shipped, proposed?.shipped,
  ]), [
    ["102", "102", true, false], ["100", "100", true, false],
  ]);
  assert.deepEqual(await invoke("openCase", { caseId: saved.caseId }), saved);
});

test("pressure comparison shows both customer assignments after a customer-only edit", async () => {
  const { json, invoke } = await caseFixture();
  const preview = await invoke<CasePreview>("previewCase", { json });
  await invoke<CaseView>("importCase", { json, digest: preview.digest });
  const alternate = JSON.parse(json);
  alternate.lots[1].customer = "Ridge Assemblies";
  const comparison = (await invoke<CasePreview>("previewCase", { json: JSON.stringify(alternate) })).comparison!;
  assert.deepEqual(comparison.savedCustomers, comparison.proposedCustomers);
  assert.deepEqual(comparison.measurements.map(({ id }) => id), ["PRS-READ-003"]);
  const [{ saved, proposed }] = comparison.measurements;
  assert.deepEqual(saved, { ...proposed, customer: "Valley Assemblies" });
  assert.deepEqual(proposed, { ...saved, customer: "Ridge Assemblies" });
});

test("the configured lab resolver opens before sample creation and verifies the case principal", async () => {
  const { invoke, json, site } = await caseFixture();
  const lab = await invoke<LabView>("labSnapshot");
  assert.deepEqual(lab.lab.instruments, []);
  assert.deepEqual(lab.lookBacks, []);
  await assert.rejects(
    invoke("previewCase", { json }, settings.projectId, site, false),
    /configured software space/,
  );
  assert.deepEqual(await invoke("listCases"), { cases: [] });
});

test("case summaries stay within the response budget and page across collated IDs", async () => {
  const { adapter, site, invoke } = await caseFixture();
  const table = adapter.migrationStatements.find(
    ({ name }) => name === "asfound_022_imported_cases",
  )!;
  adapter.db.exec(
    "DROP TABLE asfound_imported_cases; " +
    table.statement.replace("case_id VARCHAR(128)", "case_id VARCHAR(128) COLLATE NOCASE"),
  );
  const ids = Array.from({ length: 8000 }, (_, index) =>
    `case-${String(index).padStart(5, "0")}-${"x".repeat(117)}`,
  );
  ids.splice(50, 0, ids[49].toUpperCase());
  const title = "検".repeat(200);
  const insert = adapter.db.prepare(
    "INSERT INTO asfound_imported_cases VALUES (?, ?, ?, ?, ?, 'step', 'digest', 'revision', '{}')",
  );
  for (const id of ids)
    insert.run(site, settings.projectId, createHash("sha256").update(id).digest("hex"), id, title);
  insert.run("other-site", settings.projectId, "other-site-key", "other-site-case", title);
  insert.run(site, "other-space", "other-space-key", "other-space-case", title);
  const expected = adapter.db.prepare(
    "SELECT case_id FROM asfound_imported_cases WHERE site_id = ? AND project_id = ? ORDER BY case_id, case_key",
  ).all(site, settings.projectId).map(({ case_id }) => String(case_id));
  assert.equal(expected[49].toLowerCase(), expected[50].toLowerCase());
  assert.ok(Buffer.byteLength(JSON.stringify(expected.map((caseId) => ({
    caseId, title, source: "imported",
  })))) > 4_500_000);

  let page = await invoke<CasePage>("listCases");
  assert.ok(!Array.isArray(page), "The case list returned an unbounded array.");
  assert.ok(page.nextCursor);
  await assert.rejects(
    invoke("listCases", { cursor: { ...page.nextCursor, caseKey: "0".repeat(64) } }),
    /cursor: Invalid caseKey/,
  );
  const seen: string[] = [];
  for (let index = 0; ; index++) {
    assert.ok(index < Math.ceil(expected.length / 50));
    assert.ok(page.cases.length > 0 && page.cases.length <= 50);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 4_500_000);
    assert.ok(page.cases.every((entry) => entry.title === title && entry.source === "imported"));
    seen.push(...page.cases.map(({ caseId }) => caseId));
    if (!page.nextCursor) break;
    assert.equal(page.nextCursor.caseId, seen.at(-1));
    page = await invoke<CasePage>("listCases", { cursor: page.nextCursor });
  }
  assert.equal(seen.length, expected.length);
  assert.ok(seen.every((id, index) => id === expected[index]));
});

test("case preview and import reject conflicting shipment, identity and limit members", async () => {
  const { adapter, json, invoke } = await caseFixture();
  for (const [original, duplicate, field] of [
    ['"shipped": true', '"shipped": true, "shipped": false', /lots\[1\]\.shipped/],
    ['"id": "PRS-READ-001"', '"id": "PRS-CERT-JAN", "id": "PRS-READ-001"', /measurements\[1\]\.id/],
    ['"upper": 101', '"upper": 103, "upper": 101', /lots\[1\]\.specifications\[1\]\.upper/],
  ] as const) {
    const corrupted = json.replace(original, duplicate);
    assert.notEqual(corrupted, json);
    const normalized = JSON.stringify(JSON.parse(corrupted));
    const { digest } = await invoke<CasePreview>("previewCase", { json: normalized });
    const calls = await Promise.allSettled([
      invoke("previewCase", { json: corrupted }),
      invoke("importCase", { json: corrupted, digest }),
    ]);
    assert.deepEqual(calls.map(({ status }) => status), ["rejected", "rejected"]);
    for (const result of calls) {
      assert.equal(result.status, "rejected");
      assert.match(String(result.reason), new RegExp(`${field.source}: duplicate JSON member`));
    }
  }
  assert.equal(adapter.calls.some(({ statement }) => statement.includes("INTO asfound_imported_cases")), false);
});

test("case preview is read-only and import is one durable write across errors, retry and sample reset", async () => {
  const { adapter, database, site, json, invoke } = await caseFixture();
  adapter.calls.length = 0;
  const preview = await invoke<CasePreview>("previewCase", { json });
  assert.equal(preview.source, "imported");
  assert.deepEqual(await invoke("listCases"), { cases: [] });
  assert.ok(
    adapter.calls.every(({ statement }) => /^SELECT\b/.test(statement)),
  );
  await assert.rejects(
    invoke("importCase", {
      json: json.replace('"version": 1', '"version": 2'),
      digest: preview.digest,
    }),
    /version/,
  );
  await assert.rejects(
    invoke("importCase", { json, digest: "0".repeat(64) }),
    /preview/i,
  );
  adapter.failBeforeQuery = "INTO asfound_imported_cases";
  await assert.rejects(
    invoke("importCase", { json, digest: preview.digest }),
    /Containment stopped on an unexpected reply from Jira or storage/,
  );
  assert.deepEqual(await invoke("listCases"), { cases: [] });
  adapter.failAfterQuery = "INTO asfound_imported_cases";
  await assert.rejects(
    invoke("importCase", { json, digest: preview.digest }),
    /Containment stopped on an unexpected reply from Jira or storage/,
  );
  const first = await invoke<CaseView>("importCase", {
    json,
    digest: preview.digest,
  });
  assert.equal(first.existingCase, "same-source");
  assert.equal(first.caseId, preview.caseId);
  assert.equal(first.report?.failure.dateSource, "Imported case calibration");
  assert.equal((await invoke<CasePage>("listCases")).cases.length, 1);
  const changedJson = JSON.stringify({
    ...JSON.parse(json),
    title: "Changed import",
  });
  const changed = await invoke<CasePreview>("previewCase", {
    json: changedJson,
  });
  assert.equal(changed.existingCase, "different-source");
  await assert.rejects(
    invoke("importCase", { json: changedJson, digest: changed.digest }),
    /already exists/i,
  );
  await database.putRecord(site, record, undefined, undefined, true);
  const service = new LabService(
    database,
    new Jira(async () => {
      throw new Error("Unexpected Jira request");
    }),
  );
  assert.equal((await service.resetSample(site)).done, false);
  assert.equal((await service.resetSample(site)).done, true);
  assert.deepEqual(await database.listRecords(site), []);
  assert.deepEqual(
    (await service.snapshot(site, undefined, true)).lab.instruments,
    [],
  );
  await assert.rejects(
    service.snapshot(site),
    /Finish creating the sample lab/,
  );
  assert.deepEqual(
    { ...await invoke<CaseView>("openCase", { caseId: preview.caseId }), existingCase: "same-source" },
    first,
  );
  const torqueJson = readFileSync("test/fixtures/cases/torque.json", "utf8");
  const torquePreview = await invoke<CasePreview>("previewCase", {
    json: torqueJson,
  });
  const torque = await invoke<CaseView>("importCase", {
    json: torqueJson,
    digest: torquePreview.digest,
  });
  assert.deepEqual(torque.report?.customers, [
    { customer: "Northline Drives", lots: ["BOLT-2608-C"] },
  ]);
  assert.equal((await invoke<CasePage>("listCases")).cases.length, 2);
});

test("an imported preview from before the calculation upgrade cannot authorize an import", async () => {
  const { json, invoke } = await caseFixture();
  const legacyDigest =
    "5099c0cd64c2ddeab381aadb1fb389830b88b237f26d796dd18e1d3cadb9b007";
  await assert.rejects(
    invoke("importCase", { json, digest: legacyDigest }),
    /calculation semantics changed.*preview/i,
  );
  assert.deepEqual(await invoke("listCases"), { cases: [] });

  const preview = await invoke<CasePreview>("previewCase", { json });
  assert.notEqual(preview.digest, legacyDigest);
  const saved = await invoke<CaseView>("importCase", {
    json, digest: preview.digest,
  });
  assert.equal(saved.caseId, preview.caseId);
  await assert.rejects(
    invoke("importCase", { json, digest: legacyDigest }),
    /calculation semantics changed.*preview/i,
  );
});

test("opening a legacy imported case recalculates its evidence without changing its stored inputs", async () => {
  const { adapter, database, site, json, invoke } = await caseFixture();
  const document = parseCase(json);
  const saved = {
    json: JSON.stringify(document),
    policy: "step" as const,
    sourceDigest: "021b12a2ceb4e7b51d2c0e943130758ae5a90f571f26b04f9fb13204e8a07808",
    revision: "legacy-case-revision",
  };
  const settingsSnapshot = await database.getSettingsSnapshot(site);
  assert.ok(settingsSnapshot);
  await database.insertImportedCase(
    site,
    settings.projectId,
    document,
    saved.policy,
    saved.sourceDigest,
    saved.revision,
    settingsSnapshot.json,
  );
  await database.saveSettings(site, { ...settings, policy: "bounded" });
  adapter.calls.length = 0;

  const opened = await invoke<CaseView>("openCase", { caseId: document.caseId });
  assert.equal(opened.revision, saved.revision);
  assert.equal(opened.policy, saved.policy);
  assert.deepEqual(opened.measurements, document.measurements);
  assert.ok(opened.report);
  assert.notEqual(
    opened.report.hash,
    "62184c04b6064c56ebab9d7b9cee2660e2482f03d778eff771d24880e17dcf97",
  );
  assert.equal(opened.report.calculationSemanticsVersion, 2);
  assert.equal(opened.report.counts["now fails"], 2);
  assert.deepEqual(opened.report.customers, [
    { customer: "Harbor Components", lots: ["SEAL-2605-A"] },
  ]);
  const preview = await invoke<CasePreview>("previewCase", { json });
  assert.equal(preview.existingCase, "same-source");
  assert.equal(preview.digest, opened.digest);
  assert.deepEqual(await invoke("importCase", { json, digest: preview.digest }), {
    ...opened,
    existingCase: "same-source",
  });
  assert.deepEqual(
    await database.getImportedCase(site, settings.projectId, document.caseId),
    { ...saved, storageJson: saved.json, reviews: [] },
  );
  assert.ok(adapter.calls.every(({ statement }) => /^SELECT\b/.test(statement)));
});

test("a case CSV amendment preview expires across a calculation upgrade with unchanged saved inputs", async () => {
  const { adapter, database, site, json, invoke } = await caseFixture();
  const preview = await invoke<CasePreview>("previewCase", { json });
  const saved = await invoke<CaseView>("importCase", {
    json,
    digest: preview.digest,
  });
  const { id, instrumentId, at, value, lot } = saved.lab.measurements[0];
  const row = { id, instrumentId, at, value: value + 1, lot };
  const payload = { caseId: saved.caseId, revision: saved.revision, rows: [row] };
  const stored = await database.getImportedCase(
    site,
    settings.projectId,
    saved.caseId,
  );
  assert.ok(stored);
  const document = parseCase(stored.json);
  document.measurements.find((entry) => entry.id === row.id)!.value = row.value;
  const legacyDigest = createHash("sha256")
    .update(canonical({ document, policy: saved.policy }))
    .digest("hex");
  const previousVersionDigest = createHash("sha256")
    .update(canonical({
      document,
      policy: saved.policy,
      calculationSemanticsVersion: 1,
    }))
    .digest("hex");
  adapter.calls.length = 0;
  for (const digest of [undefined, legacyDigest, previousVersionDigest])
    await assert.rejects(
      invoke("amendCaseMeasurements", {
        ...payload,
        ...(digest === undefined ? {} : { digest }),
      }),
      /calculation semantics changed.*preview/i,
    );
  assert.ok(adapter.calls.every(({ statement }) => /^SELECT\b/.test(statement)));
  assert.deepEqual(
    await database.getImportedCase(site, settings.projectId, saved.caseId),
    stored,
  );
  const reviewed = await invoke<CaseView>("previewCaseAmendment", payload);
  assert.equal(reviewed.revision, saved.revision);
  assert.notEqual(reviewed.digest, legacyDigest);
  assert.notEqual(reviewed.digest, previousVersionDigest);
  const amended = await invoke<CaseView>("amendCaseMeasurements", {
    ...payload,
    digest: reviewed.digest,
  });
  assert.notEqual(amended.revision, saved.revision);
  assert.equal(amended.digest, reviewed.digest);
});

test("case amendments rederive release evidence and reject stale or unauthorized writes", async () => {
  const { adapter, database, site, json, invoke, denyEdit, denyBrowse } =
    await caseFixture();
  const preview = await invoke<CasePreview>("previewCase", { json });
  const saved = await invoke<CaseView>("importCase", {
    json,
    digest: preview.digest,
  });
  const entry = saved.lab.measurements[0];
  const { id, instrumentId, at, value, lot } = entry;
  const row = { id, instrumentId, at, value: value + 1, lot };
  const payload = {
    caseId: saved.caseId,
    revision: saved.revision,
    rows: [row],
  };
  adapter.calls.length = 0;
  const proposed = await invoke<CaseView>("previewCaseAmendment", payload);
  assert.equal(
    proposed.lab.measurements.find((measurement) => measurement.id === id)
      ?.value,
    row.value,
  );
  assert.ok(
    adapter.calls.every(({ statement }) => /^SELECT\b/.test(statement)),
  );
  await assert.rejects(
    invoke("amendCaseMeasurements", {
      ...payload,
      rows: [{ ...row, lower: 0 }],
    }),
    /rows\[1\].*lower/,
  );
  await assert.rejects(
    invoke("previewCaseAmendment", {
      ...payload,
      rows: [{ ...row, id: saved.evidence[0].id }],
    }),
    /rows\[1\]\.id/,
  );
  const otherPayload = {
    ...payload,
    rows: [{ ...row, value: value + 2 }],
  };
  const otherPreview = await invoke<CaseView>(
    "previewCaseAmendment",
    otherPayload,
  );
  await assert.rejects(
    invoke("amendCaseMeasurements", { ...otherPayload, digest: proposed.digest }),
    /amendment.*changed.*preview/i,
  );
  const updates = await Promise.allSettled([
    invoke<CaseView>("amendCaseMeasurements", {
      ...payload,
      digest: proposed.digest,
    }),
    invoke<CaseView>("amendCaseMeasurements", {
      ...otherPayload,
      digest: otherPreview.digest,
    }),
  ]);
  assert.equal(
    updates.filter((outcome) => outcome.status === "fulfilled").length,
    1,
  );
  await assert.rejects(invoke("amendCaseMeasurements", payload), /changed/i);
  const current = await invoke<CaseView>("openCase", { caseId: saved.caseId });
  assert.notEqual(current.revision, saved.revision);
  const amended = current.lab.measurements.find(
    (measurement) => measurement.id === id,
  )!;
  assert.ok([value + 1, value + 2].includes(amended.value));
  assert.deepEqual({ ...amended, value }, entry);
  assert.deepEqual(
    await invoke("importCase", { json, digest: preview.digest }),
    { ...current, existingCase: "same-source" },
  );
  await database.saveSettings(site, { ...settings, policy: "linear" });
  const alreadySaved = await invoke<CasePreview>("previewCase", { json });
  assert.equal(alreadySaved.existingCase, "same-source");
  assert.equal(alreadySaved.digest, current.digest);
  assert.equal(alreadySaved.policy, "step");
  for (const digest of [preview.digest, alreadySaved.digest]) {
    assert.deepEqual(
      await invoke("importCase", { json, digest }),
      { ...current, existingCase: "same-source" },
    );
  }
  await database.saveSettings("other-site", settings);
  await assert.rejects(
    invoke(
      "openCase",
      { caseId: saved.caseId },
      settings.projectId,
      "other-site",
    ),
    /not found/i,
  );
  await database.saveSettings(site, { ...settings, projectId: "999" });
  await assert.rejects(
    invoke("openCase", { caseId: saved.caseId }),
    /configured/,
  );
  assert.deepEqual(await invoke("listCases", {}, "999"), { cases: [] });
  await database.saveSettings(site, settings);
  denyEdit();
  await assert.rejects(
    invoke("amendCaseMeasurements", payload),
    /Containment stopped on an unexpected reply from Jira or storage/,
  );
  assert.equal((await invoke<CasePage>("listCases")).cases.length, 1);
  denyBrowse();
  await assert.rejects(invoke("previewCase", { json }), /Containment stopped on an unexpected reply from Jira or storage/);
  await assert.rejects(
    invoke("openCase", { caseId: saved.caseId }),
    /Containment stopped on an unexpected reply from Jira or storage/,
  );
});

test("case reads refuse a change of configured space during permission verification", async () => {
  const { database, site, invoke, onPermission } = await caseFixture();
  onPermission(() => database.saveSettings(site, { ...settings, projectId: "999" }));
  await assert.rejects(invoke("listCases"), /configured software space changed/i);
});

test("case import and amendment can complete during a sample or release operation", async () => {
  const { adapter, database, site, json, invoke } = await caseFixture();
  assert.equal(await database.acquireLease(site, "sample", "release", 300), true);
  adapter.calls.length = 0;
  const preview = await invoke<CasePreview>("previewCase", { json });
  const saved = await invoke<CaseView>("importCase", {
    json,
    digest: preview.digest,
  });
  const { id, instrumentId, at, value, lot } = saved.lab.measurements[0];
  const payload = {
    caseId: saved.caseId,
    revision: saved.revision,
    rows: [{ id, instrumentId, at, value: value + 1, lot }],
  };
  const reviewed = await invoke<CaseView>("previewCaseAmendment", payload);
  const amended = await invoke<CaseView>("amendCaseMeasurements", {
    ...payload,
    digest: reviewed.digest,
  });
  assert.notEqual(amended.revision, saved.revision);
  assert.deepEqual(
    adapter.calls
      .filter(({ statement }) => !/^SELECT\b/.test(statement))
      .map(({ statement }) => statement.match(/^(?:INSERT INTO|UPDATE) \w+/)?.[0]),
    ["INSERT INTO asfound_imported_cases", "UPDATE asfound_imported_cases"],
  );
});

test("case writes atomically refuse settings changes after their final read", async () => {
  const { adapter, database, site, json, invoke } = await caseFixture();
  const execute = adapter.execute.bind(adapter);
  let race: { statement: string; change: Partial<SiteSettings> } | undefined =
    { statement: "INSERT INTO", change: { policy: "linear" } };
  adapter.execute = async (statement, parameters) => {
    if (race && statement.startsWith(`${race.statement} asfound_imported_cases`)) {
      const { change } = race;
      race = undefined;
      await database.saveSettings(site, { ...settings, ...change });
    }
    return execute(statement, parameters);
  };
  const preview = await invoke<CasePreview>("previewCase", { json });
  await assert.rejects(
    invoke("importCase", { json, digest: preview.digest }),
    /policy changed/i,
  );
  assert.deepEqual(await invoke("listCases"), { cases: [] });
  await database.saveSettings(site, settings);
  const saved = await invoke<CaseView>("importCase", { json, digest: preview.digest });
  const { id, instrumentId, at, value, lot } = saved.lab.measurements[0];
  const payload = {
    caseId: saved.caseId,
    revision: saved.revision,
    rows: [{ id, instrumentId, at, value: value + 1, lot }],
  };
  const reviewed = await invoke<CaseView>("previewCaseAmendment", payload);
  race = { statement: "UPDATE", change: { projectId: "999" } };
  await assert.rejects(
    invoke("amendCaseMeasurements", {
      ...payload,
      digest: reviewed.digest,
    }),
    /configured space changed/i,
  );
  await database.saveSettings(site, settings);
  assert.deepEqual(await invoke("openCase", { caseId: saved.caseId }), saved);
});

test("fresh install completes all migrations inside one MIGRATION_DDL_BUDGET (22) window without cooldown while legacy upgrade still runs 015/019/020/021", async (t) => {
  const freshLedger = new DatabaseSync(":memory:");
  t.after(() => freshLedger.close());
  let freshMillis = 1_800_000_000_000;
  freshLedger.function("TEST_TIMESTAMP", () => new Date(Math.floor(freshMillis / 1000) * 1000).toISOString());
  freshLedger.function("UNIX_TIMESTAMP", { varargs: true }, (value) =>
    typeof value === "string"
      ? Date.parse(value.includes("T") ? value : `${value.replace(" ", "T")}Z`) / 1000
      : Math.floor(freshMillis / 1000),
  );
  const freshDdl: string[] = [];
  let hasMigrations = false;
  const freshClient = {
    prepare(query: string) {
      let params: unknown[] = [];
      return {
        bindParams(...values: unknown[]) {
          params = values;
          return this;
        },
        async execute() {
          const table = /\bFROM\s+(__migrations|asfound_\w+)/i.exec(query)?.[1];
          if (
            (table === "__migrations" && !hasMigrations) ||
            (table && !freshLedger.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(table))
          ) {
            throw new ForgeSQLAPIError(
              { status: 400, statusText: "Bad Request" },
              { code: "SQL_EXECUTION_ERROR", message: "Table does not exist", context: { debug: { code: "ER_NO_SUCH_TABLE", errno: 1146 } } },
            );
          }
          return {
            rows: freshLedger
              .prepare(query.replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO").replaceAll("CURRENT_TIMESTAMP", "TEST_TIMESTAMP()"))
              .all(...params.map(String)),
          };
        },
      };
    },
    async executeDDL(query: string) {
      freshDdl.push(query);
      if (query.includes("__migrations")) {
        freshLedger.exec("CREATE TABLE IF NOT EXISTS __migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, migratedAt TEXT NOT NULL DEFAULT (TEST_TIMESTAMP()))");
        hasMigrations = true;
      } else {
        freshLedger.exec(query.replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (").replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"));
      }
      return { rows: [] };
    },
  } as unknown as NonNullable<Parameters<typeof forgeSqlAdapter>[0]>;
  const freshDb = new Database(forgeSqlAdapter(freshClient, async () => true), () => freshMillis);
  for (let step = 0; step < 3; step++) {
    try {
      await freshDb.ensureSchema();
      if (step < 2) assert.fail("Expected StoragePendingError on steps 1 and 2");
    } catch (error: unknown) {
      assert.ok(error instanceof StoragePendingError);
      assert.equal(error.retryAfterSeconds, undefined);
      freshMillis += 3000;
    }
  }
  const tableDdls = freshDdl.filter((q) => !q.includes("__migrations"));
  assert.equal(tableDdls.length, 22);
  assert.equal(tableDdls.some((q) => /^ALTER TABLE/i.test(q.trim())), false);
  const recorded = freshLedger.prepare("SELECT name FROM __migrations WHERE name LIKE 'asfound\\_%' ESCAPE '\\'").all().map((r) => String(r.name));
  assert.equal(new Set(recorded).size, 26);
  for (const name of ["asfound_015_run_posting_state", "asfound_019_sample_choice", "asfound_020_sample_creating", "asfound_021_sample_operation"]) {
    assert.ok(recorded.includes(name), `Fresh install must record implied migration ${name}`);
  }

  // Cooldown StoragePendingError attaches retryAfterSeconds and createAdminResolver forwards it.
  freshLedger.prepare("DELETE FROM __migrations WHERE name = 'asfound_022_imported_cases'").run();
  freshLedger.prepare("DELETE FROM asfound_schema").run();
  const attemptsBefore = freshLedger.prepare("SELECT COUNT(*) AS n FROM __migrations WHERE name = 'asfound-ddl-attempt'").get() as { n: number };
  assert.equal(attemptsBefore.n, 22);
  const blockedDb = new Database(forgeSqlAdapter(freshClient, async () => true), () => freshMillis);
  let cooldownError: unknown;
  try {
    await blockedDb.ensureSchema();
    assert.fail("Expected cooldown StoragePendingError");
  } catch (error: unknown) {
    cooldownError = error;
  }
  assert.ok(cooldownError instanceof StoragePendingError);
  assert.ok(typeof cooldownError.retryAfterSeconds === "number" && cooldownError.retryAfterSeconds > 0);
  const resolver = createAdminResolver({
    db: {
      ensureSchema: () => blockedDb.ensureSchema(),
      saveSettings: async () => undefined,
      acquireLease: async () => true,
      releaseLease: async () => undefined,
      getSampleChoice: async () => undefined,
      getContainment: async () => undefined,
      getSampleOperation: async () => undefined,
      isResetting: async () => false,
      getSettings: async () => undefined,
      listRecords: async () => [],
      listMeasurements: async () => [],
      listChecks: async () => [],
    },
    jira: { projects: async () => [], project: async () => { throw new Error("unused"); }, linkTypes: async () => [] },
    user: { requireAdmin: async () => {}, requirePermission: async () => {}, issue: async () => { throw new Error("unused"); } },
    service: { configure: async () => undefined, createSample: async () => ({ done: true, message: "" }), resetSample: async () => ({ done: true, message: "" }), run: async () => report },
    appContext: () => ({}),
    recordsMode: "jira",
    selectable: [],
    prepareStorage: () => blockedDb.ensureSchema(),
    preflightWorkflow: async () => assert.fail("Storage preparation does not check workflows"),
    installGate: async () => ({ message: "" }),
    selfTest: async () => ({
      ok: true,
      sampleReady: false,
      checks: [],
      reference: { name: "Ref", ok: true, message: "" },
      optional: [],
    }),
  });
  const reply = (await resolver({ call: { functionKey: "prepareStorage", payload: {} }, context: { cloudId: "site-a" } }, {})) as {
    ok: boolean;
    pending?: string;
    retryAfterSeconds?: number;
  };
  assert.equal(reply.ok, false);
  assert.equal(reply.pending, "storage");
  assert.equal(reply.retryAfterSeconds, cooldownError.retryAfterSeconds);

  // Legacy upgrade: 001 and 005 applied WITHOUT the folded columns -> 015/019/020/021 MUST still run.
  const legacyLedger = new DatabaseSync(":memory:");
  t.after(() => legacyLedger.close());
  legacyLedger.function("TEST_TIMESTAMP", () => new Date(Math.floor(freshMillis / 1000) * 1000).toISOString());
  legacyLedger.function("UNIX_TIMESTAMP", { varargs: true }, (value) =>
    typeof value === "string"
      ? Date.parse(value.includes("T") ? value : `${value.replace(" ", "T")}Z`) / 1000
      : Math.floor(freshMillis / 1000),
  );
  legacyLedger.exec(`
    CREATE TABLE __migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, migratedAt TEXT NOT NULL DEFAULT (TEST_TIMESTAMP()));
    CREATE TABLE asfound_settings (site_id TEXT PRIMARY KEY, settings_json TEXT NOT NULL, resetting INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE asfound_runs (site_id TEXT NOT NULL, issue_id TEXT NOT NULL, run_hash TEXT NOT NULL, report_json TEXT NOT NULL, comment_id TEXT, PRIMARY KEY (site_id, issue_id, run_hash));
    CREATE TABLE asfound_schema (version INTEGER PRIMARY KEY);
    INSERT INTO asfound_schema (version) VALUES (4);
    INSERT INTO __migrations (name) VALUES ('asfound_001_settings'), ('asfound_005_runs');
  `);
  const legacyDdl: string[] = [];
  const legacyClient = {
    prepare(query: string) {
      let params: unknown[] = [];
      return {
        bindParams(...values: unknown[]) {
          params = values;
          return this;
        },
        async execute() {
          const table = /\bFROM\s+(__migrations|asfound_\w+)/i.exec(query)?.[1];
          if (table && !legacyLedger.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(table)) {
            throw new ForgeSQLAPIError(
              { status: 400, statusText: "Bad Request" },
              { code: "SQL_EXECUTION_ERROR", message: "Table does not exist", context: { debug: { code: "ER_NO_SUCH_TABLE", errno: 1146 } } },
            );
          }
          return {
            rows: legacyLedger
              .prepare(query.replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO").replaceAll("CURRENT_TIMESTAMP", "TEST_TIMESTAMP()"))
              .all(...params.map(String)),
          };
        },
      };
    },
    async executeDDL(query: string) {
      legacyDdl.push(query);
      legacyLedger.exec(query.replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (").replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"));
      return { rows: [] };
    },
  } as unknown as NonNullable<Parameters<typeof forgeSqlAdapter>[0]>;
  const legacyDb = new Database(forgeSqlAdapter(legacyClient, async () => true), () => freshMillis);
  for (let step = 0; step < 6; step++) {
    try {
      await legacyDb.ensureSchema();
      break;
    } catch (error: unknown) {
      assert.ok(error instanceof StoragePendingError);
      freshMillis += 75_000;
    }
  }
  for (const col of ["posting_state", "sample_id", "sample_creating", "sample_operation"]) {
    assert.ok(legacyDdl.some((q) => q.includes("ALTER TABLE") && q.includes(col)), `Legacy upgrade must execute ALTER TABLE for ${col}`);
  }
  const settingsCols = legacyLedger.prepare("PRAGMA table_info(asfound_settings)").all().map((c) => c.name);
  const runsCols = legacyLedger.prepare("PRAGMA table_info(asfound_runs)").all().map((c) => c.name);
  assert.ok(settingsCols.includes("sample_id") && settingsCols.includes("sample_creating") && settingsCols.includes("sample_operation"));
  assert.ok(runsCols.includes("posting_state"));
});

test("upgrade from interrupted old-shape tables without 001/005 ledger rows still runs 015/019/020/021 ALTERs", async (t) => {
  const ledger = new DatabaseSync(":memory:");
  t.after(() => ledger.close());
  let millis = 1_800_000_000_000;
  ledger.function("TEST_TIMESTAMP", () => new Date(Math.floor(millis / 1000) * 1000).toISOString());
  ledger.function("UNIX_TIMESTAMP", { varargs: true }, (value) =>
    typeof value === "string"
      ? Date.parse(value.includes("T") ? value : `${value.replace(" ", "T")}Z`) / 1000
      : Math.floor(millis / 1000),
  );
  // Simulate an old-build install interrupted after creating old-shape 001/005 tables
  // but BEFORE recording asfound_001_settings or asfound_005_runs in __migrations.
  ledger.exec(`
    CREATE TABLE __migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, migratedAt TEXT NOT NULL DEFAULT (TEST_TIMESTAMP()));
    CREATE TABLE asfound_settings (site_id TEXT PRIMARY KEY, settings_json TEXT NOT NULL, resetting INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE asfound_runs (site_id TEXT NOT NULL, issue_id TEXT NOT NULL, run_hash TEXT NOT NULL, report_json TEXT NOT NULL, comment_id TEXT, PRIMARY KEY (site_id, issue_id, run_hash));
  `);
  const ddl: string[] = [];
  const client = {
    prepare(query: string) {
      let params: unknown[] = [];
      return {
        bindParams(...values: unknown[]) {
          params = values;
          return this;
        },
        async execute() {
          const table = /\bFROM\s+(__migrations|asfound_\w+)/i.exec(query)?.[1];
          if (table && !ledger.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(table)) {
            throw new ForgeSQLAPIError(
              { status: 400, statusText: "Bad Request" },
              { code: "SQL_EXECUTION_ERROR", message: "Table does not exist", context: { debug: { code: "ER_NO_SUCH_TABLE", errno: 1146 } } },
            );
          }
          return {
            rows: ledger
              .prepare(query.replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO").replaceAll("CURRENT_TIMESTAMP", "TEST_TIMESTAMP()"))
              .all(...params.map(String)),
          };
        },
      };
    },
    async executeDDL(query: string) {
      ddl.push(query);
      ledger.exec(query.replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (").replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"));
      return { rows: [] };
    },
  } as unknown as NonNullable<Parameters<typeof forgeSqlAdapter>[0]>;
  const db = new Database(forgeSqlAdapter(client, async () => true), () => millis);
  for (let step = 0; step < 6; step++) {
    try {
      await db.ensureSchema();
      break;
    } catch (error: unknown) {
      assert.ok(error instanceof StoragePendingError);
      millis += 75_000;
    }
  }
  for (const col of ["posting_state", "sample_id", "sample_creating", "sample_operation"]) {
    assert.ok(ddl.some((q) => q.includes("ALTER TABLE") && q.includes(col)), `Upgrade without 001/005 ledger rows must execute ALTER TABLE for ${col}`);
  }
  const settingsCols = ledger.prepare("PRAGMA table_info(asfound_settings)").all().map((c) => c.name);
  const runsCols = ledger.prepare("PRAGMA table_info(asfound_runs)").all().map((c) => c.name);
  assert.ok(settingsCols.includes("sample_id") && settingsCols.includes("sample_creating") && settingsCols.includes("sample_operation"));
  assert.ok(runsCols.includes("posting_state"));
});

test("putMeasurements and putResults chunk writes >100 rows and privacyIssueIds includes notice drafts and imported case review issues", async () => {
  const { adapter, database } = fixture();
  const site = "site-a";
  await database.ensureSchema("cases");
  const manyMeasurements = Array.from({ length: 250 }, (_, index) => ({
    lotIssueId: `LOT-${index}`,
    row: { ...lab.measurements[0], id: `M-${index}`, lot: `LOT-${index}` },
  }));
  adapter.calls.length = 0;
  await database.putMeasurements(site, manyMeasurements);
  const measurementInserts = adapter.calls.filter(({ statement }) => statement.startsWith("INSERT INTO asfound_measurements"));
  assert.equal(measurementInserts.length, 3);
  assert.deepEqual(measurementInserts.map((c) => c.parameters.length / 4), [100, 100, 50]);
  assert.equal((await database.listMeasurements(site)).length, 250);

  const manyResults = Array.from({ length: 250 }, (_, index) => ({
    ...report.results[0],
    measurementId: `M-${index}`,
  }));
  adapter.calls.length = 0;
  await database.putResults(site, "100", { ...report, results: manyResults });
  const resultInserts = adapter.calls.filter(({ statement }) => statement.startsWith("INSERT INTO asfound_results"));
  assert.equal(resultInserts.length, 3);
  assert.deepEqual(resultInserts.map((c) => c.parameters.length / 5), [100, 100, 50]);

  for (let i = 0; i < 205; i++) {
    const h = i === 204 ? "f".repeat(64) : i.toString(16).padStart(64, "0");
    await database.saveRun(site, "100", { ...report, hash: h });
  }
  assert.equal((await database.listRuns(site, "100")).length, 200);
  const lastHash = "f".repeat(64);
  const runsWithCurrent = await database.listRuns(site, "100", lastHash);
  assert.equal(runsWithCurrent.length, 200);
  assert.ok(
    runsWithCurrent.some((entry) => entry.hash === lastHash),
    "listRuns must never drop currentHash when >200 runs exist",
  );

  // Chunk boundary checks: 0 rows (no INSERT), 100 rows (1 INSERT), 101 rows (2 INSERTs: 100 + 1).
  const edgeSite = "site-chunk-edges";
  for (const [count, expectedBatches] of [
    [0, []],
    [100, [100]],
    [101, [100, 1]],
  ] as const) {
    adapter.calls.length = 0;
    await database.putMeasurements(
      edgeSite,
      Array.from({ length: count }, (_, idx) => ({
        lotIssueId: `LOT-E-${idx}`,
        row: { ...lab.measurements[0], id: `ME-${count}-${idx}`, lot: `LOT-E-${idx}` },
      })),
    );
    const mBatches = adapter.calls
      .filter(({ statement }) => statement.startsWith("INSERT INTO asfound_measurements"))
      .map((c) => c.parameters.length / 4);
    assert.deepEqual(mBatches, expectedBatches);

    adapter.calls.length = 0;
    await database.putResults(edgeSite, "101", {
      ...report,
      results: Array.from({ length: count }, (_, idx) => ({
        ...report.results[0],
        measurementId: `RE-${count}-${idx}`,
      })),
    });
    const rBatches = adapter.calls
      .filter(({ statement }) => statement.startsWith("INSERT INTO asfound_results"))
      .map((c) => c.parameters.length / 5);
    assert.deepEqual(rBatches, expectedBatches);
  }

  await database.putContainment(site, {
    version: 1,
    lotId: "LOT-1",
    lotIssueId: "1001",
    notice: {
      calibrationIssueId: "900",
      hash: "a".repeat(64),
      revision: "b".repeat(64),
      label: "asfound-notice-1",
      text: "Draft",
      pending: false,
      ready: true,
      issueId: "2001",
      supersedes: {
        calibrationIssueId: "900",
        hash: "c".repeat(64),
        revision: "d".repeat(64),
        label: "asfound-notice-0",
        issueId: "2002",
      },
    },
    withdrawals: [
      {
        issueId: "2003",
        issueKey: "LAB-2003",
        customer: "Acme",
        label: "asfound-notice-old",
        ready: true,
        original: { calibrationIssueId: "900", hash: "e".repeat(64), revision: "f".repeat(64) },
        superseding: { calibrationIssueId: "900", hash: "a".repeat(64), revision: "b".repeat(64) },
      },
    ],
  });
  await database.saveSettings(site, settings);
  const settingsJson = (await database.getSettingsSnapshot(site))!.json;
  const caseDoc = parseCase(readFileSync("test/fixtures/cases/pressure.json", "utf8"));
  await database.insertImportedCase(site, settings.projectId, caseDoc, "step", "a".repeat(64), "rev-1", settingsJson);
  const savedCase = (await database.getImportedCase(site, settings.projectId, caseDoc.caseId))!;
  await database.updateImportedCase(site, settings.projectId, caseDoc, savedCase, "rev-1", settingsJson, [
    {
      revision: "rev-1",
      calibrationId: lab.calibrations[0].id,
      reportHash: "a".repeat(64),
      label: "asfound-case-review-00000000-0000-0000-0000-000000000001",
      issueId: "3001",
    },
  ]);

  const ids = await database.privacyIssueIds(site);
  for (const expectedId of ["100", "1001", "2001", "2002", "2003", "3001"]) {
    assert.ok(ids.includes(expectedId), `Expected privacyIssueIds to include ${expectedId}, got ${JSON.stringify(ids)}`);
  }
  assert.deepEqual(await database.privacyIssueIds("site-other"), []);

  // Paginated listCaseReviews (> CASE_PAGE_SIZE = 50) reads every page bounded and shares one read with privacyIssueIds.
  const pagedSite = "site-paged-cases";
  await database.saveSettings(pagedSite, settings);
  const pagedSettingsJson = (await database.getSettingsSnapshot(pagedSite))!.json;
  for (let i = 0; i < 55; i++) {
    const doc = { ...caseDoc, caseId: `case-${String(i).padStart(3, "0")}` };
    await database.insertImportedCase(pagedSite, settings.projectId, doc, "step", "a".repeat(64), "rev-1", pagedSettingsJson);
    if (i === 54) {
      const savedLast = (await database.getImportedCase(pagedSite, settings.projectId, doc.caseId))!;
      await database.updateImportedCase(pagedSite, settings.projectId, doc, savedLast, "rev-1", pagedSettingsJson, [
        {
          revision: "rev-1",
          calibrationId: lab.calibrations[0].id,
          reportHash: "a".repeat(64),
          label: "asfound-case-review-00000000-0000-0000-0000-000000000055",
          issueId: "3055",
        },
      ]);
    }
  }
  adapter.calls.length = 0;
  const reviewTargets = await database.privacyCaseReviewTargets(pagedSite);
  assert.equal(reviewTargets.get("3055")?.projectId, settings.projectId);
  const caseSelects = adapter.calls.filter(({ statement }) =>
    statement.includes("FROM asfound_imported_cases"),
  );
  assert.equal(caseSelects.length, 2, "Expected 55 cases to paginate in 2 bounded queries (50 + 5)");
  assert.ok(caseSelects.every(({ statement }) => /\bLIMIT 51\b/.test(statement) && !/\bLIMIT \?/.test(statement)));
  adapter.calls.length = 0;
  const pagedIds = await database.privacyIssueIds(pagedSite, reviewTargets);
  assert.ok(pagedIds.includes("3055"));
  assert.equal(
    adapter.calls.filter(({ statement }) => statement.includes("FROM asfound_imported_cases")).length,
    0,
    "privacyIssueIds must reuse passed caseReviews without re-reading asfound_imported_cases",
  );
});

test("forgeSqlAdapter cooldown retryAfterSeconds is per-call across concurrent migrate invocations", async (t) => {
  const ledger = new DatabaseSync(":memory:");
  t.after(() => ledger.close());
  const millis = 1_800_000_000_000;
  ledger.function("TEST_TIMESTAMP", () => new Date(Math.floor(millis / 1000) * 1000).toISOString());
  ledger.function("UNIX_TIMESTAMP", { varargs: true }, (value) =>
    typeof value === "string"
      ? Date.parse(value.includes("T") ? value : `${value.replace(" ", "T")}Z`) / 1000
      : Math.floor(millis / 1000),
  );
  ledger.exec(`
    CREATE TABLE __migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, migratedAt TEXT NOT NULL DEFAULT (TEST_TIMESTAMP()));
    CREATE TABLE asfound_schema (version INTEGER PRIMARY KEY);
  `);
  for (let i = 0; i < 22; i++) {
    ledger.prepare("INSERT INTO __migrations (name) VALUES ('asfound-ddl-attempt')").run();
  }
  let pauseRelease: (() => void) | undefined;
  let releasePaused: Promise<void> | undefined;
  const client = {
    prepare(query: string) {
      let params: unknown[] = [];
      return {
        bindParams(...values: unknown[]) {
          params = values;
          return this;
        },
        async execute() {
          if (query.startsWith("DELETE FROM __migrations WHERE id = -1") && releasePaused) {
            const wait = releasePaused;
            releasePaused = undefined;
            pauseRelease?.();
            await wait;
          }
          return {
            rows: ledger
              .prepare(query.replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO").replaceAll("CURRENT_TIMESTAMP", "TEST_TIMESTAMP()"))
              .all(...params.map(String)),
          };
        },
      };
    },
    async executeDDL() {
      return { rows: [] };
    },
  } as unknown as NonNullable<Parameters<typeof forgeSqlAdapter>[0]>;
  const sharedAdapter = forgeSqlAdapter(client, async () => true);
  const dbA = new Database(sharedAdapter, () => millis);

  let resumeDelete!: () => void;
  const deletePaused = new Promise<void>((resolve) => { pauseRelease = resolve; });
  releasePaused = new Promise<void>((resolve) => { resumeDelete = resolve; });

  const callA = dbA.ensureSchema("privacy").catch((err: unknown) => err);
  await deletePaused;
  // Concurrent call on the same adapter while callA is in finally: must not clear callA's retryAfterSeconds.
  await sharedAdapter.migrate([], () => true);
  resumeDelete();

  const errA = await callA;
  assert.ok(errA instanceof StoragePendingError);
  assert.ok(
    typeof errA.retryAfterSeconds === "number" && errA.retryAfterSeconds > 0,
    `Expected per-call retryAfterSeconds > 0, got ${String(errA.retryAfterSeconds)}`,
  );
});
