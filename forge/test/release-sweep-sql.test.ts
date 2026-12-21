import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { ForgeSQLAPIError } from "@forge/sql";
import {
  Database,
  StoragePendingError,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import type { JiraIssue } from "../src/jira.ts";
import {
  RELEASE_REVIEW_LABEL,
  sweepReleasedLots,
  type ReleaseSweepJira,
} from "../src/release-sweep.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { sampleRecords } from "../src/service.ts";
import type { SiteSettings } from "../src/records.ts";

const SITE = "sql-count-site";
const SETTINGS: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10002",
  policy: "step",
  writeBack: "system",
  recordsMode: "forge-storage",
  releaseStatus: "Done",
  releaseStatusIds: ["42"],
};

class CountingSql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly migrations = new Set<string>();
  statements = 0;

  constructor() {
    this.db.function("UNIX_TIMESTAMP", () => 1_800_000_000);
  }

  async migrate(
    migrations: readonly SqlMigration[],
    proceed: () => boolean,
  ): Promise<number> {
    for (const migration of migrations) {
      if (this.migrations.has(migration.name)) continue;
      if (!proceed()) break;
      const column = /^ALTER TABLE (\w+) ADD COLUMN IF NOT EXISTS (\w+) /.exec(
        migration.statement,
      );
      if (
        !column ||
        !this.db
          .prepare(`PRAGMA table_info(${column[1]})`)
          .all()
          .some((row) => row.name === column[2])
      )
        this.db.exec(
          migration.statement
            .replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (")
            .replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"),
        );
      this.migrations.add(migration.name);
    }
    return migrations.filter((migration) => !this.migrations.has(migration.name))
      .length;
  }

  async execute(
    statement: string,
    parameters: SqlValue[],
  ): Promise<{ rows: unknown }> {
    this.statements += 1;
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.migrations].map((name) => ({ name })) };
    const table =
      /(?:FROM|INTO) (asfound_schema|asfound_release_guards)\b/.exec(statement)?.[1];
    if (
      table &&
      !this.db
        .prepare("SELECT name FROM sqlite_master WHERE name = ?")
        .get(table)
    )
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
    const translated = statement
      .replace("INSERT IGNORE INTO", "INSERT OR IGNORE INTO")
      .replace("ON DUPLICATE KEY UPDATE", "ON CONFLICT DO UPDATE SET")
      .replace(/VALUES\((\w+)\)/g, "excluded.$1");
    const handle = this.db.prepare(translated);
    if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(translated)) {
      handle.run(...parameters);
      return { rows: [] };
    }
    return { rows: handle.all(...parameters) };
  }
}

async function seeded(options: { status?: "Held" | "Done"; count?: number } = {}) {
  const adapter = new CountingSql();
  const db = new Database(adapter);
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      await db.ensureSchema();
      break;
    } catch (error: unknown) {
      if (!(error instanceof StoragePendingError)) throw error;
    }
  }
  await db.saveSettings(SITE, SETTINGS);
  const lots = sampleRecords(SAMPLES["mass-v2"]).filter(
    (record) => record.kind === "lot",
  );
  const count = options.count ?? 5;
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    const record = index < lots.length
      ? lots[index]
      : { ...lots[0], data: { ...lots[0].data, id: `LOT-EXTRA-${index}` } };
    const id = String(50001 + index);
    ids.push(id);
    await db.putRecord(SITE, record, id, `LAB-${index}`, true);
  }
  await db.putVerifiedSinceOnce(SITE, new Date(Date.now() - 3_600_000).toISOString());
  const status = options.status ?? "Held";
  const entryAt = Date.now() + 60_000;
  const calls = { issue: 0, previous: 0, comment: 0, label: 0 };
  const labels = new Map<string, string[]>(ids.map((id) => [id, ["asfound-sample-v1"]]));
  const jira = {
    async issue(id: string): Promise<JiraIssue> {
      calls.issue += 1;
      return {
        id,
        key: `LAB-${id}`,
        fields: {
          project: { id: SETTINGS.projectId },
          status:
            status === "Done"
              ? { id: "42", name: "Done" }
              : { id: "41", name: "Held" },
          labels: labels.get(id) ?? [],
          issuelinks: [],
        },
        properties: {},
      };
    },
    async previousStatusChange() {
      calls.previous += 1;
      return { from: "41", at: entryAt };
    },
    async findComment() {
      return undefined;
    },
    async comment() {
      calls.comment += 1;
      return "1";
    },
    async addLabel(id: string, label: string) {
      calls.label += 1;
      labels.get(id)?.push(label);
    },
  } as unknown as ReleaseSweepJira;
  return { adapter, db, jira, ids, calls, labels, entryAt };
}

test("an idle sweep run makes 2 SQL statements when lots are already confirmed or flagged", async () => {
  const f = await seeded();
  const record = await f.db.getReleaseSweepRecord(SITE);
  for (const id of f.ids) {
    record.state.flagged[id] = { enteredAt: 1, decidedAt: Date.now() };
  }
  await f.db.putReleaseSweepState(SITE, record.state);
  f.adapter.statements = 0;
  await sweepReleasedLots({ db: f.db, jira: f.jira, site: SITE });
  assert.equal(f.adapter.statements, 2);
  assert.equal(f.calls.issue, 0);
});

test("an idle sweep run with no lots and no state makes 2 SQL statements", async () => {
  const f = await seeded({ count: 0 });
  f.adapter.statements = 0;
  await sweepReleasedLots({ db: f.db, jira: f.jira, site: SITE });
  assert.equal(f.adapter.statements, 2);
});

test("a sweep run with 5 held lots makes 3 SQL statements", async () => {
  const f = await seeded({ status: "Held" });
  f.adapter.statements = 0;
  await sweepReleasedLots({ db: f.db, jira: f.jira, site: SITE });
  assert.equal(f.adapter.statements, 3);
  assert.equal(f.calls.issue, 5);
  assert.equal(f.calls.previous, 0, "non-release lots do not read the changelog");
  assert.equal(f.calls.comment + f.calls.label, 0);
});

test("a sweep run with 5 unconfirmed released lots makes 9 SQL statements and flags each once", async () => {
  const f = await seeded({ status: "Done" });
  f.adapter.statements = 0;
  await sweepReleasedLots({ db: f.db, jira: f.jira, site: SITE });
  assert.equal(f.adapter.statements, 9);
  assert.equal(f.calls.comment, 5);
  assert.equal(f.calls.label, 5);
  for (const id of f.ids)
    assert.equal(f.labels.get(id)?.includes(RELEASE_REVIEW_LABEL), true);
  const before = f.adapter.statements;
  await sweepReleasedLots({ db: f.db, jira: f.jira, site: SITE });
  assert.ok(f.adapter.statements - before <= 3, "a repeat run is idle");
  assert.equal(f.calls.comment, 5, "no duplicate review comments");
});

test("an hourly recheck of 5 confirmed lots aged 2 h makes at most 4 SQL statements", async () => {
  const f = await seeded({ status: "Done" });
  const record = await f.db.getReleaseSweepRecord(SITE);
  for (const id of f.ids) {
    record.state.confirmed[id] = {
      enteredAt: f.entryAt,
      decidedAt: Date.now() - 2 * 60 * 60 * 1000,
    };
  }
  await f.db.putReleaseSweepState(SITE, record.state);
  f.adapter.statements = 0;
  const beforeIssues = f.calls.issue;
  await sweepReleasedLots({ db: f.db, jira: f.jira, site: SITE });
  assert.ok(f.adapter.statements <= 4, `statements ${f.adapter.statements}`);
  assert.equal(f.calls.issue - beforeIssues, 5, "each confirmed lot is rechecked once");
  assert.equal(f.calls.comment + f.calls.label, 0);
});

test("60 confirmed released lots aged 2 h keep every sweep run at 4 SQL statements or fewer", async () => {
  const f = await seeded({ status: "Done", count: 60 });
  const record = await f.db.getReleaseSweepRecord(SITE);
  for (const id of f.ids) {
    record.state.confirmed[id] = {
      enteredAt: f.entryAt,
      decidedAt: Date.now() - 2 * 60 * 60 * 1000,
    };
  }
  await f.db.putReleaseSweepState(SITE, record.state);
  for (let run = 1; run <= 15; run++) {
    f.adapter.statements = 0;
    const beforeIssues = f.calls.issue;
    await sweepReleasedLots({ db: f.db, jira: f.jira, site: SITE });
    assert.ok(
      f.adapter.statements <= 4,
      `run ${run} made ${f.adapter.statements} statements`,
    );
    assert.ok(
      f.calls.issue - beforeIssues <= 5,
      `run ${run} rechecked ${f.calls.issue - beforeIssues} lots`,
    );
  }
  assert.equal(f.calls.comment + f.calls.label, 0);
});
