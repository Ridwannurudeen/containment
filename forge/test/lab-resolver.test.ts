import assert from "node:assert/strict";

const FIXED_UNEXPECTED =
  "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.";
import { test } from "node:test";
import { sampleLab, SAMPLE_FAILURE, SAMPLES } from "../../shared/sample-lab.ts";
import { lookBack, type Calibration } from "../../shared/engine.ts";
import { reportForCalibration } from "../src/core.ts";
import { createLabResolver } from "../src/index.ts";
import { Jira } from "../src/jira.ts";
import { StoragePendingError, type MappedRecord } from "../src/database.ts";
import type { SiteSettings } from "../src/records.ts";
import {
  sampleRecords,
  type LabSnapshot,
  type LabView,
  type StoredEvidence,
} from "../src/service.ts";

const SAMPLE_FAILURE_ID = SAMPLES["mass-v2"].failureId;

const SETTINGS: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10002",
  policy: "step",
  writeBack: "system",
  recordsMode: "jira",
};
const ACCESS_DENIED = {
  ok: false,
  error: "The requested evidence is unavailable.",
};
const INVALID_ACTORS = [
  "unknown",
  "asfound-erased-holder",
  "asfound-fixture-technician",
  "invalid account",
  "a".repeat(129),
];

test("R10 preview and context require the existing read authorization and never request Edit", async () => {
  for (const name of ["whatIf", "onsetCandidates"]) {
    const app = fixture();
    const value = (await app.invoke(name, {
      ...(name === "whatIf" ? { revision: app.snapshot.revision } : {}),
    })) as { ok: boolean };
    assert.equal(value.ok, true);
    assert.ok(app.calls.some((c) => c.name === "BROWSE_PROJECTS"));
    assert.ok(!app.calls.some((c) => c.name === "EDIT_ISSUES"));
    app.browse(false);
    assert.deepEqual(await app.invoke(name), ACCESS_DENIED);
  }
});

test("R12 linked context passes bounded unique numeric graph item ids and refuses anything else", async () => {
  const app = fixture();
  const ok = (await app.invoke("onsetCandidates", {
    graphIssueIds: ["30001", "30002"],
  })) as { ok: boolean };
  assert.equal(ok.ok, true);
  assert.deepEqual(app.calls.find((c) => c.name === "context")!.value, [
    "30001",
    "30002",
  ]);
  assert.equal(
    ((await app.invoke("onsetCandidates", {})) as { ok: boolean }).ok,
    true,
  );
  assert.equal(
    app.calls.filter((c) => c.name === "context").at(-1)!.value,
    undefined,
  );
  for (const graphIssueIds of [
    "30001",
    ["30001", "30001"],
    ["ari:cloud:jira:site:issue/30001"],
    [30001],
    Array.from({ length: 201 }, (_, i) => String(30000 + i)),
  ]) {
    const before = app.calls.filter((c) => c.name === "context").length;
    assert.deepEqual(await app.invoke("onsetCandidates", { graphIssueIds }), {
      ok: false,
      error: "Reload the linked context.",
    });
    assert.equal(app.calls.filter((c) => c.name === "context").length, before);
  }
  assert.equal(
    (
      (await app.invoke("onsetCandidates", {
        graphIssueIds: Array.from({ length: 200 }, (_, i) => String(30000 + i)),
      })) as { ok: boolean }
    ).ok,
    true,
  );
});

test("R12 linked context forwards validated graph source labels with the graph ids", async () => {
  const app = fixture();
  const sources = { "30001": "same-parent", "30002": "two-hops" };
  const ok = (await app.invoke("onsetCandidates", {
    graphIssueIds: ["30001", "30002"],
    graphIssueSources: sources,
  })) as { ok: boolean };
  assert.equal(ok.ok, true);
  assert.deepEqual(app.calls.find((call) => call.name === "context")!.sources, sources);
  for (const graphIssueSources of [
    null,
    [],
    "same-parent",
    { "30001": "parent" },
    { "39999": "linked" },
    { "ari:cloud:jira:x:issue/30001": "linked" },
    { "30001": "linked", "39999": "same-parent" },
  ]) {
    const before = app.calls.filter((call) => call.name === "context").length;
    assert.deepEqual(
      await app.invoke("onsetCandidates", {
        graphIssueIds: ["30001"],
        graphIssueSources,
      }),
      { ok: false, error: "Reload the linked context." },
    );
    assert.equal(app.calls.filter((call) => call.name === "context").length, before);
  }
  assert.equal(
    (
      (await app.invoke("onsetCandidates", {
        graphIssueIds: ["30001"],
        graphIssueSources: { "30001": "linked" },
      })) as { ok: boolean }
    ).ok,
    true,
  );
});

test("R10 read paths use only the read database and reject hidden, moved and newly added items", async () => {
  for (const name of ["whatIf", "onsetCandidates"]) {
    const app = fixture();
    const payload =
      name === "whatIf" ? { revision: app.snapshot.revision } : {};
    assert.equal(
      ((await app.invoke(name, payload)) as { ok: boolean }).ok,
      true,
    );
    assert.ok(
      !app.calls.some((call) =>
        ["settings", "records", "snapshot", "panel"].includes(call.name),
      ),
    );
    app.hide(app.records[0].issueId!);
    assert.deepEqual(await app.invoke(name, payload), ACCESS_DENIED);
    app.hide("none");
    app.move(app.records[0].issueId!);
    assert.deepEqual(await app.invoke(name, payload), ACCESS_DENIED);
    app.move("none");
    app.onRead(() => {
      app.snapshot.records = [
        ...app.records,
        { ...app.records[0], issueId: "99990" },
      ];
      app.hide("99990");
    });
    assert.deepEqual(await app.invoke(name, payload), ACCESS_DENIED);
    assert.ok(
      !app.calls.some(
        (call) =>
          ["what-if", "context"].includes(call.name) && call.site !== "site-a",
      ),
    );
  }
});

test("R10 accepting a proposal requires the real person and Edit on both mapped targets", async () => {
  const app = fixture();
  const instrument = app.records.find(
    (entry) => entry.record.kind === "instrument",
  )!;
  const payload = {
    instrumentIssueId: instrument.issueId!,
    revision: app.snapshot.revision,
    proposalHash: "a".repeat(64),
    checkStability: "since-calibration",
  };
  assert.equal(
    ((await app.invoke("acceptCheckProposal", payload)) as { ok: boolean }).ok,
    true,
  );
  assert.ok(
    [app.failure.issueId, instrument.issueId].every((id) =>
      app.calls.some(
        (call) => call.name === "EDIT_ISSUES" && call.issueId === id,
      ),
    ),
  );
  app.setActor(undefined);
  assert.deepEqual(
    await app.invoke("acceptCheckProposal", payload),
    ACCESS_DENIED,
  );
  app.setActor("person-a");
  app.itemEdit(false);
  assert.match(
    ((await app.invoke("acceptCheckProposal", payload)) as { error: string })
      .error,
    /Containment stopped on an unexpected reply from Jira or storage/,
  );
  app.itemEdit(true);
  for (const invalid of [
    { ...payload, instrumentIssueId: "99999" },
    { ...payload, actor: "forged" },
    { ...payload, checkStability: "always" },
    { ...payload, proposalHash: "bad" },
  ]) {
    const before = app.calls.filter(
      (call) => call.name === "accept-check",
    ).length;
    assert.equal(
      ((await app.invoke("acceptCheckProposal", invalid)) as { ok: boolean })
        .ok,
      false,
    );
    assert.equal(
      app.calls.filter((call) => call.name === "accept-check").length,
      before,
    );
  }
});

test("R10 project-page operations authorize the selected failure and panels reject target substitution", async () => {
  const app = fixture();
  const project = { project: { id: SETTINGS.projectId } };
  const selected = { issueId: app.failure.issueId! };
  for (const name of ["whatIf", "onsetCandidates"]) {
    const payload = {
      ...selected,
      ...(name === "whatIf" ? { revision: app.snapshot.revision } : {}),
    };
    assert.equal(
      ((await app.invoke(name, payload, project)) as { ok: boolean }).ok,
      true,
    );
    assert.equal(
      ((await app.invoke(name, {}, project)) as { ok: boolean }).ok,
      false,
    );
    assert.equal(
      (
        (await app.invoke(
          name,
          { issueId: app.records[0].issueId! },
          project,
        )) as { ok: boolean }
      ).ok,
      false,
    );
    assert.equal(
      (
        (await app.invoke(name, { issueId: app.records[0].issueId! })) as {
          ok: boolean;
        }
      ).ok,
      false,
    );
  }
  const payload = {
    ...selected,
    instrumentIssueId: app.records.find(
      (entry) => entry.record.kind === "instrument",
    )!.issueId!,
    revision: app.snapshot.revision,
    proposalHash: "a".repeat(64),
  };
  assert.equal(
    (
      (await app.invoke("acceptCheckProposal", payload, project)) as {
        ok: boolean;
      }
    ).ok,
    true,
  );
});

test("R10 acceptance reauthorizes lease-held and refreshed snapshots", async () => {
  const app = fixture();
  const payload = {
    instrumentIssueId: app.records.find(
      (entry) => entry.record.kind === "instrument",
    )!.issueId!,
    revision: app.snapshot.revision,
    proposalHash: "a".repeat(64),
  };
  app.onRead(() => {
    app.snapshot.records = [
      ...app.records,
      { ...app.records[0], issueId: "99991" },
    ];
    app.hide("99991");
  });
  assert.deepEqual(
    await app.invoke("acceptCheckProposal", payload),
    ACCESS_DENIED,
  );
});

test("R10-C previews reject missing, malformed and stale displayed revisions", async () => {
  for (const revision of [
    undefined,
    null,
    1,
    "bad",
    "A".repeat(64),
    "b".repeat(64),
  ]) {
    const app = fixture();
    assert.deepEqual(await app.invoke("whatIf", { revision, error: 60 }), {
      ok: false,
      error:
        "The lab changed or its revision is missing. Refresh before previewing.",
    });
    assert(
      !app.calls.some((call) =>
        ["save-record", "save-measurements", "accept-check"].includes(
          call.name,
        ),
      ),
    );
  }
});

test("R10-C preview checks the actual computation snapshot after a mid-read revision change", async () => {
  const app = fixture();
  const revision = app.snapshot.revision;
  app.onRead(() => {
    app.snapshot.revision = "b".repeat(64);
    app.snapshot.lab.instruments[0].unit = "g";
  });
  assert.deepEqual(await app.invoke("whatIf", { revision, error: 60 }), {
    ok: false,
    error:
      "The lab changed or its revision is missing. Refresh before previewing.",
  });
});

test("R10-C matching preview revisions preserve read authorization and strict metrology inputs", async () => {
  const app = fixture();
  assert.equal(
    (
      (await app.invoke("whatIf", {
        revision: app.snapshot.revision,
        error: 60,
      })) as { ok: boolean }
    ).ok,
    true,
  );
  assert.deepEqual(app.calls.find((call) => call.name === "what-if")?.value, {
    error: 60,
  });
  assert(app.calls.some((call) => call.name === "BROWSE_PROJECTS"));
  assert(
    !app.calls.some((call) =>
      [
        "EDIT_ISSUES",
        "save-record",
        "save-measurements",
        "accept-check",
      ].includes(call.name),
    ),
  );
});
const STORED_EVIDENCE: StoredEvidence[] = [
  {
    hash: "b".repeat(64),
    inputs: [
      {
        headline: "Remote",
        evidence: `https://example.invalid/procedure\nlook-back ${"b".repeat(64)}`,
      },
    ],
    confirmers: ["fictional-confirmer"],
  },
];

function fixture(recordsMode: SiteSettings["recordsMode"] = "jira") {
  const settings = { ...SETTINGS, recordsMode };
  const accessSeen: string[] = [];
  const calls: {
    name: string;
    site?: string;
    issueId?: string;
    value?: unknown;
    sources?: unknown;
  }[] = [];
  const records: MappedRecord[] = sampleRecords(SAMPLES["mass-v2"]).map(
    (record, index) => ({
      record,
      ready: true,
      issueId: String(20000 + index),
      issueKey: `LAB-${index + 1}`,
    }),
  );
  const failure = records.find(
    (entry) => entry.record.data.id === SAMPLE_FAILURE_ID,
  )!;
  const snapshot: LabSnapshot = {
    revision: "a".repeat(64),
    settings,
    records,
    lab: sampleLab(),
    failures: [{ id: SAMPLE_FAILURE_ID, issueId: failure.issueId! }],
  };
  let configured = true;
  let prepareStorageError: Error | undefined;
  let prepareStorageCalls = 0;
  let canBrowse = true;
  let canEdit = true;
  let canCreate = true;
  let actor: string | undefined = "person-a";
  const principalBrowse = new Map([
    ["person-a", true],
    ["ordinary-reader", true],
    ["second-reader", true],
    ["unprivileged-reader", false],
    ...INVALID_ACTORS.map((id) => [id, true] as const),
  ]);
  let deniedPermission: string | undefined;
  let failurePanel = false;
  let noticeId: string | undefined;
  let hiddenIssue: string | undefined;
  let movedIssue: string | undefined;
  const issueStatuses = new Map<string, 403 | 404>();
  let itemEdit = true;
  let onRead: (() => void) | undefined;
  let onSave:
    | ((authorize?: (issueId: string) => Promise<void>) => Promise<void>)
    | undefined;
  const jira = new Jira(async (path, options) => {
    assert.equal(options.method, "GET");
    const issueId = /^\/rest\/api\/3\/issue\/(\d+)\?/.exec(path)?.[1];
    assert(issueId, path);
    const status =
      issueStatuses.get(issueId) ?? (issueId === hiddenIssue ? 403 : 200);
    calls.push({ name: "jira-response", issueId, value: status });
    return {
      ok: status === 200,
      status,
      async text() {
        return JSON.stringify({
          id: issueId,
          fields: {
            project: {
              id: issueId === movedIssue ? "99999" : SETTINGS.projectId,
            },
          },
        });
      },
    };
  });
  const resolver = createLabResolver({
    readDb: {
      async getSettings(site) {
        calls.push({ name: "readonly-settings", site });
        return configured ? settings : undefined;
      },
      async listRecords(site) {
        calls.push({ name: "readonly-records", site });
        return records;
      },
    },
    readService: {
      async whatIf(site, issueId, input, verify) {
        calls.push({ name: "what-if", site, issueId, value: input });
        onRead?.();
        await verify?.(snapshot);
        return {
          saved: false,
          report: lookBack(sampleLab(), SAMPLE_FAILURE),
          ranking: [],
        };
      },
      async investigationContext(site, issueId, _read, verify, graphIssueIds, graphSources) {
        calls.push({ name: "context", site, issueId, value: graphIssueIds, sources: graphSources });
        onRead?.();
        await verify?.(snapshot);
        return {
          onsetCandidates: [
            {
              issueKey: "LAB-12",
              date: "2026-07-14T00:00:00.000Z",
              dateSource: "asfound-event",
              summary: "Fictional maintenance evidence",
              source: "jira-link",
            },
          ],
          checkProposals: [],
        };
      },
    },
    db: {
      async getSettings(site) {
        calls.push({ name: "settings", site });
        return configured ? settings : undefined;
      },
      async listRecords(site) {
        calls.push({ name: "records", site });
        return records;
      },
    },
    user: {
      async requirePermission(_project, permission, issueId) {
        calls.push({ name: permission, issueId });
        if (permission === deniedPermission)
          throw new Error(`${permission} denied`);
        if (
          permission === "BROWSE_PROJECTS" &&
          (!canBrowse || principalBrowse.get(actor ?? "") !== true)
        )
          throw new Error("Browse denied");
        if (
          permission === "EDIT_ISSUES" &&
          (!canEdit || (issueId && !itemEdit))
        )
          throw new Error("Edit denied");
        if (permission === "CREATE_ISSUES" && !canCreate)
          throw new Error("Create denied");
      },
      async issue(issueId) {
        calls.push({ name: "user-issue", issueId });
        return jira.issue(issueId);
      },
      async evidenceHandoff() {
        return undefined;
      },
      async evidenceReceipts() {
        return [];
      },
      async evidenceComment() {
        return undefined;
      },
    },
    service: {
      async acceptCheckProposal(
        site,
        issueId,
        instrumentIssueId,
        revision,
        proposalHash,
        checkStability,
        authorize,
        verify,
      ) {
        onRead?.();
        await verify?.(snapshot);
        await authorize(issueId);
        await authorize(instrumentIssueId);
        await onSave?.(authorize);
        calls.push({
          name: "accept-check",
          site,
          issueId,
          value: { instrumentIssueId, revision, proposalHash, checkStability },
        });
        return {
          report: lookBack(sampleLab(), SAMPLE_FAILURE),
          revision: snapshot.revision,
        };
      },
      async snapshot(site) {
        calls.push({ name: "snapshot", site });
        onRead?.();
        return snapshot;
      },
      async panel(site, issueId, access) {
        assert(access?.issues.has(issueId));
        calls.push({ name: "panel", site, issueId });
        return {
          ...snapshot,
          report: failurePanel ? lookBack(sampleLab(), SAMPLE_FAILURE) : null,
          reports: null,
          lots: [],
          evidence: STORED_EVIDENCE,
        };
      },
      async storedInput(site, issueId, hash, receipt, access) {
        assert(access?.issues.has(issueId));
        calls.push({
          name: "stored-input",
          site,
          issueId,
          value: { hash, receipt },
        });
        return { headline: "Remote", evidence: "complete evidence" };
      },
      async storedComputed(site, issueId, hash, access) {
        assert(access?.issues.has(issueId));
        calls.push({ name: "stored-computed", site, issueId, value: { hash } });
        return "complete computed evidence";
      },
      async saveRecord(site, revision, value, authorize, verifySnapshot) {
        await onSave?.(authorize);
        await verifySnapshot?.(snapshot);
        calls.push({ name: "save-record", site, value: { revision, value } });
        return snapshot;
      },
      async saveMeasurements(site, revision, value, verifySnapshot) {
        await verifySnapshot?.(snapshot);
        calls.push({
          name: "save-measurements",
          site,
          value: { revision, value },
        });
        return snapshot;
      },
    },
    appContext: () => ({}),
    containment: {
      async snapshot(site, issueId, actor, revision, access) {
        if (access) accessSeen.push("snapshot");
        calls.push({ name: "containment-snapshot", site, issueId, value: { actor, revision } });
        return {
          holds: noticeId
            ? [
                {
                  lotId: "2292",
                  held: true,
                  approved: false,
                  maySign: false,
                  noticeIssueId: noticeId,
                },
              ]
            : [],
        };
      },
      async hold(site, source, lotId, hash, actor, authorize, revision, access) {
        if (access) accessSeen.push("hold");
        const lot = records.find(
          (entry) =>
            entry.record.kind === "lot" && entry.record.data.id === lotId,
        )!;
        await authorize!(lot.issueId!, "transition");
        calls.push({
          name: "hold",
          site,
          value: { source, lotId, hash, actor, revision },
        });
        return { lotId, held: true, approved: false, maySign: false };
      },
      async sign(site, source, lotId, hash, actor, _authorize, revision, access) {
        if (access) accessSeen.push("sign");
        calls.push({
          name: "sign",
          site,
          value: { source, lotId, hash, actor, revision },
        });
        return { lotId, held: true, approved: true, maySign: false };
      },
      async draftNotice(site, source, lotId, hash, actor, authorize, revision, access) {
        if (access) accessSeen.push("draftNotice");
        const lot = records.find(
          (entry) =>
            entry.record.kind === "lot" && entry.record.data.id === lotId,
        )!;
        await authorize!(lot.issueId!, "link");
        await authorize!("99998", "edit");
        calls.push({
          name: "draft",
          site,
          value: { source, lotId, hash, actor, revision },
        });
        return {
          lotId,
          held: false,
          approved: false,
          maySign: false,
          noticeIssueId: "99998",
          noticeIssueKey: "LAB-99",
        };
      },
      async recoverNotice(site, source, lotId, revision, authorize, access) {
        if (access) accessSeen.push("recoverNotice");
        const lot = records.find(
          (entry) => entry.record.kind === "lot" && entry.record.data.id === lotId,
        )!;
        await authorize(lot.issueId!, "link");
        await authorize("99998", "edit");
        await authorize("99998", "link");
        calls.push({ name: "recover", site, value: { source, lotId, revision } });
        return { lotId };
      },
      async clearStaleHold(site, lotIssueId, source, actor, authorize, access, revision) {
        if (access) accessSeen.push("clearStaleHold");
        await authorize(lotIssueId, "edit");
        calls.push({ name: "clear-stale-hold", site, issueId: lotIssueId, value: { source, actor, revision } });
        return { lotId: "2292", held: false };
      },
      async proposeOnset(site, source, issueKey, actor, revision, access, rationale, restore, fingerprint) {
        assert(access);
        accessSeen.push("proposeOnset");
        calls.push({ name: "propose-onset", site, value: { source, issueKey, actor, revision, rationale, restore, fingerprint } });
        return {};
      },
      async approveOnset(site, source, generation, actor, authorize, revision, access) {
        assert(access && authorize);
        accessSeen.push("approveOnset");
        calls.push({ name: "approve-onset", site, value: { source, generation, actor, revision } });
        return {};
      },
    },
    prepareStorage: async () => {
      prepareStorageCalls++;
      if (prepareStorageError) throw prepareStorageError;
    },
  });
  return {
    calls,
    accessSeen,
    setPrepareStorageError: (error: Error | undefined) => {
      prepareStorageError = error;
    },
    prepareStorageCalls: () => prepareStorageCalls,
    setActor: (value: string | undefined) => {
      actor = value;
    },
    setConfigured: (value: boolean) => {
      configured = value;
    },
    denyPermission: (value: string | undefined) => {
      deniedPermission = value;
    },
    showFailedPanel: (value?: string) => {
      failurePanel = true;
      noticeId = value;
    },
    records,
    snapshot,
    failure,
    browse: (allowed: boolean) => {
      canBrowse = allowed;
    },
    edit: (allowed: boolean) => {
      canEdit = allowed;
    },
    create: (allowed: boolean) => {
      canCreate = allowed;
    },
    itemEdit: (allowed: boolean) => {
      itemEdit = allowed;
    },
    hide: (issueId: string | undefined) => {
      hiddenIssue = issueId;
    },
    issueStatus: (issueId: string, status: 403 | 404) => {
      issueStatuses.set(issueId, status);
    },
    move: (issueId: string) => {
      movedIssue = issueId;
    },
    onRead: (operation: () => void) => {
      onRead = operation;
    },
    onSave: (
      operation: (
        authorize?: (issueId: string) => Promise<void>,
      ) => Promise<void>,
    ) => {
      onSave = operation;
    },
    invoke: (
      functionKey: string,
      payload: unknown = {},
      extension: Record<string, unknown> = {
        project: { id: SETTINGS.projectId },
        issue: { id: failure.issueId },
      },
      runtime: Record<string, unknown> = {},
    ) =>
      resolver(
        {
          call: { functionKey, payload },
          context: {
            cloudId: "site-a",
            extension,
            accountId: "forged-context",
          },
        },
        { principal: actor ? { accountId: actor } : undefined, ...runtime },
      ),
  };
}

test("native Lab results match for two authorized readers and Browse denial returns no evidence", async () => {
  const app = fixture();
  app.showFailedPanel();
  const hash = "a".repeat(64);
  const revision = app.snapshot.revision;
  for (const [name, payload] of [
    ["labSnapshot", {}],
    ["panelSnapshot", {}],
    ["storedEvidence", { hash }],
    ["storedEvidence", { hash, receipt: "b".repeat(64) }],
    ["saveRecord", { revision, record: app.failure.record }],
    ["saveMeasurements", { revision, rows: sampleLab().measurements }],
    ["holdLot", { lotId: "2292", hash, revision }],
    ["signRelease", { lotId: "2292", hash, revision }],
    ["draftNotice", { lotId: "2292", hash, revision }],
    ["recoverNotice", { lotId: "2292", revision }],
    ["whatIf", { revision, error: 60 }],
    ["onsetCandidates", {}],
    [
      "acceptCheckProposal",
      {
        instrumentIssueId: app.records.find(
          (entry) => entry.record.kind === "instrument",
        )!.issueId,
        revision,
        proposalHash: hash,
      },
    ],
  ] as const) {
    app.setActor("ordinary-reader");
    const response = (await app.invoke(name, payload)) as {
      ok: boolean;
    };
    assert.equal(response.ok, true, name);
    assert.deepEqual(Object.keys(response).sort(), ["ok", "value"], name);

    app.setActor("second-reader");
    assert.deepEqual(await app.invoke(name, payload), response, name);

    app.setActor("unprivileged-reader");
    assert.deepEqual(await app.invoke(name, payload), ACCESS_DENIED, name);
  }
});

test("every containment resolver forwards the caller access check", async () => {
  const app = fixture();
  app.showFailedPanel();
  const hash = "a".repeat(64);
  const revision = app.snapshot.revision;
  app.setActor("ordinary-reader");
  for (const [name, payload] of [
    ["panelSnapshot", {}],
    ["holdLot", { lotId: "2292", hash, revision }],
    ["signRelease", { lotId: "2292", hash, revision }],
    ["draftNotice", { lotId: "2292", hash, revision }],
    ["recoverNotice", { lotId: "2292", revision }],
  ] as const)
    assert.equal(((await app.invoke(name, payload)) as { ok: boolean }).ok, true, name);
  assert.deepEqual(
    [...new Set(app.accessSeen)].sort(),
    ["draftNotice", "hold", "recoverNotice", "sign", "snapshot"],
  );

  // The lot panel's own route forwards the same caller access check.
  app.accessSeen.length = 0;
  const lot = app.records.find((entry) => entry.record.kind === "lot" && entry.record.data.id === "2292")!;
  const lotPanel = { project: { id: SETTINGS.projectId }, issue: { id: lot.issueId } };
  const calibrationIssueId = app.failure.issueId;
  for (const [name, payload] of [
    ["holdLot", { lotId: "2292", calibrationIssueId, hash, revision }],
    ["signRelease", { lotId: "2292", calibrationIssueId, hash, revision }],
    ["clearStaleHold", { calibrationIssueId, revision }],
  ] as const) {
    const reply = (await app.invoke(name, payload, lotPanel)) as { ok: boolean; error?: string };
    assert.equal(reply.ok, true, `${name}: ${reply.error}`);
  }
  assert.deepEqual(app.accessSeen, ["hold", "sign", "clearStaleHold"]);
});

test("lab resolver uses runtime site/project/issue context and reads every mapped item as the user", async () => {
  const app = fixture();
  const response = (await app.invoke("panelSnapshot", {
    site: "site-b",
    projectId: "99999",
    issueId: "99999",
  })) as { ok: boolean };
  assert.equal(response.ok, true);
  assert.deepEqual(app.calls.find(({ name }) => name === "panel"), {
    name: "panel",
    site: "site-a",
    issueId: app.failure.issueId,
  });
  assert.equal(
    app.calls.filter((call) => call.name === "user-issue").length,
    app.records.length,
  );
  assert(
    app.calls
      .filter((call) => call.site)
      .every((call) => call.site === "site-a"),
  );
});

test("containment refuses reserved and malformed principals before reading or signing", async () => {
  const app = fixture();
  app.showFailedPanel();
  const payload = {
    lotId: "2292",
    hash: "a".repeat(64),
    revision: app.snapshot.revision,
    accountId: "ordinary-reader",
  };
  for (const actor of INVALID_ACTORS) {
    app.setActor(actor);
    for (const name of ["holdLot", "signRelease"])
      assert.deepEqual(await app.invoke(name, payload), ACCESS_DENIED, actor);
  }
  assert.deepEqual(app.calls, []);
});

test("the Lab page reports setup instead of missing evidence before settings are saved", async () => {
  const app = fixture();
  app.setConfigured(false);
  assert.deepEqual(await app.invoke("labSnapshot"), {
    ok: false,
    error:
      "Containment is not set up yet. A Jira admin can finish setup in Apps > Manage apps > Containment > Configure.",
  });
  assert.equal(app.calls.some((call) => call.name === "BROWSE_PROJECTS"), false);
  assert.equal(app.calls.some((call) => call.name === "records"), false);
});

test("the Lab prepareStorage handler advances storage and forwards the cooldown reply", async () => {
  const app = fixture();
  const message =
    "Preparing lab storage for first use: 8 of 22 steps are ready. Retry continues setup.";
  app.setPrepareStorageError(new StoragePendingError(message, 4));
  assert.deepEqual(await app.invoke("prepareStorage"), {
    ok: false,
    pending: "storage",
    retryAfterSeconds: 4,
    error: message,
  });
  assert.equal(app.prepareStorageCalls(), 1);
  app.setPrepareStorageError(undefined);
  assert.deepEqual(await app.invoke("prepareStorage"), { ok: true, value: {} });
  assert.equal(app.prepareStorageCalls(), 2);
  for (const actor of INVALID_ACTORS) {
    app.setActor(actor);
    assert.deepEqual(await app.invoke("prepareStorage"), ACCESS_DENIED, actor);
  }
  assert.equal(app.prepareStorageCalls(), 2);
  app.setActor("person-a");
  assert.deepEqual(
    await app.invoke("prepareStorage", {}, {}, {
      installContext: "ari:cloud:jira::site/site-b",
    }),
    {
      ok: false,
      error:
        "The Jira installation context could not be verified. Reload the page and retry.",
    },
  );
  assert.equal(app.prepareStorageCalls(), 2);
});

test("every lab evidence resolver stops at project denial for an authenticated reader", async () => {
  const refusal = { ok: false, error: "The requested evidence is unavailable." };
  for (const name of [
    "labSnapshot", "panelSnapshot", "storedEvidence", "saveRecord",
    "saveMeasurements", "holdLot", "draftNotice", "recoverNotice", "signRelease", "whatIf",
    "onsetCandidates", "acceptCheckProposal",
  ]) {
    const app = fixture();
    app.setActor("second-reader");
    app.browse(false);
    assert.deepEqual(await app.invoke(name, {}), refusal, name);
    assert(!app.calls.some((call) => call.name === "user-issue" || call.name.endsWith("records")), name);
    app.setActor(undefined);
    app.browse(true);
    assert.deepEqual(await app.invoke(name, {}), refusal, name);
  }
});

test("panel and stored evidence refuse a hidden calibration like a readable unmapped issue", async () => {
  const app = fixture();
  app.hide(app.failure.issueId!);
  const refusal = { ok: false, error: "The requested evidence is unavailable." };
  for (const [name, payload] of [
    ["panelSnapshot", {}],
    ["storedEvidence", { hash: "b".repeat(64) }],
  ] as const) {
    assert.deepEqual(await app.invoke(name, payload), refusal);
    assert.deepEqual(await app.invoke(name, payload, { issue: { id: "99111" } }), refusal);
  }
  assert(!app.calls.some((call) => call.name === "panel" || call.name.startsWith("stored-")));
});

test("panel and stored evidence conceal Jira 403 and 404 for mapped and unknown issues", async () => {
  for (const status of [403, 404] as const) {
    for (const mapped of [true, false]) {
      for (const [name, payload] of [
        ["panelSnapshot", {}],
        ["storedEvidence", { hash: "b".repeat(64) }],
      ] as const) {
        const app = fixture();
        const issueId = mapped ? app.failure.issueId! : "99111";
        app.issueStatus(issueId, status);
        assert.deepEqual(
          await app.invoke(name, payload, { issue: { id: issueId } }),
          ACCESS_DENIED,
        );
        assert(
          app.calls.some(
            (call) => call.name === "user-issue" && call.issueId === issueId,
          ),
        );
        assert(
          app.calls.some(
            (call) =>
              call.name === "jira-response" &&
              call.issueId === issueId &&
              call.value === status,
          ),
        );
        assert(
          !app.calls.some(
            (call) => call.name === "panel" || call.name.startsWith("stored-"),
          ),
        );
      }
    }
  }
});

test("panelSnapshot forwards the stored evidence projection returned by its service", async () => {
  const app = fixture();
  const extension = { issue: { id: app.failure.issueId } };
  for (const failed of [false, true]) {
    if (failed) app.showFailedPanel();
    const response = (await app.invoke("panelSnapshot", {}, extension)) as {
      value: { evidence?: unknown; report?: unknown };
    };
    assert.equal(response.value.report === null, !failed);
    assert.deepEqual(response.value.evidence, STORED_EVIDENCE);
  }
});

test("panelSnapshot forwards the displayed revision to containment", async () => {
  const app = fixture();
  app.showFailedPanel();
  assert.equal(((await app.invoke("panelSnapshot")) as { ok: boolean }).ok, true);
  assert.deepEqual(app.calls.find(({ name }) => name === "containment-snapshot"), {
    name: "containment-snapshot",
    site: "site-a",
    issueId: app.failure.issueId,
    value: { actor: "person-a", revision: app.snapshot.revision },
  });
});

test("storedEvidence returns one complete input for the verified panel item only", async () => {
  const app = fixture();
  const extension = { issue: { id: app.failure.issueId } };
  const request = { hash: "b".repeat(64), receipt: "c".repeat(64) };
  assert.deepEqual(
    await app.invoke(
      "storedEvidence",
      { ...request, issueId: "99999" },
      extension,
    ),
    {
      ok: true,
      value: { headline: "Remote", evidence: "complete evidence" },
    },
  );
  assert.deepEqual(app.calls.at(-1), {
    name: "stored-input",
    site: "site-a",
    issueId: app.failure.issueId,
    value: request,
  });
  assert.ok(
    app.calls.some(
      (call) =>
        call.name === "user-issue" && call.issueId === app.failure.issueId,
    ),
  );
  assert.ok(app.calls.some((call) => call.name === "BROWSE_PROJECTS"));
  assert.deepEqual(
    await app.invoke(
      "storedEvidence",
      { hash: request.hash, issueId: "99999" },
      extension,
    ),
    { ok: true, value: { computed: "complete computed evidence" } },
  );
  assert.deepEqual(app.calls.at(-1), {
    name: "stored-computed",
    site: "site-a",
    issueId: app.failure.issueId,
    value: { hash: request.hash },
  });
  for (const payload of [
    {},
    { ...request, receipt: null },
    { ...request, hash: "B".repeat(64) },
    { ...request, receipt: "c".repeat(63) },
    { ...request, receipt: 1 },
  ])
    assert.deepEqual(await app.invoke("storedEvidence", payload, extension), {
      ok: false,
      error: "Choose stored evidence from the current panel.",
    });
  for (const reason of ["browse", "hidden", "moved"] as const) {
    const other = fixture();
    if (reason === "browse") other.browse(false);
    if (reason === "hidden") other.hide(other.failure.issueId!);
    if (reason === "moved") other.move(other.failure.issueId!);
    for (const payload of [request, { hash: request.hash }])
      assert.equal(
        (
          (await other.invoke("storedEvidence", payload, {
            issue: { id: other.failure.issueId },
          })) as { ok: boolean }
        ).ok,
        false,
      );
    assert.equal(
      other.calls.filter((call) => call.name.startsWith("stored-")).length,
      0,
    );
  }
  for (const context of [{}, { project: { id: SETTINGS.projectId } }])
    for (const payload of [request, { hash: request.hash }])
      assert.equal(
        (
          (await app.invoke("storedEvidence", payload, context)) as {
            ok: boolean;
          }
        ).ok,
        false,
      );
  assert.equal(
    app.calls.filter((call) => call.name.startsWith("stored-")).length,
    2,
  );
});

test("wrong or missing trusted project/issue context is rejected before computation", async () => {
  const app = fixture();
  for (const extension of [
    {},
    { project: { id: "99999" } },
    { project: { id: SETTINGS.projectId } },
  ]) {
    const result = (await app.invoke(
      "panelSnapshot",
      { projectId: SETTINGS.projectId, issueId: app.failure.issueId },
      extension,
    )) as { ok: boolean };
    assert.equal(result.ok, false);
  }
  assert.equal(app.calls.filter((call) => call.name === "panel").length, 0);
});

test("panel accepts an issue-only resolver context and derives the project from the user's Jira read", async () => {
  const app = fixture();
  const result = (await app.invoke(
    "panelSnapshot",
    { projectId: "99999", issueId: "99999" },
    { issue: { id: app.failure.issueId } },
  )) as { ok: boolean };
  assert.equal(result.ok, true);
  assert.deepEqual(app.calls.find(({ name }) => name === "panel"), {
    name: "panel",
    site: "site-a",
    issueId: app.failure.issueId,
  });
  assert.equal(
    app.calls.filter((call) => call.name === "user-issue").length,
    app.records.length,
  );
});

test("issue-only panel context still denies a hidden or moved current item and mismatched project context", async () => {
  for (const reason of ["hidden", "moved", "mismatch"] as const) {
    const app = fixture();
    if (reason === "hidden") app.hide(app.failure.issueId!);
    if (reason === "moved") app.move(app.failure.issueId!);
    const extension = {
      issue: { id: app.failure.issueId },
      ...(reason === "mismatch" ? { project: { id: "99999" } } : {}),
    };
    assert.equal(
      ((await app.invoke("panelSnapshot", {}, extension)) as { ok: boolean })
        .ok,
      false,
    );
    assert.equal(app.calls.filter((call) => call.name === "panel").length, 0);
  }
  const app = fixture();
  assert.equal(
    (
      (await app.invoke(
        "labSnapshot",
        { projectId: SETTINGS.projectId },
        { issue: { id: app.failure.issueId } },
      )) as { ok: boolean }
    ).ok,
    false,
  );
  assert.equal(app.calls.filter((call) => call.name === "snapshot").length, 0);
});

test("project browse and item security are checked afresh before any notebook is returned", async () => {
  const app = fixture();
  assert.equal(((await app.invoke("labSnapshot")) as { ok: boolean }).ok, true);
  app.browse(false);
  assert.deepEqual(await app.invoke("labSnapshot"), ACCESS_DENIED);
  app.browse(true);
  app.hide(app.records[0].issueId!);
  assert.deepEqual(await app.invoke("labSnapshot"), ACCESS_DENIED);
  assert.equal(app.calls.filter((call) => call.name === "snapshot").length, 1);
});

test("an issue moved out of the selected project blocks the entire notebook", async () => {
  const app = fixture();
  app.move(app.records[0].issueId!);
  assert.deepEqual(await app.invoke("labSnapshot"), ACCESS_DENIED);
  assert.equal(app.calls.filter((call) => call.name === "snapshot").length, 0);
});

test("records added after the initial access checks are authorised before returning the snapshot", async () => {
  const app = fixture();
  const added = { ...app.records[0], issueId: "99998" };
  app.hide(added.issueId);
  app.onRead(() => {
    app.snapshot.records = [...app.records, added];
  });
  assert.deepEqual(await app.invoke("labSnapshot"), ACCESS_DENIED);
  assert(
    app.calls.some(
      (call) => call.name === "user-issue" && call.issueId === added.issueId,
    ),
  );
});

test("settings changed during a read cannot return another project's lab", async () => {
  const app = fixture();
  app.onRead(() => {
    app.snapshot.settings = { ...SETTINGS, projectId: "99999" };
  });
  assert.deepEqual(await app.invoke("labSnapshot"), ACCESS_DENIED);
});

test("record saves recheck project and target-item edit permission and require a revision", async () => {
  const app = fixture();
  const record = app.failure.record;
  const input = { revision: app.snapshot.revision, record };
  assert.equal(
    ((await app.invoke("saveRecord", input)) as { ok: boolean }).ok,
    true,
  );
  assert(
    app.calls.some(
      (call) =>
        call.name === "EDIT_ISSUES" && call.issueId === app.failure.issueId,
    ),
  );
  app.edit(false);
  assert.deepEqual(await app.invoke("saveRecord", input), {
    ok: false,
    error: FIXED_UNEXPECTED,
  });
  app.edit(true);
  app.itemEdit(false);
  assert.deepEqual(await app.invoke("saveRecord", input), {
    ok: false,
    error: FIXED_UNEXPECTED,
  });
  app.itemEdit(true);
  assert.equal(
    ((await app.invoke("saveRecord", { record })) as { ok: boolean }).ok,
    false,
  );
  assert.equal(
    app.calls.filter((call) => call.name === "save-record").length,
    1,
  );
});

test("CSV batches require edit permission on every mapped lot and cannot invoke admin reset", async () => {
  const app = fixture();
  const rows = sampleLab().measurements;
  assert.equal(
    (
      (await app.invoke("saveMeasurements", {
        revision: app.snapshot.revision,
        rows,
      })) as { ok: boolean }
    ).ok,
    true,
  );
  const lots = app.records.filter((entry) => entry.record.kind === "lot");
  assert.deepEqual(
    app.calls
      .filter((call) => call.name === "EDIT_ISSUES" && call.issueId)
      .map((call) => call.issueId)
      .sort(),
    lots.map((entry) => entry.issueId).sort(),
  );
  app.itemEdit(false);
  assert.deepEqual(
    await app.invoke("saveMeasurements", {
      revision: app.snapshot.revision,
      rows,
    }),
    { ok: false, error: FIXED_UNEXPECTED },
  );
  assert.equal(
    app.calls.filter((call) => call.name === "save-measurements").length,
    1,
  );
  await assert.rejects(app.invoke("resetSample", { confirmation: "RESET" }));
});

test("guard-band repair uses the existing record save authorization on its mapped lot", async () => {
  const app = fixture();
  const lot = app.records.find((entry) => entry.record.kind === "lot")!;
  const input = { revision: app.snapshot.revision, record: lot.record };
  const project = { project: { id: SETTINGS.projectId } };
  assert.equal(((await app.invoke("saveRecord", input, project)) as { ok: boolean }).ok, true);
  assert.ok(app.calls.some((call) => call.name === "EDIT_ISSUES" && call.issueId === lot.issueId));
  app.itemEdit(false);
  assert.match(((await app.invoke("saveRecord", input, project)) as { error: string }).error, /Containment stopped on an unexpected reply from Jira or storage/);
});

test("new fallback failure mirrors require the invoking user's create permission", async () => {
  const app = fixture("forge-storage");
  const entry = app.records.find(
    (item) =>
      item.record.kind === "calibration" && item.record.data.result === "pass",
  )!;
  entry.issueId = undefined;
  const record = structuredClone(entry.record);
  if (record.kind !== "calibration")
    throw new Error("fixture calibration missing");
  record.data.result = "fail";
  app.create(false);
  assert.deepEqual(
    await app.invoke("saveRecord", { revision: app.snapshot.revision, record }),
    { ok: false, error: FIXED_UNEXPECTED },
  );
  assert.equal(
    app.calls.filter((call) => call.name === "save-record").length,
    0,
  );
  app.create(true);
  assert.equal(
    (
      (await app.invoke("saveRecord", {
        revision: app.snapshot.revision,
        record,
      })) as { ok: boolean }
    ).ok,
    true,
  );
});

test("newly mapped items are checked for issue security before a save response is returned", async () => {
  const app = fixture();
  app.hide("99998");
  app.onSave(async () => {
    app.snapshot.records = [
      ...app.records,
      { ...app.records[0], issueId: "99998" },
    ];
  });
  assert.deepEqual(
    await app.invoke("saveRecord", {
      revision: app.snapshot.revision,
      record: app.failure.record,
    }),
    ACCESS_DENIED,
  );
});

test("mirror recovery checks target visibility and edit permission before its writer runs", async () => {
  for (const hidden of [true, false]) {
    const app = fixture("forge-storage");
    const entry = app.records.find(
      (item) =>
        item.record.kind === "calibration" &&
        item.record.data.result === "pass",
    )!;
    entry.issueId = undefined;
    const record = structuredClone(entry.record);
    if (record.kind !== "calibration")
      throw new Error("fixture calibration missing");
    record.data.result = "fail";
    if (hidden) app.hide("99998");
    else app.itemEdit(false);
    app.onSave(async (authorize) => {
      assert(authorize);
      await authorize("99998");
    });
    assert.deepEqual(
      await app.invoke("saveRecord", {
        revision: app.snapshot.revision,
        record,
      }),
      hidden ? ACCESS_DENIED : { ok: false, error: FIXED_UNEXPECTED },
    );
    assert.equal(
      app.calls.filter((call) => call.name === "save-record").length,
      0,
    );
  }
});

test("Jira permission checks scope the current user to project and optional item", async () => {
  const paths: string[] = [];
  let allowed = true;
  const jira = new Jira(async (path) => {
    paths.push(path);
    const permission = new URL(
      path,
      "https://fictional.invalid",
    ).searchParams.get("permissions")!;
    return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          permissions: { [permission]: { havePermission: allowed } },
        }),
    };
  });
  await jira.requirePermission("10000", "BROWSE_PROJECTS");
  await jira.requirePermission("10000", "EDIT_ISSUES", "20000");
  assert.equal(
    new URL(paths[0], "https://fictional.invalid").searchParams.get(
      "projectId",
    ),
    "10000",
  );
  assert.equal(
    new URL(paths[1], "https://fictional.invalid").searchParams.get("issueId"),
    "20000",
  );
  allowed = false;
  await assert.rejects(
    jira.requirePermission("10000", "EDIT_ISSUES", "20000"),
    /Edit work items/,
  );
});

test("containment uses the trusted source, site and invoking actor rather than forged payload", async () => {
  const app = fixture();
  const input = {
    lotId: "2292",
    hash: "a".repeat(64),
    actor: "forged",
    accountId: "forged",
    site: "site-b",
    issueId: "99999",
    revision: app.snapshot.revision,
  };
  assert.equal(
    ((await app.invoke("holdLot", input)) as { ok: boolean }).ok,
    true,
  );
  assert.deepEqual(
    app.calls.find((call) => call.name === "hold"),
    {
      name: "hold",
      site: "site-a",
      value: {
        source: app.failure.issueId,
        lotId: "2292",
        hash: "a".repeat(64),
        actor: "person-a",
        revision: app.snapshot.revision,
      },
    },
  );
  app.setActor(undefined);
  assert.deepEqual(await app.invoke("signRelease", input), ACCESS_DENIED);
  assert.equal(app.calls.filter((call) => call.name === "sign").length, 0);
});

test("containment denies Create, Link, Transition and comment permission before the corresponding effect", async () => {
  for (const [action, permission] of [
    ["draftNotice", "CREATE_ISSUES"],
    ["draftNotice", "LINK_ISSUES"],
    ["holdLot", "TRANSITION_ISSUES"],
    ["signRelease", "ADD_COMMENTS"],
  ]) {
    const app = fixture();
    app.denyPermission(permission);
    const result = (await app.invoke(action, {
      lotId: "2292",
      hash: "a".repeat(64),
      revision: app.snapshot.revision,
    })) as { ok: boolean; error: string };
    assert.equal(result.ok, false);
    assert.match(result.error, /Containment stopped on an unexpected reply from Jira or storage/);
    assert.equal(
      app.calls.filter((call) => ["hold", "sign", "draft"].includes(call.name))
        .length,
      0,
    );
  }
});

for (const [action, operation] of [["holdLot", "hold"], ["signRelease", "sign"], ["draftNotice", "draft"]])
  test(`${action} requires and forwards the displayed evidence revision`, async () => {
    const app = fixture();
    const input = { lotId: "2292", hash: "b".repeat(64) };
    const absent = (await app.invoke(action, input)) as {
      ok: boolean;
      error: string;
    };
    assert.equal(absent.ok, false);
    assert.match(absent.error, /revision.*refresh/i);
    assert(!app.calls.some(({ name }) => name === operation));
    const revision = app.snapshot.revision;
    const current = (await app.invoke(action, { ...input, revision })) as {
      ok: boolean;
    };
    assert.equal(current.ok, true);
    assert.deepEqual(app.calls.find(({ name }) => name === operation)?.value, {
      source: app.failure.issueId,
      actor: "person-a",
      ...input,
      revision,
    });
  });

test("containment rejects hidden new notices and source context substitutions", async () => {
  const app = fixture();
  app.hide("99998");
  assert.deepEqual(
    await app.invoke("draftNotice", {
      lotId: "2292",
      hash: "a".repeat(64),
      revision: app.snapshot.revision,
    }),
    ACCESS_DENIED,
  );
  assert.equal(app.calls.filter((call) => call.name === "draft").length, 0);
  const wrongProject = (await app.invoke(
    "holdLot",
    { lotId: "2292", hash: "b".repeat(64), revision: app.snapshot.revision },
    { project: { id: "99999" }, issue: { id: app.failure.issueId } },
  )) as { ok: boolean; error: string };
  assert.deepEqual(wrongProject, ACCESS_DENIED);
  assert(!app.calls.some(({ name }) => name === "hold"));
});

test("the panel resolver authorizes historical notice recovery with only a lot and current revision", async () => {
  const app = fixture();
  const input = { lotId: "2292", revision: app.snapshot.revision };
  for (const permission of ["EDIT_ISSUES", "LINK_ISSUES"]) {
    app.denyPermission(permission);
    const response = (await app.invoke("recoverNotice", input)) as { error: string };
    assert.match(response.error, /Containment stopped on an unexpected reply from Jira or storage/);
    assert(!app.calls.some(({ name }) => name === "recover"));
  }
  app.denyPermission("CREATE_ISSUES");
  app.hide("99998");
  assert.deepEqual(await app.invoke("recoverNotice", input), ACCESS_DENIED);
  assert(!app.calls.some(({ name }) => name === "recover"));
  app.hide(undefined);
  const response = (await app.invoke("recoverNotice", input)) as { ok: boolean; value: unknown };
  assert.equal(response.ok, true);
  assert.deepEqual(response.value, { lotId: input.lotId });
  assert.deepEqual(app.calls.find(({ name }) => name === "recover")?.value, {
    source: app.failure.issueId,
    ...input,
  });
});

test("panel checks notice issue security before returning its link", async () => {
  const app = fixture();
  app.showFailedPanel("99998");
  app.hide("99998");
  assert.deepEqual(await app.invoke("panelSnapshot"), ACCESS_DENIED);
});

test("lab and save replies carry the saved-policy look-back of every failure outside the revision", async () => {
  const app = fixture();
  const calibration = app.failure.record.data as Calibration;
  app.snapshot.lab.calibrations.push(calibration);
  const second = app.snapshot.lab.calibrations.find(
    (entry) => entry.id === "CAL-BAL01-MAR",
  )!;
  app.snapshot.failures = [
    { id: second.id, issueId: "29999" },
    ...app.snapshot.failures,
  ];
  const expected = JSON.parse(
    JSON.stringify(
      [second, calibration].map((entry) => ({
        failureId: entry.id,
        report: reportForCalibration(app.snapshot.lab, entry, "step"),
      })),
    ),
  );
  assert.notEqual(expected[0].report.hash, expected[1].report.hash);
  for (const [index, [name, payload]] of (
    [
      ["labSnapshot", {}],
      [
        "saveRecord",
        { revision: app.snapshot.revision, record: app.failure.record },
      ],
      [
        "saveMeasurements",
        { revision: app.snapshot.revision, rows: sampleLab().measurements },
      ],
    ] as const
  ).entries()) {
    const revision = String(index + 1).repeat(64);
    app.snapshot.revision = revision;
    const response = (await app.invoke(name, payload)) as {
      ok: boolean;
      value: LabView;
    };
    assert.equal(response.ok, true, name);
    assert.equal(response.value.revision, revision, name);
    assert.deepEqual(response.value.lookBacks, expected, name);
  }
  app.records[0].ready = false;
  const unready = (await app.invoke("labSnapshot")) as {
    ok: boolean;
    value: LabView;
  };
  assert.equal(unready.ok, true);
  assert.deepEqual(unready.value.lookBacks, []);
});

test("a failure whose look-back cannot be computed still lets the Lab page load", async () => {
  const app = fixture();
  const calibration = {
    ...(app.failure.record.data as Calibration),
    asFoundU: -1,
  };
  app.snapshot.lab.calibrations.push(calibration);
  const response = (await app.invoke("labSnapshot")) as {
    ok: boolean;
    value: LabView;
  };
  assert.equal(response.ok, true);
  assert.equal(response.value.lookBacks.length, 1);
  const [entry] = response.value.lookBacks;
  assert.equal(entry.failureId, SAMPLE_FAILURE_ID);
  assert(!("report" in entry));
  assert.match(entry.error, /invalid/);
});

test("onset resolvers check the caller's access and edit permission, forward the actor and refuse malformed input", async () => {
  const app = fixture();
  app.showFailedPanel();
  const revision = app.snapshot.revision;
  const generation = "11111111-1111-4111-8111-111111111111";
  app.setActor("ordinary-reader");
  assert.equal(((await app.invoke("proposeOnset", {
    revision, rationale: "  An independent check supersedes the event.  ", restore: true,
  })) as { ok: boolean }).ok, true);
  assert.equal(((await app.invoke("approveOnset", { generation, revision })) as { ok: boolean }).ok, true);
  assert.deepEqual(app.accessSeen.filter((name) => name.endsWith("Onset")), ["proposeOnset", "approveOnset"]);
  assert.deepEqual(app.calls.find(({ name }) => name === "propose-onset")?.value, {
    source: app.failure.issueId, issueKey: undefined, actor: "ordinary-reader", revision,
    rationale: "An independent check supersedes the event.", restore: true, fingerprint: undefined,
  });
  assert.deepEqual(app.calls.find(({ name }) => name === "approve-onset")?.value, {
    source: app.failure.issueId, generation, actor: "ordinary-reader", revision,
  });
  const valid = { issueKey: "LAB-77", revision, rationale: "Review the dated event.", fingerprint: "a".repeat(64) };
  assert.deepEqual(await app.invoke("proposeOnset", valid), { ok: true, value: {} });
  assert.deepEqual(app.calls.filter(({ name }) => name === "propose-onset").at(-1)?.value, {
    ...valid, source: app.failure.issueId, actor: "ordinary-reader", restore: undefined,
  });
  for (const [change, error] of [
    [{ issueKey: "not a key" }, "Choose a linked onset ticket from the panel."],
    [{ revision: "short" }, "Reload the Look-back panel before changing the onset."],
    [{ date: "2026-07-14T09:00:00.000Z" }, "Reload the Look-back panel before changing the onset."],
    [{ rationale: undefined }, "Enter a written reason of 1 to 500 characters."],
    [{ rationale: "   " }, "Enter a written reason of 1 to 500 characters."],
    [{ restore: false }, "Choose whether to restore the unpinned assessment from the panel."],
    [{ fingerprint: undefined }, "Refresh the linked event before proposing an onset."],
    [{ fingerprint: "x" }, "Refresh the linked event before proposing an onset."],
  ] as const)
    assert.deepEqual(await app.invoke("proposeOnset", { ...valid, ...change }), { ok: false, error });
  assert.deepEqual(await app.invoke("approveOnset", { generation: "x", revision }), {
    ok: false, error: "Reload the Look-back panel before approving the onset.",
  });
  assert.equal(app.calls.filter(({ name }) => name.endsWith("-onset")).length, 3);
  const denied = fixture();
  denied.showFailedPanel();
  const requests = [
    ["proposeOnset", { ...valid, revision: denied.snapshot.revision }],
    ["approveOnset", { generation, revision: denied.snapshot.revision }],
  ] as const;
  denied.itemEdit(false);
  for (const [name, payload] of requests)
    assert.deepEqual(await denied.invoke(name, payload), { ok: false, error: FIXED_UNEXPECTED });
  assert.deepEqual(
    denied.calls.filter(({ name }) => name === "EDIT_ISSUES").map(({ issueId }) => issueId),
    [denied.failure.issueId, denied.failure.issueId],
  );
  assert(!denied.calls.some(({ name }) => name.endsWith("-onset")));

  // Without project access, both valid requests receive the same neutral refusal.
  denied.itemEdit(true);
  denied.browse(false);
  for (const [name, payload] of requests)
    assert.deepEqual(await denied.invoke(name, payload), {
      ok: false,
      error: "The requested evidence is unavailable.",
    });
  assert(!denied.calls.some(({ name }) => name.endsWith("-onset")));
});
test("preview and context refuse a caller who cannot read the ticket behind a saved onset", async () => {
  for (const name of ["whatIf", "onsetCandidates"]) {
    const app = fixture();
    const payload = name === "whatIf" ? { revision: app.snapshot.revision } : {};
    const ticket = "40001"; // an unmapped context ticket
    app.snapshot.lab.calibrations = app.snapshot.lab.calibrations.map((entry, index) =>
      index === 0
        ? ({
            ...entry,
            savedOnset: {
              date: "2026-07-14T09:00:00.000Z",
              issueId: ticket,
              issueKey: "LAB-77",
              proposedBy: "fictional-proposer",
              approvedBy: "fictional-approver",
            },
          } as Calibration)
        : entry,
    );
    assert.equal(((await app.invoke(name, payload)) as { ok: boolean }).ok, true, name);
    assert(app.calls.some((call) => call.name === "user-issue" && call.issueId === ticket));
    app.hide(ticket);
    assert.deepEqual(await app.invoke(name, payload), ACCESS_DENIED, name);
  }
});
test("every lab read and save refuses a caller who cannot read the ticket behind a saved onset", async () => {
  const ticket = "40001";
  const cases: [string, (app: ReturnType<typeof fixture>) => unknown][] = [
    ["labSnapshot", () => ({})],
    ["panelSnapshot", () => ({})],
    ["saveRecord", (app) => ({ revision: app.snapshot.revision, record: app.failure.record })],
    ["saveMeasurements", (app) => ({ revision: app.snapshot.revision, rows: sampleLab().measurements })],
    [
      "acceptCheckProposal",
      (app) => ({
        issueId: app.failure.issueId,
        instrumentIssueId: app.records.find((entry) => entry.record.kind === "instrument")!.issueId,
        revision: app.snapshot.revision,
        proposalHash: "a".repeat(64),
      }),
    ],
  ];
  for (const [name, payloadOf] of cases) {
    const app = fixture();
    if (name === "panelSnapshot" || name === "acceptCheckProposal") app.showFailedPanel();
    app.snapshot.lab.calibrations = app.snapshot.lab.calibrations.map((entry, index) =>
      index === 0
        ? ({
            ...entry,
            savedOnset: {
              date: "2026-07-14T09:00:00.000Z",
              issueId: ticket,
              issueKey: "LAB-77",
              proposedBy: "fictional-proposer",
              approvedBy: "fictional-approver",
            },
          } as Calibration)
        : entry,
    );
    const payload = payloadOf(app);
    assert.equal(((await app.invoke(name, payload)) as { ok: boolean }).ok, true, name);
    app.hide(ticket);
    assert.deepEqual(await app.invoke(name, payload), ACCESS_DENIED, name);
  }
});

test("onset changes require a current revision and only the keys of their own action", async () => {
  const app = fixture();
  app.showFailedPanel();
  const revision = app.snapshot.revision;
  const generation = "11111111-1111-4111-8111-111111111111";
  const proposal = { issueKey: "LAB-77", rationale: "Review the dated event.", fingerprint: "a".repeat(64) };
  for (const [name, payload] of [
    ["proposeOnset", proposal],
    ["approveOnset", { generation }],
    ["proposeOnset", { ...proposal, revision, generation }],
    ["approveOnset", { generation, revision, issueKey: proposal.issueKey }],
  ] as const)
    assert.deepEqual(await app.invoke(name, payload), {
      ok: false, error: "Reload the Look-back panel before changing the onset.",
    });
  assert(!app.calls.some(({ name }) => name.endsWith("-onset")));
});
