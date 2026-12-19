import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCase } from "../src/case-import.ts";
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
import { correctionKey, correctionOutboxKey } from "../src/onset-key.ts";
import type { CorrectionRecord } from "../src/reversal.ts";
import { SAMPLES } from "../../shared/sample-lab.ts";
import { LabService, sampleRecords } from "../src/service.ts";

class PrivacySql implements SqlAdapter {
  readonly db = new DatabaseSync(":memory:");
  readonly statements: string[] = [];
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
      for (const implied of migration.impliedApplied ?? []) {
        this.applied.add(implied);
      }
    }
    return 0;
  }
  async execute(statement: string, parameters: SqlValue[]) {
    this.statements.push(statement);
    if (statement === "SELECT name FROM __migrations")
      return { rows: [...this.applied].map((name) => ({ name })) };
    const translated = statement
      .replace(/INSERT IGNORE/g, "INSERT OR IGNORE")
      .replace(/ON DUPLICATE KEY UPDATE/g, "ON CONFLICT DO UPDATE SET")
      .replace(/VALUES\((\w+)\)/g, "excluded.$1");
    const query = this.db.prepare(translated);
    return {
      rows: translated.startsWith("UPDATE asfound_imported_cases")
        ? { affectedRows: Number(query.run(...parameters).changes) }
        : /^\s*SELECT/.test(translated)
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
      "2027-01-15T08:00:00.000Z",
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
  assert.deepEqual(await jira.privacyCommentPage("123", 0), {
    accounts: ["historical-account"], nextOffset: 1, previousId: "1",
  });
  assert.deepEqual(await jira.privacyCommentPage("123", 1), { accounts: [] });
  await jira.privacyCommentPage("123", 0, "historical-account");
  await jira.privacyCommentPage("123", 1, "historical-account");
  assert.equal(writes.length, 1);
  assert.equal(JSON.stringify(writes).includes("historical-account"), false);
  assert.equal(JSON.stringify(writes).includes("Former user"), true);
});

test("K3: a removed earlier Jira comment restarts erasure from a checked boundary", async () => {
  const mentions = ["1", "2", "3"].map((id) => ({
    id, author: { accountId: "app" },
    body: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "mention", attrs: { id: "closed-account" } }] }] },
  }));
  const updated: string[] = [];
  const jira = new Jira(async (path, { method }) => {
    let body: unknown;
    if (path.endsWith("/myself")) body = { accountId: "app", accountType: "app" };
    else if (method === "PUT") updated.push(path.split("/").at(-1)!);
    else {
      const start = Number(new URL(path, "https://example.test").searchParams.get("startAt"));
      body = { comments: mentions.slice(start, start + 2), total: mentions.length };
    }
    return { status: 200, ok: true, text: async () => body === undefined ? "" : JSON.stringify(body) };
  });
  const first = await jira.privacyCommentPage("123", 0, "closed-account");
  assert.equal(first.nextOffset, 2);
  assert.equal(first.previousId, "2");
  mentions.shift();
  const shifted = await jira.privacyCommentPage("123", first.nextOffset, "closed-account", first.previousId);
  assert.equal(shifted.nextOffset, 0);
  await jira.privacyCommentPage("123", shifted.nextOffset, "closed-account");
  assert.ok(updated.includes("3"));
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
      let written: typeof current | undefined;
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
                key: "LAB-1",
                fields: { project: { id: "1" }, labels: ["asfound-sample-v1"], issuelinks: [] },
                properties: { asfound: written ?? current },
              }),
          };
        if (options.method === "PUT") {
          const saved = await database.listRecords("site");
          if (!written)
            assert.equal(saved[0].record.kind === "lot" && saved[0].record.data.customer, lot.data.customer);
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
        const service = new LabService(database, jira);
        if (customer === "changed" && recordsMode === "jira")
          await assert.rejects(service.readSnapshot("site"), /customer conflict/i);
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
        if (customer === "changed" && recordsMode === "jira") {
          await assert.rejects(service.readSnapshot("site"), /customer conflict/i);
          const preserved = sql.db.prepare(
            "SELECT project_id, lot_id, jira_customer, sql_customer FROM asfound_lot_customer_conflicts WHERE site_id = ? AND issue_id = ?",
          ).get("site", "123");
          assert.deepEqual({ ...preserved }, {
            project_id: "1", lot_id: lot.data.id,
            jira_customer: current.data.customer, sql_customer: lot.data.customer,
          });
          await assert.rejects(
            async () => service.legacyLotCustomer("site", "123", async () => {
              throw new Error("Lot access denied");
            }),
            /Lot access denied/,
          );
          const authorize = async () => jira.issue("123");
          const conflict = await service.legacyLotCustomer("site", "123", authorize);
          assert.equal(conflict?.jiraCustomer, current.data.customer);
          assert.ok(conflict?.version);
          await assert.rejects(service.legacyLotCustomer("site", "123", authorize, { use: "jira", version: "0".repeat(64) }), /changed/);
          await service.legacyLotCustomer("site", "123", authorize, { use: "jira", version: conflict.version });
          const resolved = (await database.listRecords("site"))[0].record;
          assert.equal(resolved.kind === "lot" && resolved.data.customer, current.data.customer);
          assert.equal(await service.legacyLotCustomer("site", "123", authorize), undefined);
          written = { ...current, data: { ...current.data, customer: "Later Jira correction" } };
          const later = await service.legacyLotCustomer("site", "123", authorize);
          assert.equal(later?.jiraCustomer, "Later Jira correction");
          await assert.rejects(service.legacyLotCustomer("site", "123", authorize, { use: "jira", version: conflict.version }), /changed/);
          await service.legacyLotCustomer("site", "123", authorize, { use: "jira", version: later.version });
          const updated = (await database.listRecords("site"))[0].record;
          assert.equal(updated.kind === "lot" && updated.data.customer, "Later Jira correction");
        }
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
    const started = now;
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
    assert.ok(now - started < 25000);
  } finally {
    sql.db.close();
  }
});

test("K3: pending erasure, due reporting and legacy cleanup each advance on consecutive ticks", async () => {
  const sql = new PrivacySql();
  let now = 1800000000000;
  const database = new Database(sql, () => now);
  const attempted: string[] = [];
  const deleted: string[] = [];
  const reports: string[] = [];
  const jira = new Jira(async (path, { method }) => {
    const issueId = /\/issue\/(\d+)/.exec(path)?.[1];
    if (path.endsWith("/myself")) return { status: 200, ok: true, text: async () => '{"accountId":"app","accountType":"app"}' };
    if (path.includes("/comment?") && deleted.length > 0) {
      attempted.push(issueId!);
      now += 5000;
      throw new JiraError(403, "Denied erasure");
    }
    if (method === "DELETE") deleted.push(issueId!);
    const body = path.includes("?fields=")
      ? { id: issueId, fields: { project: { id: "1" }, labels: ["asfound-sample-v1"] } }
      : path.includes("/comment?") ? { comments: [], total: 0 }
      : { keys: [{ key: "asfound-notebook" }] };
    return { status: 200, ok: true, text: async () => JSON.stringify(body) };
  });
  try {
    await database.saveSettings("site", { projectId: "1", issueTypeId: "2", linkTypeId: "3", policy: "step", writeBack: "none", recordsMode: "jira" });
    await database.putContainment("site", structuredClone(state));
    await database.putContainment("site", { ...structuredClone(state), lotIssueId: "124" });
    await database.recordPrivacyReport("site", "holder-account", now, "closed");
    const handler = createPrivacyHandler({ database, jira, now: () => now, report: async (accounts) => {
      reports.push(...accounts.map(({ accountId }) => accountId));
      return { updates: [], cycleSeconds: 1 };
    } });
    for (let tick = 0; tick < 2; tick++) {
      await assert.rejects(handler("site"), /Denied erasure/);
      now += 3600000;
    }
    assert.deepEqual(reports, ["signer-account", "signer-account"]);
    assert.deepEqual([...new Set(deleted)].sort(), ["123", "124"]);
    assert.deepEqual([...new Set(attempted)].sort(), ["123", "124"]);
    assert.equal((await database.privacyAccounts("site")).find(({ accountId }) => accountId === "holder-account")?.action, "closed");
  } finally {
    sql.db.close();
  }
});

test("K3: repeated reporting failures do not block legacy property deletion", async () => {
  const sql = new PrivacySql();
  const database = new Database(sql, () => 1800000000000);
  let reports = 0;
  const deleted: string[] = [];
  const jira = new Jira(async (path, { method }) => {
    if (method === "DELETE") deleted.push(path);
    const body = path.endsWith("/myself") ? { accountId: "app", accountType: "app" }
      : path.includes("?fields=") ? { id: "123", fields: { project: { id: "1" }, labels: ["asfound-sample-v1"] } }
      : path.includes("/comment?") ? { comments: [], total: 0 }
      : { keys: [{ key: "asfound-notebook" }] };
    return { status: 200, ok: true, text: async () => JSON.stringify(body) };
  });
  try {
    await database.saveSettings("site", { projectId: "1", issueTypeId: "2", linkTypeId: "3", policy: "step", writeBack: "none", recordsMode: "jira" });
    await database.putContainment("site", structuredClone(state));
    const handler = createPrivacyHandler({ database, jira, report: async () => {
      reports++;
      throw new Error("Reporter unavailable");
    } });
    await assert.rejects(handler("site"), /Reporter unavailable/);
    await assert.rejects(handler("site"), /Reporter unavailable/);
    assert.equal(reports, 2);
    assert.deepEqual(deleted, ["/rest/api/3/issue/123/properties/asfound-notebook"]);
    assert.equal((await database.privacyCleanupCompleted("site")).has("123"), true);
  } finally {
    sql.db.close();
  }
});

test("K3: slow native privacy inventory resumes within an issue and retains dated actors", async () => {
  const sql = new PrivacySql();
  let now = 1800000000000;
  const database = new Database(sql, () => now);
  let tick = 0;
  const starts: number[][] = [];
  const reports = new Map<string, string>();
  const jira = new Jira(async (path) => {
    let body: unknown;
    if (path.includes("/comment?")) {
      const params = new URL(path, "https://example.test").searchParams;
      const start = Number(params.get("startAt"));
      starts[tick].push(start);
      now += 2400;
      const count = params.get("maxResults") === "11" ? 2 : 1;
      body = { comments: Array.from({ length: Math.min(count, 8 - start) }, (_, index) => {
        const id = start + index;
        return { id: String(id + 1), author: { accountId: "app" }, body: { type: "doc", version: 1, content: [{ type: "mention", attrs: { id: id === 0 ? "holder-account" : `historical-${id}` } }] } };
      }), total: 8 };
    } else if (path.endsWith("/myself")) body = { accountId: "app", accountType: "app" };
    else if (path.includes("?fields=")) body = { id: "123", fields: { project: { id: "1" }, labels: ["asfound-sample-v1"] } };
    else body = { keys: [] };
    return { status: 200, ok: true, text: async () => JSON.stringify(body) };
  });
  try {
    await database.saveSettings("site", { projectId: "1", issueTypeId: "2", linkTypeId: "3", policy: "step", writeBack: "none", recordsMode: "jira" });
    await database.putContainment("site", structuredClone(state));
    const handler = createPrivacyHandler({ database, jira, now: () => now, report: async (accounts) => {
      for (const { accountId, updatedAt } of accounts) reports.set(accountId, updatedAt);
      return { updates: [], cycleSeconds: 1 };
    } });
    for (; tick < 6; tick++) {
      starts.push([]);
      const started = now;
      await handler("site");
      assert.ok(now - started < 25000);
      now += 3600000;
    }
    assert.equal(starts[0].includes(7), false);
    assert.ok(starts.slice(1).some((offsets) => offsets[0] > 0));
    assert.equal((await database.privacyCleanupCompleted("site")).has("123"), true);
    assert.equal(reports.get("holder-account"), "2027-01-15T08:00:00.000Z");
    assert.equal(reports.get("historical-7"), "1970-01-01T00:00:00.000Z");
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

test("erasure scrubs app-authored mentions on notice draft and case-review issues without losing SAMPLE_LABEL ownership guard", async () => {
  const sql = new PrivacySql();
  const database = new Database(sql, () => 1800000000000);
  const reviewLabel = "asfound-case-review-00000000-0000-0000-0000-000000000099";
  const updatedComments: { issueId: string; commentId: string; body: unknown }[] = [];
  const deletedProps: string[] = [];
  const updatedProps: string[] = [];
  let dropNoticeSampleLabel = false;
  let dropReviewLabel = false;
  let dropReviewBaseLabel = false;
  let activeReviewLabel = reviewLabel;
  let commentErrorFor201: { status: number; message: string } | undefined;
  let commentPutErrorFor201: number | undefined;
  let issueErrorFor201: number | undefined;
  const jira = new Jira(async (path, options) => {
    if (path === "/rest/api/3/myself")
      return { status: 200, ok: true, text: async () => '{"accountId":"app","accountType":"app"}' };
    if (path.startsWith("/rest/api/3/mypermissions?"))
      return { status: 200, ok: true, text: async () => '{"permissions":{"BROWSE_PROJECTS":{"havePermission":true}}}' };
    const issueId = /\/issue\/(\d+)/.exec(path)?.[1];
    if (options.method === "DELETE") {
      deletedProps.push(path);
      return { status: 200, ok: true, text: async () => "" };
    }
    if (options.method === "PUT" && path.includes("/properties/")) {
      updatedProps.push(path);
      return { status: 200, ok: true, text: async () => "" };
    }
    if (options.method === "PUT" && path.includes("/comment/")) {
      if (issueId === "201" && commentPutErrorFor201)
        return { status: commentPutErrorFor201, ok: false, text: async () => "Comment write failed" };
      updatedComments.push({
        issueId: issueId!,
        commentId: path.split("/").at(-1)!,
        body: JSON.parse(options.body!),
      });
      return { status: 200, ok: true, text: async () => "" };
    }
    if (path.includes("?fields=")) {
      if (issueId === "201" && issueErrorFor201)
        return { status: issueErrorFor201, ok: false, text: async () => "Issue unreadable" };
      if (issueId === "201" || issueId === "202" || issueId === "203") {
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              id: issueId,
              fields: {
                project: { id: "1" },
                labels: dropNoticeSampleLabel ? ["asfound-draft-notice"] : ["asfound-sample-v1", "asfound-draft-notice"],
              },
            }),
        };
      }
      if (issueId === "301") {
        return {
          status: 200,
          ok: true,
          text: async () =>
            JSON.stringify({
              id: "301",
              fields: {
                project: { id: "1" },
                labels: dropReviewLabel
                  ? ["asfound-case-review"]
                  : dropReviewBaseLabel
                    ? [activeReviewLabel]
                    : ["asfound-case-review", activeReviewLabel],
              },
            }),
        };
      }
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            id: issueId,
            fields: { project: { id: "1" }, labels: ["asfound-sample-v1"] },
          }),
      };
    }
    if (path.includes("/comment?")) {
      const commentError = issueId === "201" ? commentErrorFor201 : undefined;
      if (commentError) {
        return {
          status: commentError.status,
          ok: false,
          text: async () => commentError.message,
        };
      }
      return {
        status: 200,
        ok: true,
        text: async () =>
          JSON.stringify({
            comments: [
              {
                id: `c-${issueId}`,
                author: { accountId: "app" },
                body: {
                  type: "doc",
                  version: 1,
                  content: [
                    { type: "paragraph", content: [{ type: "mention", attrs: { id: "holder-account" } }] },
                  ],
                },
              },
              {
                id: `c-human-${issueId}`,
                author: { accountId: "human" },
                body: {
                  type: "doc",
                  version: 1,
                  content: [
                    { type: "paragraph", content: [{ type: "mention", attrs: { id: "holder-account" } }] },
                  ],
                },
              },
            ],
            total: 2,
          }),
      };
    }
    return {
      status: 200,
      ok: true,
      text: async () =>
        JSON.stringify({
          keys:
            (dropNoticeSampleLabel && ["201", "202", "203"].includes(issueId!)) ||
            ((dropReviewLabel || dropReviewBaseLabel || activeReviewLabel !== reviewLabel) && issueId === "301")
              ? [{ key: "asfound-notebook" }]
              : [],
        }),
    };
  });
  try {
    await database.ensureSchema("cases");
    await database.saveSettings("site", {
      projectId: "1",
      issueTypeId: "2",
      linkTypeId: "3",
      policy: "step",
      writeBack: "none",
      recordsMode: "jira",
    });
    await database.putContainment("site", {
      ...structuredClone(state),
      notice: {
        calibrationIssueId: "456",
        hash: "a".repeat(64),
        revision: "b".repeat(64),
        label: "asfound-notice-current",
        text: "Draft",
        pending: false,
        ready: true,
        issueId: "201",
        supersedes: {
          calibrationIssueId: "456",
          hash: "c".repeat(64),
          revision: "d".repeat(64),
          label: "asfound-notice-prev",
          issueId: "202",
        },
      },
      withdrawals: [
        {
          issueId: "203",
          issueKey: "LAB-203",
          customer: "Customer A",
          label: "asfound-notice-w",
          ready: true,
          original: { calibrationIssueId: "456", hash: "e".repeat(64), revision: "f".repeat(64) },
          superseding: { calibrationIssueId: "456", hash: "a".repeat(64), revision: "b".repeat(64) },
        },
      ],
    });
    const settingsJson = (await database.getSettingsSnapshot("site"))!.json;
    const doc = parseCase(readFileSync("test/fixtures/cases/pressure.json", "utf8"));
    await database.insertImportedCase("site", "1", doc, "step", "a".repeat(64), "rev-1", settingsJson);
    const saved = (await database.getImportedCase("site", "1", doc.caseId))!;
    await database.updateImportedCase("site", "1", doc, saved, "rev-1", settingsJson, [
      {
        revision: "rev-1",
        calibrationId: doc.calibrations[0].id,
        reportHash: "a".repeat(64),
        label: reviewLabel,
        issueId: "301",
      },
    ]);
    await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");

    const handler = createPrivacyHandler({
      database,
      jira,
      report: async () => ({ updates: [], cycleSeconds: 604800 }),
    });
    const holderPending = async () =>
      (await database.privacyAccounts("site")).some((a) => a.accountId === "holder-account");
    const assertScrubbed = (issueId: string) => {
      const updated = updatedComments.find((c) => c.issueId === issueId);
      assert.ok(updated, `Expected mention erasure on issue ${issueId}`);
      assert.equal(updated.commentId, `c-${issueId}`);
      assert.doesNotMatch(JSON.stringify(updated.body), /holder-account/);
      assert.match(JSON.stringify(updated.body), /Former user/);
      assert.equal(updatedComments.some((c) => c.commentId.startsWith("c-human-")), false);
    };
    const assertPropertiesUntouched = (issueId: string) => {
      assert.equal(
        [...deletedProps, ...updatedProps].some((path) => path.includes(`/issue/${issueId}/`)),
        false,
        `Unowned issue ${issueId} properties must not be touched`,
      );
    };

    // Ownership guard: missing SAMPLE_LABEL on notice drafts must reject the property cleanup, but the app's own
    // comments on those issues are still scrubbed and the account completes erasure.
    dropNoticeSampleLabel = true;
    await assert.rejects(handler("site"), /owned sample work item/);
    for (const issueId of ["201", "202", "203"]) {
      assertScrubbed(issueId);
      assertPropertiesUntouched(issueId);
    }
    assert.equal(await holderPending(), false, "Unowned issues must not block completePrivacyErasure");

    // An unowned issue whose comments are no longer readable (404) never blocks erasure completion.
    updatedComments.length = 0;
    await database.registerHistoricalAccounts("site", ["holder-account"]);
    await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");
    commentErrorFor201 = { status: 404, message: "gone" };
    await assert.rejects(handler("site"), /owned sample work item/);
    assert.equal(updatedComments.some((c) => c.issueId === "201"), false);
    assertScrubbed("202");
    assert.equal(await holderPending(), false, "An unreadable unowned issue must not block completePrivacyErasure");

    // A transient failure on an unowned issue keeps the account pending until its comments are scrubbed.
    updatedComments.length = 0;
    await database.registerHistoricalAccounts("site", ["holder-account"]);
    await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");
    commentErrorFor201 = { status: 500, message: "busy" };
    await assert.rejects(handler("site"), /owned sample work item/);
    assert.equal(await holderPending(), true, "A transient comment failure must keep the account pending");
    commentErrorFor201 = undefined;
    await assert.rejects(handler("site"), /owned sample work item/);
    assertScrubbed("201");
    assertPropertiesUntouched("201");
    assert.equal(await holderPending(), false);

    // A failed write of a readable unowned issue's comment is not an unreadable issue: the account stays pending.
    updatedComments.length = 0;
    await database.registerHistoricalAccounts("site", ["holder-account"]);
    await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");
    commentPutErrorFor201 = 404;
    await assert.rejects(handler("site"), /owned sample work item/);
    assert.equal(updatedComments.some((c) => c.issueId === "201"), false);
    assert.equal(await holderPending(), true, "A failed comment save on a readable issue must keep the account pending");
    commentPutErrorFor201 = undefined;
    await assert.rejects(handler("site"), /owned sample work item/);
    assertScrubbed("201");
    assertPropertiesUntouched("201");
    assert.equal(await holderPending(), false);

    // An issue whose first read is 403/404 runs no cleanup and is excused only if its comments are unreadable too.
    for (const status of [404, 403]) {
      updatedComments.length = 0;
      await database.registerHistoricalAccounts("site", ["holder-account"]);
      await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");
      issueErrorFor201 = status;
      commentErrorFor201 = { status: 500, message: "busy" };
      await assert.rejects(handler("site"));
      assert.equal(await holderPending(), true, "A transient comment failure must keep the account pending");
      commentErrorFor201 = { status, message: "gone" };
      await assert.rejects(handler("site"));
      assert.equal(updatedComments.some((c) => c.issueId === "201"), false);
      assertPropertiesUntouched("201");
      assert.equal(await holderPending(), false, `A first read ${status} must not block completePrivacyErasure`);
    }
    issueErrorFor201 = undefined;
    commentErrorFor201 = undefined;
    dropNoticeSampleLabel = false;

    // Ownership guard: missing asfound-case-review-* label on case-review issue must reject its property cleanup.
    updatedComments.length = 0;
    await database.registerHistoricalAccounts("site", ["holder-account"]);
    await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");
    dropReviewLabel = true;
    sql.db.prepare("DELETE FROM asfound_property_cleanup WHERE site_id = ? AND issue_id = ?").run("site", "301");
    sql.db.prepare("DELETE FROM asfound_privacy_progress WHERE site_id = ? AND issue_id = ?").run("site", "301");
    await assert.rejects(
      createPrivacyHandler({
        database,
        jira,
        report: async () => ({ updates: [], cycleSeconds: 604800 }),
      })("site"),
      /owned case-review work item/,
    );
    assertScrubbed("301");
    assertPropertiesUntouched("301");
    dropReviewLabel = false;

    // Ownership guard: shared non-UUID label like asfound-case-review-stale or missing base label must fail.
    updatedComments.length = 0;
    await database.registerHistoricalAccounts("site", ["holder-account"]);
    await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");
    activeReviewLabel = "asfound-case-review-stale";
    await database.updateImportedCase("site", "1", doc, (await database.getImportedCase("site", "1", doc.caseId))!, "rev-1", settingsJson, [
      { revision: "rev-1", calibrationId: doc.calibrations[0].id, reportHash: "a".repeat(64), label: activeReviewLabel, issueId: "301" },
    ]);
    sql.db.prepare("DELETE FROM asfound_property_cleanup WHERE site_id = ? AND issue_id = ?").run("site", "301");
    sql.db.prepare("DELETE FROM asfound_privacy_progress WHERE site_id = ? AND issue_id = ?").run("site", "301");
    await assert.rejects(
      createPrivacyHandler({
        database,
        jira,
        report: async () => ({ updates: [], cycleSeconds: 604800 }),
      })("site"),
      /owned case-review work item/,
    );
    assertScrubbed("301");
    assertPropertiesUntouched("301");

    activeReviewLabel = reviewLabel;
    await database.updateImportedCase("site", "1", doc, (await database.getImportedCase("site", "1", doc.caseId))!, "rev-1", settingsJson, [
      { revision: "rev-1", calibrationId: doc.calibrations[0].id, reportHash: "a".repeat(64), label: reviewLabel, issueId: "301" },
    ]);
    await database.registerHistoricalAccounts("site", ["holder-account"]);
    await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");
    updatedComments.length = 0;
    dropReviewBaseLabel = true;
    sql.db.prepare("DELETE FROM asfound_property_cleanup WHERE site_id = ? AND issue_id = ?").run("site", "301");
    sql.db.prepare("DELETE FROM asfound_privacy_progress WHERE site_id = ? AND issue_id = ?").run("site", "301");
    await assert.rejects(
      createPrivacyHandler({
        database,
        jira,
        report: async () => ({ updates: [], cycleSeconds: 604800 }),
      })("site"),
      /owned case-review work item/,
    );
    assertScrubbed("301");
    assertPropertiesUntouched("301");
    dropReviewBaseLabel = false;
    updatedComments.length = 0;

    // Valid ownership: all notice drafts (201, 202, 203), lot (123), and case-review (301) are scrubbed.
    await database.registerHistoricalAccounts("site", ["holder-account"]);
    await database.recordPrivacyReport("site", "holder-account", 1800604800000, "closed");
    sql.db.prepare("DELETE FROM asfound_property_cleanup WHERE site_id = ?").run("site");
    sql.db.prepare("DELETE FROM asfound_privacy_progress WHERE site_id = ?").run("site");
    sql.statements.length = 0;
    const result = await createPrivacyHandler({
      database,
      jira,
      report: async () => ({ updates: [], cycleSeconds: 604800 }),
    })("site");
    assert.equal(result.erased, 1);
    assert.equal(
      sql.statements.filter((s) => s.includes("FROM asfound_imported_cases")).length,
      1,
      "Privacy run must read each imported case only once",
    );
    for (const issueId of ["123", "201", "202", "203", "301"]) assertScrubbed(issueId);
    assert.equal(deletedProps.length, 0);
  } finally {
    sql.db.close();
  }
});

test("K3: correction rows and staged outbox rows follow privacy inventory, redaction and erasure", async () => {
  const sql = new PrivacySql();
  const now = 1800000000000;
  const database = new Database(sql, () => now);
  const side = {
    hash: "a".repeat(64),
    revision: "b".repeat(64),
    counts: {
      "still conforms": 0,
      "now fails": 0,
      indeterminate: 0,
      "not made worse": 0,
      "not accepted at release": 0,
    },
    needingReview: 0,
    customers: [],
    held: [],
    lots: [],
  };
  const approval = {
    lotId: "lot",
    lotIssueId: "123",
    calibrationId: "cal-1",
    generation: "g1",
    heldBy: "holder-account",
    approvedBy: "judge-account",
    approvedAt: "2026-12-14T10:30:00.000Z",
    approvedHash: "c".repeat(64),
    approvedRevision: "b".repeat(64),
  };
  const record: CorrectionRecord = {
    id: "correction-1",
    recordedAt: "2026-12-14T10:31:00.000Z",
    calibrationId: "cal-1",
    calibrationIssueId: "cal-issue",
    policy: "step",
    changes: [],
    before: side,
    after: { ...side, hash: "d".repeat(64) },
    staleApprovals: [approval],
  };
  const key = correctionKey("cal-issue");
  const correctionRow: ContainmentRecord = {
    version: 1,
    lotId: "correction",
    lotIssueId: key,
    corrections: [record],
  };
  const outboxRow: ContainmentRecord = {
    version: 1,
    lotId: "correction-outbox",
    lotIssueId: correctionOutboxKey(),
    pendingCorrections: [
      {
        batchId: "batch-1",
        record: { ...record, id: "correction-pending" },
        afterRevision: "b".repeat(64),
        landed: [{ id: "M-1", value: 1, at: "2026-12-14T10:30:00.000Z" }],
      },
    ],
  };
  try {
    await database.putContainment("site", structuredClone(correctionRow));
    await database.putContainment("site", structuredClone(outboxRow));

    const accounts = (await database.privacyAccounts("site")).map(
      (entry) => entry.accountId,
    );
    assert.ok(accounts.includes("holder-account"));
    assert.ok(accounts.includes("judge-account"));
    const issueIds = await database.privacyIssueIds("site");
    assert.equal(issueIds.includes(key), false);
    assert.equal(issueIds.includes(correctionOutboxKey()), false);

    await database.recordPrivacyReport("site", "judge-account", now + 604800000, "closed");
    const redacted = await database.getContainment("site", key);
    assert.equal(
      redacted!.corrections![0].staleApprovals[0].approvedBy,
      "asfound-erased-holder",
    );
    assert.equal(
      redacted!.corrections![0].staleApprovals[0].heldBy,
      "holder-account",
    );
    assert.equal(
      redacted!.corrections![0].staleApprovals[0].approvedAt,
      "2026-12-14T10:30:00.000Z",
    );
    const redactedOutbox = await database.getContainment(
      "site",
      correctionOutboxKey(),
    );
    assert.equal(
      redactedOutbox!.pendingCorrections![0].record.staleApprovals[0].approvedBy,
      "asfound-erased-holder",
    );

    await assert.rejects(
      database.putContainment("site", structuredClone(correctionRow)),
      /privacy/,
    );
    await database.putContainment("site", redacted!);
    await database.putContainment("site", redactedOutbox!);

    assert.equal(await database.erasePersonalData("site", "holder-account"), true);
    const rawAfterHolder = sql.db
      .prepare("SELECT state_json FROM asfound_containment WHERE site_id = ?")
      .all("site") as { state_json: string }[];
    assert.equal(
      rawAfterHolder.some(({ state_json }) => state_json.includes("holder-account")),
      false,
    );
    const stored = await database.getContainment("site", key);
    assert.equal(
      stored!.corrections![0].staleApprovals[0].heldBy,
      "asfound-erased-holder",
    );
    assert.equal(
      stored!.corrections![0].staleApprovals[0].approvedAt,
      "2026-12-14T10:30:00.000Z",
    );

    assert.equal(await database.erasePersonalData("site", "judge-account"), true);
    const rawAfterJudge = sql.db
      .prepare("SELECT state_json FROM asfound_containment WHERE site_id = ?")
      .all("site") as { state_json: string }[];
    assert.equal(
      rawAfterJudge.some(({ state_json }) => state_json.includes("judge-account")),
      false,
    );
  } finally {
    sql.db.close();
  }
});
