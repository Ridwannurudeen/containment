import assert from "node:assert/strict";
import { test } from "node:test";
import { mirror, type ContainmentRecord } from "../src/containment.ts";
import { DatabaseSync } from "node:sqlite";
import {
  Database,
  type SqlAdapter,
  type SqlMigration,
  type SqlValue,
} from "../src/database.ts";
import { Jira, JiraError, PRIVATE_LOT_CUSTOMER } from "../src/jira.ts";
import { createPrivacyHandler, reportPersonalData } from "../src/privacy.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { sampleRecords } from "../src/service.ts";

class PrivacySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  private readonly applied = new Set<string>();
  constructor() {
    this.db.function("UNIX_TIMESTAMP", () => 1800000000);
    this.db.exec("CREATE TABLE asfound_schema (version INTEGER PRIMARY KEY)");
  }
  async migrate(migrations: readonly SqlMigration[]) {
    for (const migration of migrations) {
      if (this.applied.has(migration.name)) continue;
      this.db.exec(
        migration.statement
          .replace(/UNIQUE KEY \w+\s*\(/g, "UNIQUE (")
          .replace("ADD COLUMN IF NOT EXISTS", "ADD COLUMN"),
      );
      this.applied.add(migration.name);
    }
    return 0;
  }
  async execute(statement: string, parameters: SqlValue[]) {
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.applied].map((name) => ({ name })) };
    const translated = statement
      .replace(/INSERT IGNORE/g, "INSERT OR IGNORE")
      .replace(/ON DUPLICATE KEY UPDATE/g, "ON CONFLICT DO UPDATE SET")
      .replace(/VALUES\((\w+)\)/g, "excluded.$1");
    const query = this.db.prepare(translated);
    return {
      rows: /^\s*SELECT/.test(translated)
        ? query.all(...parameters)
        : query.run(...parameters),
    };
  }
}

const state: ContainmentRecord = {
  version: 1,
  lotId: "lot",
  lotIssueId: "123",
  hold: {
    calibrationIssueId: "456",
    hash: "a".repeat(64),
    revision: "b".repeat(64),
    generation: "generation",
    by: "holder-account",
    signer: "signer-account",
    ready: true,
  },
};

test("K3: containment properties contain technical references without actor identities", () => {
  const value = mirror(state, "/browse/LAB-1");
  assert.equal(Object.hasOwn(value, "heldBy"), false);
  assert.equal(Object.hasOwn(value, "signedBy"), false);
  assert.equal(value.hash, state.hold!.hash);
  assert.equal(state.hold!.by, "holder-account");
  assert.equal(state.hold!.signer, "signer-account");
});

test("K3: look-back properties contain only the report reference even for legacy callers", async () => {
  let written: unknown;
  const jira = new Jira(async (_path, options) => {
    written = JSON.parse(options.body!);
    return { status: 200, ok: true, text: async () => "" };
  });
  const legacy = {
    hash: "a".repeat(64),
    customers: [{ customer: "Personal name" }],
    policy: "step",
  };
  await jira.setEvidence("123", legacy);
  assert.deepEqual(written, { hash: legacy.hash });
});

test("K3: legacy property reconciliation deletes full notebook copies and actor fields only on owned items", async () => {
  const deleted: string[] = [];
  let written: unknown;
  const jira = new Jira(async (path, options) => {
    if (path.includes("?fields="))
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            id: "123",
            fields: { project: { id: "1" }, labels: ["asfound-sample-v1"] },
            properties: {
              "asfound-containment": {
                ...mirror(state, "/browse/LAB-1"),
                heldBy: "holder-account",
                signedBy: "signer-account",
              },
            },
          }),
      };
    if (options.method === "PUT") written = JSON.parse(options.body!);
    if (options.method === "DELETE") deleted.push(path.split("/").at(-1)!);
    return {
      status: 200,
      ok: true,
      text: async () =>
        JSON.stringify({
          keys: [
            { key: "asfound-notebook" },
            { key: `asfound-notebook-${"a".repeat(64)}-0` },
            { key: `asfound-evidence-${"b".repeat(64)}` },
            { key: "other-app" },
          ],
        }),
    };
  });
  await jira.reconcilePrivateProperties("123", "1");
  assert.equal(deleted.length, 3);
  assert.equal(deleted.includes("other-app"), false);
  assert.deepEqual(written, mirror(state, "/browse/LAB-1"));
  deleted.length = 0;
  await assert.rejects(jira.reconcilePrivateProperties("123", "2"), /owned/);
  assert.equal(deleted.length, 0);
});

test("K3: personal-data reports honor cycle periods and reject unrelated response accounts", async () => {
  const account = {
    accountId: "holder-account",
    updatedAt: "2020-01-01T00:00:00.000Z",
  };
  const result = await reportPersonalData([account], async (_path, options) => {
    assert.deepEqual(JSON.parse(options!.body as string), {
      accounts: [account],
    });
    return {
      status: 200,
      ok: true,
      text: async () =>
        JSON.stringify({
          accounts: [{ accountId: account.accountId, status: "closed" }],
        }),
      headers: {
        get: (key: string) => (key === "Cycle-Period" ? "10 days" : null),
      },
    };
  });
  assert.equal(result.cycleSeconds, 864000);
  await assert.rejects(
    reportPersonalData([account], async () => ({
      status: 200,
      ok: true,
      headers: { get: () => null },
      text: async () =>
        JSON.stringify({
          accounts: [{ accountId: "foreign-account", status: "closed" }],
        }),
    })),
    /invalid/,
  );
});

test("K3: reporting resumes erasure before reporting and preserves due dates", async () => {
  const sql = new PrivacySql();
  const now = 1800000000000;
  const database = new Database(sql, () => now);
  let calls = 0;
  const jira = new Jira(async (path) => ({
    status: 200,
    ok: true,
    text: async () =>
      JSON.stringify(
        path === "/rest/api/3/myself"
          ? { accountId: "app", accountType: "app" }
          : { comments: [], total: 0 },
      ),
  }));
  const handler = createPrivacyHandler({
    database,
    jira,
    now: () => now,
    report: async (accounts) => {
      calls++;
      return {
        cycleSeconds: 604800,
        updates: accounts
          .filter((entry) => entry.accountId === "holder-account")
          .map((entry) => ({
            accountId: entry.accountId,
            status: "closed" as const,
          })),
      };
    },
  });
  try {
    await database.putContainment("site", structuredClone(state));
    await database.recordPrivacyReport(
      "site",
      "holder-account",
      now + 604800000,
      "closed",
    );
    await handler("site");
    assert.equal(
      (await database.getContainment("site", state.lotIssueId))!.hold!.by,
      "asfound-erased-holder",
    );
    await handler("site");
    assert.equal(calls, 1);
  } finally {
    sql.db.close();
  }
});

test("K3: private account inventory preserves the oldest retrieval age and erasure invalidates approvals", async () => {
  const sql = new PrivacySql();
  let now = 1800000000000;
  const database = new Database(sql, () => now);
  try {
    await database.putContainment("site", structuredClone(state));
    now += 86400000;
    await database.saveEvidenceConfirmers("site", "456", state.hold!.hash, [
      "holder-account",
      "confirmer-account",
      "unknown",
    ]);
    const accounts = await database.privacyAccounts("site");
    assert.equal(
      accounts.find((entry) => entry.accountId === "holder-account")!.updatedAt,
      "2027-01-15T08:00:00.000Z",
    );
    assert.equal(
      accounts.some((entry) => entry.accountId === "unknown"),
      false,
    );
    await database.registerHistoricalAccounts("site", ["holder-account"]);
    assert.equal(
      (await database.privacyAccounts("site")).find(
        ({ accountId }) => accountId === "holder-account",
      )!.updatedAt,
      "1970-01-01T00:00:00.000Z",
    );
    await database.erasePersonalData("site", "holder-account");
    const erased = await database.getContainment("site", state.lotIssueId);
    assert.equal(erased!.hold!.by, "asfound-erased-holder");
    assert.equal(erased!.hold!.ready, false);
    assert.equal(erased!.hold!.signer, undefined);
    assert.equal(
      (await database.listEvidenceConfirmers("site", "456")).some(
        (entry) => entry.accountId === "holder-account",
      ),
      false,
    );
    assert.equal(
      (await database.privacyAccounts("site")).some(
        (entry) => entry.accountId === "holder-account",
      ),
      false,
    );
  } finally {
    sql.db.close();
  }
});

test("K3: historical account inventory and erasure inspect only app-authored mentions across pages", async () => {
  const writes: unknown[] = [];
  const jira = new Jira(async (path, options) => {
    if (path === "/rest/api/3/myself")
      return {
        status: 200,
        ok: true,
        text: async () => '{"accountId":"app","accountType":"app"}',
      };
    if (options.method === "PUT") {
      writes.push(JSON.parse(options.body!));
      return { status: 200, ok: true, text: async () => "" };
    }
    const body = (id: string) => ({
      type: "doc",
      version: 1,
      content: [
        { type: "paragraph", content: [{ type: "mention", attrs: { id } }] },
      ],
    });
    const comments = path.includes("startAt=0")
      ? [
          {
            id: "1",
            body: body("historical-account"),
            author: { accountId: "app" },
          },
        ]
      : [
          {
            id: "2",
            body: body("foreign-account"),
            author: { accountId: "human" },
          },
        ];
    return {
      status: 200,
      ok: true,
      text: async () => JSON.stringify({ comments, total: 2 }),
    };
  });
  assert.deepEqual(await jira.userMentionAccounts("123"), [
    "historical-account",
  ]);
  await jira.eraseUserMentions("123", "historical-account");
  assert.equal(writes.length, 1);
  assert.equal(JSON.stringify(writes).includes("historical-account"), false);
  assert.equal(JSON.stringify(writes).includes("Former user"), true);
});

for (const recordsMode of ["jira", "forge-storage"] as const)
  for (const customer of ["matching", "changed"] as const)
    test(`K3: cleanup preserves trusted SQL customers with ${customer} Jira data in ${recordsMode} mode`, async () => {
      const sql = new PrivacySql();
      const database = new Database(sql, () => 1800000000000);
      const lot = sampleRecords(SAMPLES["mass-v3"]).find(
        (entry) => entry.kind === "lot",
      )!;
      const current = structuredClone(lot);
      if (current.kind !== "lot" || lot.kind !== "lot")
        throw new Error("lot fixture");
      if (customer === "changed")
        current.data.customer = "Unverified Jira customer";
      current.data.shipped = !lot.data.shipped;
      let written: unknown;
      const jira = new Jira(async (path, options) => {
        if (path === "/rest/api/3/myself")
          return {
            status: 200,
            ok: true,
            text: async () => '{"accountId":"app","accountType":"app"}',
          };
        if (path.includes("?fields="))
          return {
            status: 200,
            ok: true,
            text: async () =>
              JSON.stringify({
                id: "123",
                fields: { project: { id: "1" }, labels: ["asfound-sample-v1"] },
                properties: { asfound: current },
              }),
          };
        if (options.method === "PUT") {
          const saved = await database.listRecords("site");
          assert.equal(
            saved[0].record.kind === "lot" && saved[0].record.data.customer,
            lot.data.customer,
          );
          written = JSON.parse(options.body!);
        }
        const body = path.includes("/comment?")
          ? {
              comments: [
                {
                  body: {
                    type: "doc",
                    version: 1,
                    content: [
                      {
                        type: "paragraph",
                        content: [
                          { type: "mention", attrs: { id: "old-holder" } },
                        ],
                      },
                    ],
                  },
                  author: { accountId: "app" },
                },
              ],
              total: 1,
            }
          : { keys: [] };
        return {
          status: 200,
          ok: true,
          text: async () => JSON.stringify(body),
        };
      });
      try {
        await database.saveSettings("site", {
          projectId: "1",
          issueTypeId: "2",
          linkTypeId: "3",
          policy: "step",
          writeBack: "none",
          recordsMode,
        });
        await database.putRecord("site", lot, "123", "LAB-1", true);
        const reported: string[] = [];
        const handler = createPrivacyHandler({
          database,
          jira,
          report: async (accounts) => {
            reported.push(...accounts.map(({ accountId }) => accountId));
            return { updates: [], cycleSeconds: 604800 };
          },
        });
        await handler("site");
        await handler("site");
        assert.equal(
          (written as { data: { customer: string } }).data.customer,
          PRIVATE_LOT_CUSTOMER,
        );
        assert.equal(
          (written as { data: { shipped: boolean } }).data.shipped,
          recordsMode === "jira" ? current.data.shipped : lot.data.shipped,
        );
        assert.equal(reported.includes("old-holder"), true);
        assert.equal(
          (await database.privacyAccounts("site"))[0].updatedAt,
          "1970-01-01T00:00:00.000Z",
        );
        assert.equal(
          (await database.privacyCleanupCompleted("site")).has("123"),
          true,
        );
      } finally {
        sql.db.close();
      }
    });

test("K3: failed cleanup permits reporting and erasure invalidation while preserving pending work", async () => {
  const sql = new PrivacySql();
  const database = new Database(sql, () => 1800000000000);
  let reports = 0;
  const jira = new Jira(async () => {
    throw new JiraError(403, "Denied");
  });
  try {
    await database.saveSettings("site", {
      projectId: "1",
      issueTypeId: "2",
      linkTypeId: "3",
      policy: "step",
      writeBack: "none",
      recordsMode: "jira",
    });
    await database.putContainment("site", structuredClone(state));
    const handler = createPrivacyHandler({
      database,
      jira,
      report: async () => {
        reports++;
        return {
          updates: [{ accountId: "holder-account", status: "closed" }],
          cycleSeconds: 604800,
        };
      },
    });
    await assert.rejects(handler("site"), /Denied/);
    assert.equal(reports, 1);
    assert.equal(
      (await database.getContainment("site", "123"))!.hold!.by,
      "asfound-erased-holder",
    );
    assert.equal(
      (await database.privacyAccounts("site")).find(
        ({ accountId }) => accountId === "holder-account",
      )!.action,
      "closed",
    );
    assert.equal(
      (await database.privacyCleanupCompleted("site")).has("123"),
      false,
    );
    await database.saveEvidenceConfirmers("site", "456", "a".repeat(64), [
      "holder-account",
    ]);
    assert.deepEqual(await database.listEvidenceConfirmers("site", "456"), []);
  } finally {
    sql.db.close();
  }
});

test("K3: a reporting retry window covers all account batches", async () => {
  const sql = new PrivacySql();
  const database = new Database(sql, () => 1800000000000);
  let reports = 0;
  const jira = new Jira(async () => {
    throw new Error("No mapped issues");
  });
  try {
    await database.saveEvidenceConfirmers(
      "site",
      "456",
      "a".repeat(64),
      Array.from({ length: 91 }, (_, index) => `account-${index}`),
    );
    const handler = createPrivacyHandler({
      database,
      jira,
      report: async () => {
        reports++;
        throw new JiraError(429, "Retry later", 7200);
      },
    });
    await assert.rejects(handler("site"), /Retry later/);
    await handler("site");
    assert.equal(reports, 1);
  } finally {
    sql.db.close();
  }
});

test("K3: a recorded erasure request immediately blocks old approvals and new actor writes", async () => {
  const sql = new PrivacySql();
  const database = new Database(sql, () => 1800000000000);
  try {
    await database.putContainment("site", structuredClone(state));
    await database.recordPrivacyReport(
      "site",
      "signer-account",
      1800604800000,
      "closed",
    );
    const observed = await database.readOnly().getContainment("site", "123");
    assert.equal(observed!.hold!.ready, false);
    assert.equal(observed!.hold!.signer, undefined);
    assert.equal(observed!.hold!.by, "asfound-erased-holder");
    const stored = JSON.parse(
      sql.db
        .prepare("SELECT state_json FROM asfound_containment WHERE site_id = ?")
        .get("site")!.state_json as string,
    ) as ContainmentRecord;
    assert.equal(stored.hold!.signer, "signer-account");
    await assert.rejects(
      database.putContainment("site", structuredClone(state)),
      /privacy/,
    );
  } finally {
    sql.db.close();
  }
});

test("K3: malformed containment values cannot retain nested personal data", async () => {
  for (const marker of [
    [],
    "personal",
    { version: 1, held: true, evidenceLink: { heldBy: "private-user" } },
  ]) {
    let written: unknown;
    const jira = new Jira(async (path, options) => {
      if (path.includes("?fields="))
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              id: "123",
              fields: { project: { id: "1" }, labels: ["asfound-sample-v1"] },
              properties: { "asfound-containment": marker },
            }),
        };
      if (options.method === "PUT") written = JSON.parse(options.body!);
      return { status: 200, ok: true, text: async () => '{"keys":[]}' };
    });
    await jira.reconcilePrivateProperties("123", "1");
    assert.deepEqual(written, { version: 1, held: true });
  }
});

test("K3: a disappearing comment preserves the pending account and does not advance its issue cursor", async () => {
  const sql = new PrivacySql();
  const database = new Database(sql, () => 1800000000000);
  const jira = new Jira(async (path, options) => {
    if (path === "/rest/api/3/myself")
      return {
        status: 200,
        ok: true,
        text: async () => '{"accountId":"app","accountType":"app"}',
      };
    if (options.method === "PUT")
      throw new JiraError(404, "Comment disappeared");
    return {
      status: 200,
      ok: true,
      text: async () =>
        JSON.stringify({
          comments: [1, 2].map((id) => ({
            id: String(id),
            author: { accountId: "app" },
            body: {
              type: "doc",
              version: 1,
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "mention", attrs: { id: "holder-account" } },
                  ],
                },
              ],
            },
          })),
          total: 2,
        }),
    };
  });
  try {
    await database.putContainment("site", structuredClone(state));
    await database.recordPrivacyReport(
      "site",
      "holder-account",
      1800604800000,
      "closed",
    );
    await assert.rejects(
      createPrivacyHandler({
        database,
        jira,
        report: async () => ({ updates: [], cycleSeconds: 604800 }),
      })("site"),
      /Comment disappeared/,
    );
    const pending = (await database.privacyAccounts("site")).find(
      ({ accountId }) => accountId === "holder-account",
    )!;
    assert.equal(pending.action, "closed");
    assert.equal(pending.eraseCursor, undefined);
  } finally {
    sql.db.close();
  }
});

test("K3: due reporting progresses before slow failing legacy cleanup", async () => {
  const sql = new PrivacySql();
  let now = 1800000000000;
  const database = new Database(sql, () => now);
  let reports = 0;
  const jira = new Jira(async () => {
    now += 50000;
    throw new JiraError(403, "Slow denied cleanup");
  });
  try {
    await database.saveSettings("site", {
      projectId: "1",
      issueTypeId: "2",
      linkTypeId: "3",
      policy: "step",
      writeBack: "none",
      recordsMode: "jira",
    });
    await database.putContainment("site", structuredClone(state));
    await database.putContainment("site", {
      ...structuredClone(state),
      lotIssueId: "124",
    });
    await assert.rejects(
      createPrivacyHandler({
        database,
        jira,
        now: () => now,
        report: async () => {
          reports++;
          return { updates: [], cycleSeconds: 604800 };
        },
      })("site"),
      /Slow denied cleanup/,
    );
    assert.equal(reports, 1);
  } finally {
    sql.db.close();
  }
});

test("K3: all returned privacy actions are checkpointed atomically", async () => {
  const sql = new PrivacySql();
  const database = new Database(sql, () => 1800000000000);
  try {
    await database.saveEvidenceConfirmers("site", "456", "a".repeat(64), [
      "account-0",
      "account-1",
    ]);
    sql.db.exec(
      "CREATE TRIGGER fail_second_account BEFORE UPDATE ON asfound_privacy_accounts WHEN NEW.account_id = 'account-1' BEGIN SELECT RAISE(ABORT, 'Interrupted response checkpoint'); END",
    );
    await assert.rejects(
      database.recordPrivacyReports(
        "site",
        ["account-0", "account-1"].map((accountId) => ({
          accountId,
          nextReportAt: 1800604800000,
          action: "closed" as const,
        })),
      ),
      /Interrupted response checkpoint/,
    );
    assert.equal(
      (await database.privacyAccounts("site")).every(
        ({ action, nextReportAt }) => !action && nextReportAt === 0,
      ),
      true,
    );
  } finally {
    sql.db.close();
  }
});

test("K3: a populated 225-account inventory fits the reporting budget with slow SQL", async () => {
  const sql = new PrivacySql();
  let now = 1800000000000;
  const adapter: SqlAdapter = {
    migrate: sql.migrate.bind(sql),
    execute: async (statement, parameters) => {
      now += 100;
      return sql.execute(statement, parameters);
    },
  };
  const database = new Database(adapter, () => now);
  let reported = 0;
  try {
    await database.saveEvidenceConfirmers(
      "site",
      "456",
      "a".repeat(64),
      Array.from({ length: 225 }, (_, index) => `account-${index}`),
    );
    await createPrivacyHandler({
      database,
      jira: new Jira(async () => {
        throw new Error("No mapped issues");
      }),
      now: () => now,
      report: async (accounts) => {
        reported += accounts.length;
        return { updates: [], cycleSeconds: 604800 };
      },
    })("site");
    assert.equal(reported, 90);
  } finally {
    sql.db.close();
  }
});

test("K3: confirmed Reset removal retires only its same-site legacy anchor", async () => {
  const sql = new PrivacySql();
  const database = new Database(sql, () => 1800000000000);
  try {
    await database.ensureSchema();
    const insert = sql.db.prepare(
      "INSERT INTO asfound_notebook_sync (site_id, project_id, anchor_issue_id, generation) VALUES (?, ?, ?, ?)",
    );
    insert.run("site", "project-1", "123", "old-1");
    insert.run("site", "project-2", "124", "old-2");
    insert.run("other-site", "project-1", "123", "old-3");
    await database.deleteEvidence("site", "123");
    assert.deepEqual(await database.privacyIssueIds("site"), ["124"]);
    assert.deepEqual(await database.privacyIssueIds("other-site"), ["123"]);
    assert.equal(
      sql.db
        .prepare(
          "SELECT anchor_issue_id FROM asfound_notebook_sync WHERE site_id = ? AND project_id = ?",
        )
        .get("site", "project-1")!.anchor_issue_id,
      null,
    );
  } finally {
    sql.db.close();
  }
});
