import assert from "node:assert/strict";
import { test } from "node:test";
import { createIssueUpdated } from "../src/index.ts";
import { StoragePendingError } from "../src/database.ts";
import type { SiteSettings } from "../src/records.ts";

const SETTINGS: SiteSettings = {
  projectId: "10000",
  issueTypeId: "10001",
  linkTypeId: "10002",
  policy: "step",
  writeBack: "system",
  recordsMode: "jira",
  releaseStatus: "Done",
};

// Assumed payload shape of avi:jira:updated:issue: the Forge events reference
// documents `changelog`, `selfGenerated` and the status `toString`; the item
// field names (`field`, `fieldId`) are only confirmed on a live site.
function statusEvent(
  to: string,
  extra: Record<string, unknown> = {},
  project = "10000",
) {
  return {
    issue: { id: "20001", fields: { project: { id: project } } },
    changelog: {
      id: "777",
      items: [
        {
          field: "status",
          fieldId: "status",
          from: "10001",
          fromString: "Held",
          to: "10002",
          toString: to,
        },
      ],
    },
    ...extra,
  };
}

function fixture(settings: SiteSettings | undefined) {
  const calls: unknown[][] = [];
  const pauses: number[] = [];
  let failures = 0;
  let storagePending = 0;
  let candidate = true;
  const labPath = (key: string) => `/lab/${key}`;
  const pendingGuards = new Map<string, { id?: string; from: string }>();
  const containment = {
    async queueReleaseGuard(
      site: string,
      issueId: string,
      change: { id?: string; from: string },
    ) {
      calls.push(["queue", site, issueId, change]);
      if (candidate) pendingGuards.set(issueId, change);
      return candidate;
    },
    async revertRelease(
      site: string,
      issueId: string,
      change: { id?: string; from: string },
      path: typeof labPath,
    ) {
      if (storagePending > 0) {
        storagePending -= 1;
        throw new StoragePendingError("Preparing storage.");
      }
      calls.push(["guard", site, issueId, change, path === labPath]);
      if (failures > 0) {
        failures--;
        throw new Error("Lab setup or another operation is running.");
      }
      pendingGuards.delete(issueId);
    },
  };
  const issueUpdated = createIssueUpdated({
    appContext: () => ({}),
    releaseIntake: {
      async getSettings(site) {
        calls.push(["settings", site]);
        return settings;
      },
    },
    async prepareStorage() {
      calls.push(["prepare-storage"]);
      if (storagePending > 0) throw new StoragePendingError("Preparing storage.");
    },
    service: {
      async run(site, issueId, _verify, background) {
        calls.push(["run", site, issueId]);
        assert.equal(background, true);
        return undefined;
      },
    },
    containment,
    labPath,
    async pause(ms) {
      pauses.push(ms);
    },
  });
  return {
    run: (event: unknown) => issueUpdated(event, { cloudId: "site-a" }),
    async reconcile() {
      for (const [issueId, change] of pendingGuards)
        await containment.revertRelease("site-a", issueId, change, labPath);
    },
    pendingGuards,
    calls,
    pauses,
    fail(count: number) {
      failures = count;
    },
    notLab() {
      candidate = false;
    },
    upgradingStorage(steps = 1) {
      storagePending = steps;
    },
  };
}

const guards = (calls: unknown[][]) =>
  calls.filter((call) => call[0] === "guard");

test("a status change into the release status runs the guard, then the look-back", async () => {
  const f = fixture(SETTINGS);
  await f.run(statusEvent("done"));
  assert.deepEqual(f.calls, [
    ["settings", "site-a"],
    ["queue", "site-a", "20001", { id: "777", from: "10001" }],
    ["guard", "site-a", "20001", { id: "777", from: "10001" }, true],
    ["run", "site-a", "20001"],
  ]);
});

test("the guard reads a changelog given as a bare list or without an id", async () => {
  const item = statusEvent("Done").changelog.items[0];
  const f = fixture(SETTINGS);
  await f.run({ issue: { id: "20001" }, changelog: [item] });
  await f.run({ issue: { id: "20001" }, changelog: { items: [item] } });
  assert.deepEqual(
    guards(f.calls).map((call) => call[3]),
    [{ from: "10001" }, { from: "10001" }],
  );
});

test("a release is queued before the storage step that makes its guard runnable", async () => {
  const f = fixture(SETTINGS);
  f.upgradingStorage();
  await f.run(statusEvent("Done"));
  assert.deepEqual(f.pauses, []);
  assert.deepEqual(f.calls.map(([name]) => name), [
    "settings",
    "queue",
    "prepare-storage",
    "guard",
    "run",
  ]);
});

test("a release is durably queued through an upgrade longer than the event's retries", async () => {
  const f = fixture(SETTINGS);
  f.upgradingStorage(3);
  await f.run(statusEvent("Done"));
  const guard = { id: "777", from: "10001" };
  assert.deepEqual([...f.pendingGuards], [["20001", guard]]);
  assert.deepEqual(f.calls.map(([name]) => name), [
    "settings",
    "queue",
    "prepare-storage",
  ]);
  assert.deepEqual(f.pauses, []);

  f.upgradingStorage(0);
  await f.reconcile();
  await f.reconcile();
  assert.deepEqual(guards(f.calls), [["guard", "site-a", "20001", guard, true]]);
  assert.equal(f.pendingGuards.size, 0);
});

test("settings without a release status guard the old Released status", async () => {
  const legacy: SiteSettings = { ...SETTINGS };
  delete legacy.releaseStatus;
  const f = fixture(legacy);
  await f.run(statusEvent("Done"));
  assert.equal(guards(f.calls).length, 0);
  await f.run(statusEvent("Released"));
  assert.equal(guards(f.calls).length, 1);
});

test("a lot moved straight to an additional release status is queued and reverted", async () => {
  const f = fixture({
    ...SETTINGS,
    additionalReleaseStatuses: ["Shipped", " Closed "],
  });
  await f.run(statusEvent("shipped"));
  await f.run(statusEvent("Closed"));
  await f.run(statusEvent("In Review"));
  const guard = { id: "777", from: "10001" };
  assert.deepEqual(
    f.calls.filter((call) => call[0] === "queue" || call[0] === "guard"),
    [
      ["queue", "site-a", "20001", guard],
      ["guard", "site-a", "20001", guard, true],
      ["queue", "site-a", "20001", guard],
      ["guard", "site-a", "20001", guard, true],
    ],
  );
});

test("an item that is not a lab lot is never locked or guarded", async () => {
  const f = fixture(SETTINGS);
  f.notLab();
  await f.run(statusEvent("Done"));
  assert.deepEqual(f.calls, [
    ["settings", "site-a"],
    ["queue", "site-a", "20001", { id: "777", from: "10001" }],
    ["run", "site-a", "20001"],
  ]);
});

test("the guard follows the saved release status", async () => {
  const f = fixture({ ...SETTINGS, releaseStatus: "Quality released" });
  await f.run(statusEvent("Done"));
  assert.equal(guards(f.calls).length, 0);
  await f.run(statusEvent("Quality Released"));
  assert.equal(guards(f.calls).length, 1);
});

test("the guard is idle for other statuses, other updates, other spaces, unconfigured sites and the app's own events", async () => {
  for (const [event, settings, lookBack] of [
    [statusEvent("In Progress"), SETTINGS, true],
    [statusEvent("Held"), SETTINGS, true],
    [statusEvent("Done", { selfGenerated: true }), SETTINGS, false],
    [statusEvent("Done", {}, "10099"), SETTINGS, true],
    [statusEvent("Done"), undefined, true],
    [
      {
        issue: { id: "20001" },
        changelog: {
          id: "778",
          items: [
            {
              field: "labels",
              fieldId: "labels",
              from: null,
              fromString: "asfound-held",
              to: null,
              toString: "asfound-held asfound-release-unapproved",
            },
          ],
        },
      },
      SETTINGS,
      false,
    ],
    [{ issue: { id: "20001" } }, SETTINGS, false],
    [{ issue: { id: "20001" }, changelog: { id: "779" } }, SETTINGS, false],
  ] as const) {
    const f = fixture(settings);
    await f.run(event);
    assert.equal(guards(f.calls).length, 0, JSON.stringify(event));
    assert.equal(
      f.calls.some((call) => call[0] === "run"),
      lookBack,
      JSON.stringify(event),
    );
    if (lookBack)
      assert.deepEqual(f.calls.at(-1), ["run", "site-a", "20001"]);
  }
});

test("a self-write or an update the look-back ignores takes no lease", async () => {
  const f = fixture(SETTINGS);
  await f.run(statusEvent("Done", { selfGenerated: true }));
  await f.run({
    issue: { id: "20001" },
    changelog: {
      id: "778",
      items: [
        {
          field: "labels",
          fieldId: "labels",
          from: null,
          fromString: "asfound-held",
          to: null,
          toString: "asfound-held asfound-release-unapproved",
        },
      ],
    },
  });
  await f.run({ issue: { id: "20001" } });
  await f.run({ issue: { id: "20001" }, changelog: { id: "779" } });
  assert.deepEqual(f.calls, []);
});

test("a busy lab is retried before the error propagates, and an error never runs the look-back", async () => {
  const f = fixture(SETTINGS);
  f.fail(2);
  await f.run(statusEvent("Done"));
  assert.equal(guards(f.calls).length, 3);
  assert.deepEqual(f.pauses, [2000, 2000]);

  const g = fixture(SETTINGS);
  g.fail(3);
  await assert.rejects(g.run(statusEvent("Done")), /another operation/);
  assert.equal(guards(g.calls).length, 3);
  assert.equal(g.calls.filter((call) => call[0] === "queue").length, 1);
  assert.equal(g.calls.filter((call) => call[0] === "run").length, 0);
});

test("an event without a valid work item does nothing", async () => {
  const f = fixture(SETTINGS);
  await f.run({ changelog: statusEvent("Done").changelog });
  await f.run({ ...statusEvent("Done"), issue: { id: "../1" } });
  assert.deepEqual(f.calls, []);
});

test("a status change into a stored release status id runs the guard even when the name differs", async () => {
  const f = fixture({ ...SETTINGS, releaseStatusIds: ["10002"] });
  await f.run(statusEvent("Fertig"));
  assert.deepEqual(guards(f.calls).map((call) => call[3]), [{ id: "777", from: "10001" }]);
  const legacy = fixture(SETTINGS);
  await legacy.run(statusEvent("Fertig"));
  assert.equal(guards(legacy.calls).length, 0, "a missing id list falls back to the name match");
});

test("a numeric changelog status id runs the guard when the name differs", async () => {
  const f = fixture({ ...SETTINGS, releaseStatus: "Erledigt", releaseStatusIds: ["10002"] });
  const event = statusEvent("Fertig");
  const item = event.changelog.items[0] as unknown as { to?: unknown };
  item.to = 10002;
  await f.run(event);
  assert.deepEqual(guards(f.calls).map((call) => call[3]), [{ id: "777", from: "10001" }]);
});
