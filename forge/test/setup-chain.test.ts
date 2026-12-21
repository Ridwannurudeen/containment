import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { afterEach, mock, test } from "node:test";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import { fireEvent, getByLabelText, getByRole, waitFor } from "@testing-library/dom";
import { flagged, type LookBackReport } from "../../shared/engine.ts";
import { MASS_V3_CORRECTIONS, MASS_V3_JULY_ONSET, MASS_V3_ONSET_CORRECTIONS, SAMPLES, SELECTABLE_SAMPLES } from "../../shared/sample-lab.ts";
import {
  FIXTURE_HOLD_LOT,
  NATIVE_RELEASE_REFUSAL_MESSAGES,
  type ContainmentView,
  type WorkflowProtection,
} from "../src/containment.ts";
import { SETTINGS_CHANGED } from "../src/records.ts";
import {
  LEASE_WAIT_MS,
  legacyResetGeneration,
  type LabView,
  type LotContext,
  sampleRecords,
  SETUP_REQUIRED,
} from "../src/service.ts";
import { WorkflowSetup } from "../src/workflow.ts";
import { PLATFORM_WRITE_ERROR } from "../ui/src/platform-reply.ts";
import type { PanelData } from "../ui/src/Panel.tsx";
import { walkthroughState } from "../ui/src/walkthrough-state.ts";
import {
  SITE,
  PROJECT_ID,
  TASK_ISSUE_TYPE_ID,
  STORY_ISSUE_TYPE_ID,
  LINK_TYPE_ID,
  RENAMED_LINK_TYPE_ID,
  ADMIN_ACCOUNT,
  MEMBER_ACCOUNT,
  HELD_STATUS_ID,
  FIXTURES,
  type WorkflowFixtureFile,
  type FixtureEnvelope,
  loadFixture,
  basePath,
  response,
  statusEntries,
  type TransitionInfo,
  fixtureTransitions,
  workflowExtension,
  hasNumericIds,
  typedId,
  type WorldOptions,
  type FakeIssue,
  type RecordedCall,
  type ResolverReply,
  createWorld,
  type World,
} from "./setup-world.ts";

const BASELINE_COUNTS = {
  "still conforms": 49,
  "now fails": 8,
  indeterminate: 8,
  "not made worse": 0,
  "not accepted at release": 0,
} as const;
const BASELINE_FLAGGED = 16;
const BASELINE_RESULTS = 65;
const BASELINE_MEASUREMENTS = 71;

const adminHtml = await readFile("static/index.html", "utf8");
const adminBundle = await build({
  entryPoints: ["static/admin.ts"],
  bundle: true,
  write: false,
  format: "iife",
  plugins: [
    {
      name: "local-bridge",
      setup(plugin) {
        plugin.onResolve({ filter: /^@forge\/bridge$/ }, () => ({
          path: "bridge",
          namespace: "fixture",
        }));
        plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
          contents:
            "export const invoke = (...args) => window.testBridge.invoke(...args); export const router = window.testBridge.router; export const requestTeamworkGraph = (...args) => window.testBridge.graph(...args); export const view = {theme:{enable:async()=>{}}, getContext: async () => ({ cloudId: 'fictional-cloud' })};",
        }));
      },
    },
  ],
});
const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

interface AdminPage {
  dom: JSDOM;
  document: Document;
  bridgeCalls: { name: string; payload: unknown }[];
  bridgeReplies: { name: string; reply: ResolverReply }[];
  delays: number[];
  settled(timeout?: number): Promise<void>;
}

async function launchAdmin(world: World): Promise<AdminPage> {
  const dom = new JSDOM(adminHtml, { runScripts: "outside-only", url: "http://localhost" });
  windows.push(dom);
  const delays: number[] = [];
  const setTimeout = dom.window.setTimeout.bind(dom.window);
  dom.window.setTimeout = (handler, timeout, ...args) => {
    if (typeof timeout === "number" && timeout >= 1000) delays.push(timeout);
    return setTimeout(
      handler,
      typeof timeout === "number" && timeout >= 1000 ? 0 : timeout,
      ...args,
    );
  };
  const bridgeCalls: { name: string; payload: unknown }[] = [];
  const bridgeReplies: { name: string; reply: ResolverReply }[] = [];
  Object.assign(dom.window, {
    testBridge: {
      async graph() {
        throw new dom.window.Error("Teamwork Graph is unavailable in this fixture.");
      },
      router: { async open() {} },
      async invoke(name: string, payload?: unknown) {
        bridgeCalls.push({
          name,
          payload: payload === undefined ? undefined : structuredClone(payload),
        });
        const reply = await world.invokeAdmin(name, payload, ADMIN_ACCOUNT);
        bridgeReplies.push({ name, reply: structuredClone(reply) });
        return reply;
      },
    },
  });
  dom.window.eval(adminBundle.outputFiles[0].text);
  const document = dom.window.document;
  const settled = async (timeout = 20000) =>
    waitFor(
      () => {
        assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "false");
      },
      { container: document.body, timeout },
    );
  await settled();
  return { dom, document, bridgeCalls, bridgeReplies, delays, settled };
}

function railStates(document: Document): string[] {
  return [...document.querySelectorAll("#setup-rail > li .rail-state")].map(
    (element) => element.textContent ?? "",
  );
}

async function configureAdmin(
  page: AdminPage,
  settings: {
    projectId: string;
    issueTypeId: string;
    linkTypeId?: string;
    releaseStatus: string;
    additional?: string[];
  },
): Promise<void> {
  const document = page.document;
  const form = document.getElementById("settings-form")!;
  const project = document.getElementById("project") as HTMLSelectElement;
  project.value = settings.projectId;
  project.dispatchEvent(new page.dom.window.Event("change", { bubbles: true }));
  await page.settled();
  const issueType = document.getElementById("issue-type") as HTMLSelectElement;
  if (issueType.value !== settings.issueTypeId) {
    issueType.value = settings.issueTypeId;
    form.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  }
  if (settings.linkTypeId) {
    const linkType = document.getElementById("link-type") as HTMLSelectElement;
    if (linkType.value !== settings.linkTypeId) {
      linkType.value = settings.linkTypeId;
      form.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
    }
  }
  const releaseStatus = document.getElementById("release-status") as HTMLInputElement;
  if (releaseStatus.value !== settings.releaseStatus) {
    releaseStatus.value = settings.releaseStatus;
    form.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  }
  const additional = document.getElementById("additional-release-statuses") as HTMLTextAreaElement;
  const additionalText = (settings.additional ?? []).join("\n");
  if (additional.value !== additionalText) {
    additional.value = additionalText;
    form.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  }
  releaseStatus.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  await page.settled();
}

async function runGuidedSetup(page: AdminPage): Promise<void> {
  const document = page.document;
  const prepare = document.getElementById("prepare-walkthrough") as HTMLButtonElement;
  assert.equal(prepare.disabled, false, "guided setup button is enabled");
  prepare.click();
  assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "true");
  await page.settled();
}

function fiftyOneReleaseStatusesFixture(): WorkflowFixtureFile {
  const base = loadFixture<WorkflowFixtureFile>("team-managed-workflow.json");
  const inventory = base.inventory as {
    workflows: Record<string, unknown>[];
    statuses: Record<string, unknown>[];
  };
  const workflow = inventory.workflows[0];
  const template = (workflow.transitions as Record<string, unknown>[])[0];
  const statuses = [...inventory.statuses];
  const workflowStatuses = [...(workflow.statuses as Record<string, unknown>[])];
  const transitions = [...(workflow.transitions as Record<string, unknown>[])];
  for (let index = 1; index <= 51; index += 1) {
    const reference = String(100 + index);
    const name = `Release ${index}`;
    statuses.push({
      id: reference,
      name,
      statusCategory: "DONE",
      statusReference: reference,
      scope: { type: "PROJECT" },
      description: null,
    });
    workflowStatuses.push({
      statusReference: reference,
      properties: {},
      layout: { x: index, y: 0 },
      deprecated: false,
    });
    transitions.push({
      ...template,
      id: String(200 + index),
      name,
      toStatusReference: reference,
    });
  }
  inventory.statuses = statuses;
  workflow.statuses = workflowStatuses;
  workflow.transitions = transitions;
  return {
    ...base,
    input: {
      ...base.input,
      releaseStatus: "Release 1",
      additionalReleaseStatuses: Array.from(
        { length: 50 },
        (_, index) => `Release ${index + 2}`,
      ),
    },
  };
}

function assertStoragePreparation(page: AdminPage): void {
  const bootstraps = page.bridgeReplies.filter(({ name }) => name === "bootstrap");
  assert.ok(bootstraps.length >= 2, "bootstrap runs again after storage preparation");
  assert.equal(bootstraps[0].reply.ok, false);
  assert.equal(bootstraps[0].reply.pending, "storage");
  assert.equal(bootstraps[bootstraps.length - 1].reply.ok, true);
  const prepCalls = page.bridgeReplies.filter(({ name }) => name === "prepareStorage");
  assert.ok(prepCalls.length >= 2, "prepareStorage advances the pending schema");
  assert.ok(prepCalls.some(({ reply }) => reply.ok === false && reply.pending === "storage"));
  assert.ok(page.delays.includes(3000), "the admin retry loop waited between attempts");
}

interface PanelLike {
  report: LookBackReport;
  containment: Pick<ContainmentView, "holds">;
  protection?: WorkflowProtection;
  lab: { measurements: unknown[] };
}

interface StandardChain {
  title: string;
  world: WorldOptions;
  linkTypeId?: string;
  expectWorkflowUpdate: number;
}

const STANDARD_CHAINS: StandardChain[] = [
  {
    title: "team-managed workflow",
    world: {
      fixture: "team-managed-workflow.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Done",
      payloadShape: "string",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "company-managed workflow",
    world: {
      fixture: "company-managed-workflow.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Done",
      payloadShape: "string",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "numeric ids everywhere",
    world: {
      fixture: "numeric-ids-workflow.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Done",
      payloadShape: "numeric",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "several Done-category statuses",
    world: {
      fixture: "several-done-statuses.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Done",
      additionalReleaseStatuses: ["Released"],
      payloadShape: "string",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "localized Done status",
    world: {
      fixture: "localized-done-workflow.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Erledigt",
      payloadShape: "string",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "non-Task work type",
    world: {
      fixture: "company-managed-workflow.json",
      projectId: PROJECT_ID,
      issueTypeId: STORY_ISSUE_TYPE_ID,
      projectShape: "non-task",
      linkShape: "standard",
      releaseStatus: "Done",
      payloadShape: "string",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "renamed link type",
    world: {
      fixture: "team-managed-workflow.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "renamed",
      releaseStatus: "Done",
      payloadShape: "string",
    },
    linkTypeId: RENAMED_LINK_TYPE_ID,
    expectWorkflowUpdate: 1,
  },
  {
    title: "GLOBAL transitions",
    world: {
      fixture: "global-transitions.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Done",
      payloadShape: "string",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "team-managed workflow with empty status descriptions",
    world: {
      fixture: "team-managed-empty-description.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Done",
      payloadShape: "string",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "company-managed workflow with empty status descriptions",
    world: {
      fixture: "company-managed-empty-description.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Done",
      payloadShape: "string",
    },
    expectWorkflowUpdate: 1,
  },
  {
    title: "already gated shared workflow",
    world: {
      fixture: "shared-scheme-gated-workflow.json",
      projectId: PROJECT_ID,
      issueTypeId: TASK_ISSUE_TYPE_ID,
      projectShape: "standard",
      linkShape: "standard",
      releaseStatus: "Done",
      payloadShape: "string",
    },
    expectWorkflowUpdate: 0,
  },
];

function assertValidatorAttempt(
  payload: Record<string, unknown>,
  world: World,
  transition: TransitionInfo,
  lot: { issueId: string; issueKey: string },
): void {
  const shape = world.options.payloadShape;
  const issue = payload.issue as { id: unknown; key: unknown };
  const change = payload.transition as { id: unknown; name: unknown; to: { id: unknown; name: unknown } };
  assert.equal((payload.context as { cloudId?: unknown }).cloudId, SITE);
  assert.deepEqual(issue.id, typedId(lot.issueId, shape));
  assert.equal(typeof issue.id, shape === "numeric" ? "number" : "string");
  assert.equal(issue.key, lot.issueKey);
  assert.deepEqual(change.id, typedId(transition.id, shape));
  assert.equal(typeof change.id, shape === "numeric" ? "number" : "string");
  assert.equal(change.name, transition.name);
  assert.deepEqual(change.to.id, typedId(transition.to.id, shape));
  assert.equal(typeof change.to.id, shape === "numeric" ? "number" : "string");
  assert.equal(change.to.name, transition.to.name);
}

async function runStandardChain(chain: StandardChain): Promise<void> {
  const world = createWorld(chain.world);
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: chain.world.projectId,
    issueTypeId: chain.world.issueTypeId,
    linkTypeId: chain.linkTypeId ?? LINK_TYPE_ID,
    releaseStatus: chain.world.releaseStatus,
    additional: chain.world.additionalReleaseStatuses,
  });
  await runGuidedSetup(page);
  const document = page.document;
  assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
  assert.equal(
    document.getElementById("status")!.textContent,
    "Guided setup ready. Open the failed calibration to begin.",
  );
  assert.equal(document.getElementById("problem")!.hidden, true);
  const attempt = world.guardedTransitions[0];
  assert.ok(attempt, "the fixture has a guarded release transition");
  assert.equal(
    document.getElementById("gate-protection")!.textContent,
    `Workflow protection verified in Jira. The validator refused "${attempt.name}" (Jira transition ID ${attempt.id}) on the fictional lot, and its status stayed "Held". Validator coverage inspected separately on all ${world.guardedTransitions.length} configured release transitions.`,
  );

  const updates = world.calls.filter(
    (call) => call.method === "POST" && basePath(call.path) === "/rest/api/3/workflows/update",
  );
  assert.equal(updates.length, chain.expectWorkflowUpdate);
  const validations = world.calls.filter(
    (call) =>
      call.method === "POST" && basePath(call.path) === "/rest/api/3/workflows/update/validation",
  );
  assert.equal(validations.length, chain.expectWorkflowUpdate);
  const workflowReads = world.calls.filter(
    (call) => call.method === "POST" && basePath(call.path) === "/rest/api/3/workflows",
  );
  assert.ok(workflowReads.length > 0, "the chain read the workflow inventory");
  for (const read of workflowReads)
    assert.deepEqual(
      read.body,
      {
        projectAndIssueTypes: [
          { projectId: chain.world.projectId, issueTypeId: chain.world.issueTypeId },
        ],
      },
      "every workflow read is keyed by the configured space and work type",
    );

  const records = await world.db.listRecords(SITE);
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(lot?.issueId && lot.issueKey, "the held sample lot is mapped");
  assert.equal(world.validatorPayloads.length, 1, "step 4 made one guarded transition attempt");
  assertValidatorAttempt(world.validatorPayloads[0], world, attempt, {
    issueId: lot.issueId,
    issueKey: lot.issueKey,
  });

  const beforeRefusals = world.validatorPayloads.length;
  for (const transition of world.guardedTransitions) {
    const refusal = await world.releasePost(lot.issueId, transition.id);
    assert.equal(refusal.status, 400);
    assert.deepEqual(JSON.parse(await refusal.text()).errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
    assert.deepEqual(world.issueStatus(lot.issueId), { id: HELD_STATUS_ID, name: "Held" });
    const payload = world.validatorPayloads[world.validatorPayloads.length - 1];
    assertValidatorAttempt(payload, world, transition, {
      issueId: lot.issueId,
      issueKey: lot.issueKey,
    });
  }
  assert.equal(
    world.validatorPayloads.length,
    beforeRefusals + world.guardedTransitions.length,
  );

  const selfTest = document.getElementById("self-test") as HTMLButtonElement;
  selfTest.click();
  assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "true");
  await page.settled();
  await waitFor(
    () => assert.equal(document.getElementById("self-test-results")!.hidden, false),
    { container: document.body, timeout: 15000 },
  );
  const results = [...document.querySelectorAll("#self-test-results > li")];
  assert.equal(results[0].querySelector("strong")!.textContent, "Reference arithmetic: passed");
  assert.match(
    results[0].querySelector("p")!.textContent ?? "",
    /^71 of 71 reference rows match\./,
  );
  assert.deepEqual(
    results.slice(1).map((item) => item.querySelector("strong")!.textContent),
    [
      "App permissions: passed",
      "Software space: passed",
      "Issue links: passed",
      "Property write: passed",
      "SQL storage: passed",
    ],
  );
  const optional = [...document.querySelectorAll("#optional-results > li")];
  const protectionRow = optional.find((item) =>
    (item.querySelector("strong")!.textContent ?? "").startsWith("Workflow protection:"),
  );
  assert.ok(protectionRow, "self-test renders the Workflow protection row");
  assert.equal(protectionRow.querySelector("strong")!.textContent, "Workflow protection: ready");
  assert.match(
    protectionRow.querySelector("p")!.textContent ?? "",
    /^Workflow protection verified in Jira on .+\. The validator refused "/,
  );
  assert.equal(
    document.getElementById("status")!.textContent,
    "Investigation ready. Core setup self-test passed.",
  );

  const failure = records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.id === SAMPLES["mass-v3"].failureId,
  );
  assert.ok(failure?.issueId, "the failed sample calibration is mapped");
  const panelReply = await world.invokeLab(
    "panelSnapshot",
    {},
    { project: { id: chain.world.projectId }, issue: { id: failure.issueId } },
    MEMBER_ACCOUNT,
  );
  assert.equal(panelReply.ok, true, panelReply.error);
  const panel = panelReply.value as unknown as PanelLike;
  assert.deepEqual(panel.report.counts, BASELINE_COUNTS);
  assert.equal(panel.report.results.length, BASELINE_RESULTS);
  assert.equal(panel.report.results.filter(flagged).length, BASELINE_FLAGGED);
  assert.equal(panel.lab.measurements.length, BASELINE_MEASUREMENTS);
  const heldLot = panel.containment.holds.find((hold) => hold.lotId === FIXTURE_HOLD_LOT);
  assert.ok(heldLot, "the panel shows the held sample lot");
  assert.equal(heldLot.held, true);
  assert.equal(heldLot.approved, false);
  assert.equal(heldLot.gate, "awaiting-approval");
  assert.equal(heldLot.fictionalHolder, true);
  assert.ok(panel.protection, "the panel carries the recorded workflow protection receipt");
  assert.equal(panel.protection.transitionId, attempt.id);
  assert.equal(panel.protection.releaseStatus, chain.world.releaseStatus);
  const savedSettings = await world.db.getSettings(SITE);
  assert.deepEqual(
    savedSettings?.releaseStatusIds,
    [...new Set(world.guardedTransitions.map(({ to }) => to.id))],
    "install persisted the resolved release status ids",
  );
}

for (const chain of STANDARD_CHAINS)
  test(`setup chain: ${chain.title}`, async () => {
    await runStandardChain(chain);
  });

test("setup chain: a fresh space creates the sample within Jira's five-property search cap", async () => {
  const world = createWorld(STANDARD_CHAINS[0].world);
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Done",
  });
  await runGuidedSetup(page);
  assert.deepEqual(railStates(page.document), ["Done", "Done", "Done", "Done"]);
  assert.equal(page.document.getElementById("problem")!.hidden, true);
  const searches = world.calls.filter(
    (call) => call.method === "POST" && basePath(call.path) === "/rest/api/3/search/jql",
  );
  assert.ok(searches.length > 0, "Create searched for earlier sample work items");
  for (const call of searches)
    assert.ok(
      ((call.body as { properties?: unknown[] }).properties ?? []).length <= 5,
      "every search stays within five issue properties",
    );
  assert.ok(sampleIssues(world).length > 0, "the sample work items exist");
});

test("setup chain: a Jira refusal before the first create names its setup step and creates nothing", async () => {
  const world = createWorld(STANDARD_CHAINS[0].world);
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Done",
  });
  world.refuseNextSearch(400);
  await runGuidedSetup(page);
  const expected = "The requested evidence is unavailable (earlier-sample check, Jira HTTP 400).";
  assert.deepEqual(railStates(page.document), ["Done", "Stopped", "Not started", "Not started"]);
  assert.equal(page.document.getElementById("error")!.textContent, expected);
  assert.equal(page.document.getElementById("problem")!.hidden, false);
  assert.equal(
    world.calls.some((call) => call.method === "POST" && basePath(call.path) === "/rest/api/3/issue"),
    false,
    "no work item was created",
  );
  assert.deepEqual(sampleIssues(world), []);
  assert.deepEqual(await world.db.listRecords(SITE), []);
});

test("setup chain: read-only system workflow stops at Save settings with copy guidance and zero writes", async () => {
  const world = createWorld({
    fixture: "read-only-system-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Done",
    payloadShape: "string",
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Done",
  });
  const callsBeforePrepare = page.bridgeCalls.length;
  await runGuidedSetup(page);
  const document = page.document;
  const expected = 'Workflow "Default Jira Workflow" (release destinations: "Done"): This workflow is read-only. The workflow is shared with another space or its exclusive use could not be established. Ask a Jira administrator to copy it to an editable workflow, associate the copy with the configured work-item type in this space, and add this installation\'s validator to every release transition.';
  assert.deepEqual(railStates(document), [`Stopped: ${expected}`, "Not started", "Not started", "Not started"]);
  assert.equal(document.getElementById("error")!.textContent, expected);
  assert.equal(document.getElementById("problem")!.hidden, false);
  const actionCalls = page.bridgeCalls
    .slice(callsBeforePrepare)
    .map(({ name }) => name);
  assert.equal(
    actionCalls.at(-1),
    "preflightWorkflow",
    "preflightWorkflow is the last resolver called",
  );
  for (const writeResolver of [
    "saveSettings",
    "createSample",
    "installReleaseGate",
    "verifyReleaseGate",
    "selfTest",
  ])
    assert.equal(actionCalls.includes(writeResolver), false, `${writeResolver} is not called`);
  const isReadOnlyCall = (call: RecordedCall) =>
    call.method === "GET" ||
    (call.method === "POST" && basePath(call.path) === "/rest/api/3/workflows") ||
    (call.method === "POST" && basePath(call.path) === "/rest/api/3/search/jql");
  const writes = world.calls.filter(
    (call) => !isReadOnlyCall(call) && !isAppPropertyCall(call),
  );
  assert.deepEqual(writes, []);
  assert.deepEqual(
    appPropertyWrites(world.calls).map((call) => call.method).sort(),
    ["DELETE", "DELETE", "PUT"],
    "only the disclosed cold storage claim writes occurred",
  );
  const settings = await world.db.getSettings(SITE);
  assert.equal(settings, undefined);
});

test("setup chain: two read contexts (user read Fertig, app read Done) are refused fail-closed", async () => {
  const world = createWorld({
    fixture: "localized-done-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Fertig",
    payloadShape: "string",
    twoContext: true,
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Fertig",
  });
  await runGuidedSetup(page);
  const document = page.document;
  assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
  const attempt = world.guardedTransitions[0];
  assert.equal(
    document.getElementById("gate-protection")!.textContent,
    `Workflow protection verified in Jira. The validator refused "${attempt.name}" (Jira transition ID ${attempt.id}) on the fictional lot, and its status stayed "Held". Validator coverage inspected separately on all ${world.guardedTransitions.length} configured release transitions.`,
  );
  const records = await world.db.listRecords(SITE);
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(lot?.issueId && lot.issueKey, "the held sample lot is mapped");
  assert.equal(world.validatorPayloads.length, 1);
  assertValidatorAttempt(world.validatorPayloads[0], world, attempt, {
    issueId: lot.issueId,
    issueKey: lot.issueKey,
  });
  assert.equal(world.issueStatus(lot.issueId).name, "Held");
  const savedSettings = await world.db.getSettings(SITE);
  assert.deepEqual(savedSettings?.releaseStatusIds, [attempt.to.id]);
  const refused = await world.releasePost(lot.issueId, attempt.id);
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(await refused.text()).errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
  assert.deepEqual(world.issueStatus(lot.issueId), { id: HELD_STATUS_ID, name: "Held" });
  assert.equal(world.validatorPayloads.length, 2);
  assertValidatorAttempt(world.validatorPayloads[1], world, attempt, {
    issueId: lot.issueId,
    issueKey: lot.issueKey,
  });
});

test("two read contexts keep stored release status ids through a plain Configure Save", async () => {
  const world = createWorld({
    fixture: "localized-done-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Fertig",
    payloadShape: "string",
    twoContext: true,
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Fertig",
  });
  await runGuidedSetup(page);
  const attempt = world.guardedTransitions[0];
  assert.deepEqual((await world.db.getSettings(SITE))?.releaseStatusIds, [attempt.to.id]);
  const document = page.document;
  const group = document.getElementById("approver-group") as HTMLInputElement;
  group.value = "qa-approvers";
  group.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  const form = document.getElementById("settings-form") as HTMLFormElement;
  form.dispatchEvent(new page.dom.window.Event("submit", { bubbles: true, cancelable: true }));
  assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "true");
  await page.settled();
  assert.equal(document.getElementById("problem")!.hidden, true);
  assert.equal(document.getElementById("status")!.textContent, "Settings saved.");
  const saved = await world.db.getSettings(SITE);
  assert.equal(saved?.approverGroup, "qa-approvers");
  assert.deepEqual(saved?.releaseStatusIds, [attempt.to.id]);
  const records = await world.db.listRecords(SITE);
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(lot?.issueId && lot.issueKey, "the held sample lot is mapped");
  const refused = await world.releasePost(lot.issueId, attempt.id);
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(await refused.text()).errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
  assert.deepEqual(world.issueStatus(lot.issueId), { id: HELD_STATUS_ID, name: "Held" });
});

test("setup chain: removing stored release status ids flags protection unverified until guided setup restores them", async () => {
  const world = createWorld({
    fixture: "localized-done-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Fertig",
    payloadShape: "string",
    twoContext: true,
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Fertig",
  });
  await runGuidedSetup(page);
  const document = page.document;
  assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
  const attempt = world.guardedTransitions[0];
  const verified = await world.db.getSettings(SITE);
  assert.ok(verified, "settings exist after guided setup");
  assert.deepEqual(verified.releaseStatusIds, [attempt.to.id]);
  const withoutIds = { ...verified };
  delete withoutIds.releaseStatusIds;
  await world.db.saveSettings(SITE, withoutIds);
  assert.equal((await world.db.getSettings(SITE))?.releaseStatusIds, undefined);

  const selfTest = document.getElementById("self-test") as HTMLButtonElement;
  selfTest.click();
  assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "true");
  await page.settled();
  await waitFor(
    () => assert.equal(document.getElementById("self-test-results")!.hidden, false),
    { container: document.body, timeout: 15000 },
  );
  const optional = [...document.querySelectorAll("#optional-results > li")];
  const protectionRow = optional.find((item) =>
    (item.querySelector("strong")!.textContent ?? "").startsWith("Workflow protection:"),
  );
  assert.ok(protectionRow, "self-test renders the Workflow protection row");
  assert.equal(protectionRow.querySelector("strong")!.textContent, "Workflow protection: needs attention");
  assert.equal(
    protectionRow.querySelector("p")!.textContent,
    "Workflow protection is unverified. Run guided setup (install) again to record the release status ids.",
  );

  const bootstrapped = await world.invokeAdmin("bootstrap");
  assert.equal(bootstrapped.ok, true, bootstrapped.error);
  const generation = (bootstrapped.value!.sample as { generation?: unknown }).generation;
  assert.equal(typeof generation, "string");
  const stepFour = await world.invokeAdmin("verifyReleaseGate", {
    generation,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    releaseStatus: "Fertig",
  });
  assert.equal(stepFour.ok, true, stepFour.error);
  assert.equal((stepFour.value as { verified?: unknown }).verified, false);
  assert.match(
    (stepFour.value as { message?: unknown }).message as string,
    /Run guided setup \(install\) again to record the release status ids\.$/,
  );

  await runGuidedSetup(page);
  assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
  const restored = await world.db.getSettings(SITE);
  assert.deepEqual(restored?.releaseStatusIds, [attempt.to.id]);
  const records = await world.db.listRecords(SITE);
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(lot?.issueId && lot.issueKey, "the held sample lot is mapped");
  const refused = await world.releasePost(lot.issueId, attempt.id);
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(await refused.text()).errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
  assert.deepEqual(world.issueStatus(lot.issueId), { id: HELD_STATUS_ID, name: "Held" });
});

test("setup chain: a Save straight after guided setup succeeds without a stale settings version", async () => {
  const world = createWorld({
    fixture: "team-managed-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Done",
    payloadShape: "string",
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Done",
  });
  await runGuidedSetup(page);
  const document = page.document;
  assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
  const form = document.getElementById("settings-form") as HTMLFormElement;
  form.dispatchEvent(new page.dom.window.Event("submit", { bubbles: true, cancelable: true }));
  assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "true");
  await page.settled();
  assert.equal(document.getElementById("problem")!.hidden, true);
  assert.equal(document.getElementById("status")!.textContent, "Settings saved.");
  assert.notEqual(document.getElementById("error")!.textContent, SETTINGS_CHANGED);
});

test("setup chain: a guided setup re-run after an edited form passes step 1 and keeps stored ids", async () => {
  const world = createWorld({
    fixture: "team-managed-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Done",
    payloadShape: "string",
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Done",
  });
  await runGuidedSetup(page);
  const attempt = world.guardedTransitions[0];
  const document = page.document;
  const group = document.getElementById("approver-group") as HTMLInputElement;
  group.value = "qa-approvers";
  group.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  const prepare = document.getElementById("prepare-walkthrough") as HTMLButtonElement;
  assert.equal(prepare.disabled, false);
  prepare.click();
  assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "true");
  await page.settled();
  assert.equal(railStates(document)[0], "Done", "the edited form save passes the first guided setup step");
  assert.notEqual(document.getElementById("error")!.textContent, SETTINGS_CHANGED);
  const saved = await world.db.getSettings(SITE);
  assert.equal(saved?.approverGroup, "qa-approvers");
  assert.deepEqual(saved?.releaseStatusIds, [attempt.to.id]);
});

test("setup chain: installReleaseGate skips storing ids when the release statuses changed during install", async () => {
  const world = createWorld({
    fixture: "team-managed-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Done",
    payloadShape: "string",
    async afterInstallGate(db, site, result) {
      const current = await db.getSettings(site);
      assert.ok(current, "settings exist during install");
      assert.ok(result.releaseStatusIds?.length, "install resolved release status ids");
      await db.saveSettings(site, { ...current, releaseStatus: "Released" });
    },
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Done",
  });
  await runGuidedSetup(page);
  const saved = await world.db.getSettings(SITE);
  assert.equal(saved?.releaseStatus, "Released");
  assert.equal(saved?.releaseStatusIds, undefined, "changed release statuses skip the id write");
  assert.equal(railStates(page.document)[3], "Stopped");
});

test("setup chain: a version mismatch at install with only an approver change stores the ids", async () => {
  const world = createWorld({
    fixture: "team-managed-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Done",
    payloadShape: "string",
    async afterInstallGate(db, site, result) {
      const current = await db.getSettings(site);
      assert.ok(current, "settings exist during install");
      assert.ok(result.releaseStatusIds?.length, "install resolved release status ids");
      await db.saveSettings(site, { ...current, approverGroup: "qa-approvers" });
    },
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Done",
  });
  await runGuidedSetup(page);
  const document = page.document;
  assert.deepEqual(railStates(document).slice(0, 3), ["Done", "Done", "Done"]);
  const attempt = world.guardedTransitions[0];
  const saved = await world.db.getSettings(SITE);
  assert.equal(saved?.approverGroup, "qa-approvers");
  assert.deepEqual(saved?.releaseStatusIds, [attempt.to.id]);
});

test("setup chain: 51 release statuses store 50 ids and the overflow stays protected by name", async () => {
  const fixture = fiftyOneReleaseStatusesFixture();
  const additional = fixture.input.additionalReleaseStatuses!;
  assert.equal(additional.length, 50);
  const world = createWorld({
    fixture: "team-managed-workflow.json",
    fixtureData: fixture,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Release 1",
    additionalReleaseStatuses: additional,
    payloadShape: "string",
  });
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureAdmin(page, {
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: "Release 1",
    additional,
  });
  await runGuidedSetup(page);
  const document = page.document;
  assert.equal(document.getElementById("problem")!.hidden, true);
  assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
  const saved = await world.db.getSettings(SITE);
  assert.equal(saved?.releaseStatusIds?.length, 50);
  const overflow = world.guardedTransitions.find((entry) => entry.to.name === "Release 51");
  assert.ok(overflow, "the fixture has the overflow release transition");
  assert.equal(saved?.releaseStatusIds?.includes(overflow.to.id), false);
  assert.ok(saved?.additionalReleaseStatuses?.includes("Release 51"));
  const records = await world.db.listRecords(SITE);
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(lot?.issueId && lot.issueKey, "the held sample lot is mapped");
  const refused = await world.releasePost(lot.issueId, overflow.id);
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(await refused.text()).errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
  assert.deepEqual(world.issueStatus(lot.issueId), { id: HELD_STATUS_ID, name: "Held" });
});

test("missing release status lists at most eight workflow status names, Done-category first, without ids", async () => {
  const base = loadFixture<WorkflowFixtureFile>("team-managed-workflow.json");
  const doneNames = ["Zeta", "Eta", "Theta", "Iota", "Kappa", "Lambda"];
  const otherNames = ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"];
  const statuses = [
    ...otherNames.map((name, index) => ({
      id: `90000${index + 1}`,
      statusReference: `90000${index + 1}`,
      name,
      statusCategory: "TODO",
    })),
    ...doneNames.map((name, index) => ({
      id: `91000${index + 1}`,
      statusReference: `91000${index + 1}`,
      name,
      statusCategory: "DONE",
    })),
  ];
  const workflow = {
    id: "workflow-status-list",
    name: "Status list workflow",
    description: "Lists names for Configure",
    scope: { type: "PROJECT" },
    isEditable: true,
    taskId: null,
    statuses: statuses.map((status) => ({
      statusReference: status.statusReference,
      properties: {},
      layout: { x: 0, y: 0 },
      deprecated: false,
    })),
    transitions: [],
    version: { id: "version-status-list", versionNumber: 1 },
  };
  const setup = new WorkflowSetup(async (path, init) => {
    if (init.method === "POST" && path === "/rest/api/3/workflows")
      return response(200, { statuses, workflows: [workflow] });
    throw new Error(`Unexpected workflow request: ${init.method} ${path}`);
  });
  const input = { ...base.input, releaseStatus: "MissingStatus", additionalReleaseStatuses: undefined };
  const preflight = await setup.preflight(input);
  const expected = 'Workflow "Status list workflow" has no status named "MissingStatus". Statuses in this workflow (Done-category first): "Zeta", "Eta", "Theta", "Iota", "Kappa", "Lambda", "Alpha", "Beta" and 3 more. In Configure, choose release statuses that exist in this workflow. Nothing was changed.';
  assert.equal(preflight.compatible, false);
  assert.equal(preflight.message, expected);
  const installed = await setup.install(input, () => assert.fail("No write lease expected"));
  assert.equal(installed.installed, false);
  assert.equal(installed.message, expected);
  const listed = [...expected.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.equal(listed.length, 10, "workflow name, MissingStatus and eight status names");
  assert.equal(listed[0], "Status list workflow");
  assert.equal(listed[1], "MissingStatus");
  assert.deepEqual(listed.slice(2), [
    "Zeta", "Eta", "Theta", "Iota", "Kappa", "Lambda", "Alpha", "Beta",
  ]);
  for (const forbidden of ["900001", "910001", "Fictional Customer", "GP-26Q4", "Gamma", "Epsilon"])
    assert.equal(expected.includes(forbidden), false, `message does not include ${forbidden}`);
});

test("setup chain: the installed enabled validator refuses the post-setup release transition", async () => {
  const world = createWorld({
    fixture: "team-managed-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Done",
    payloadShape: "string",
  });
  let prepared: ResolverReply | undefined;
  for (let attempt = 0; attempt < 12; attempt++) {
    prepared = await world.invokeAdmin("prepareStorage");
    if (prepared.ok) break;
  }
  assert.equal(prepared?.ok, true, prepared?.error);
  const bootstrap = await world.invokeAdmin("bootstrap");
  assert.equal(bootstrap.ok, true, bootstrap.error);
  const saved = await world.invokeAdmin("saveSettings", {
    settingsVersion: bootstrap.value!.settingsVersion,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  });
  assert.equal(saved.ok, true, saved.error);
  let created = await world.invokeAdmin("createSample", {
    sample: "mass-v3",
    projectId: PROJECT_ID,
  });
  assert.equal(created.ok, true, created.error);
  while (created.value && created.value.done !== true) {
    const operation = created.value.operation;
    assert.equal(typeof operation, "string");
    created = await world.invokeAdmin("createSample", { operation });
    assert.equal(created.ok, true, created.error);
  }
  const bootstrapped = await world.invokeAdmin("bootstrap");
  assert.equal(bootstrapped.ok, true, bootstrapped.error);
  const generation = (bootstrapped.value!.sample as { generation?: unknown }).generation;
  assert.equal(typeof generation, "string");
  const installed = await world.invokeAdmin("installReleaseGate");
  assert.equal(installed.ok, true, installed.error);
  const verified = await world.invokeAdmin("verifyReleaseGate", {
    generation,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    releaseStatus: "Done",
  });
  assert.equal(verified.ok, true, verified.error);
  const records = await world.db.listRecords(SITE);
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(lot?.issueId && lot.issueKey, "the held sample lot is mapped");
  const transition = world.guardedTransitions[0];
  assert.ok(transition, "the fixture has a guarded release transition");
  const refusal = await world.releasePost(lot.issueId, transition.id);
  assert.equal(refusal.status, 400);
  assert.deepEqual(JSON.parse(await refusal.text()).errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
  assert.deepEqual(world.issueStatus(lot.issueId), { id: HELD_STATUS_ID, name: "Held" });
  assert.equal((installed.value as { installed?: unknown }).installed, true);
  assert.equal((verified.value as { verified?: unknown }).verified, true);
  assert.equal(world.validatorPayloads.length, 2);
  assertValidatorAttempt(world.validatorPayloads[1], world, transition, {
    issueId: lot.issueId,
    issueKey: lot.issueKey,
  });
});

const RECORDED_CHAINS = (() => {
  const files = readdirSync(FIXTURES).filter((name) => name.endsWith(".json")).sort();
  const result: { file: string; options: WorldOptions }[] = [];
  for (const file of files) {
    const data = loadFixture<FixtureEnvelope>(file);
    if (data.kind !== "workflow" || data.label !== "recorded") continue;
    const fixture = data as unknown as WorkflowFixtureFile;
    if (!fixture.input || !fixture.inventory) continue;
    const inventory = fixture.inventory as {
      workflows?: Record<string, unknown>[];
      statuses?: unknown;
    };
    const workflow = Array.isArray(inventory.workflows) ? inventory.workflows[0] : undefined;
    if (!workflow || (inventory.workflows?.length ?? 0) !== 1) continue;
    if (workflow.isEditable !== true || workflow.taskId) continue;
    const usages = fixture.usages ?? {};
    const projects = new Set<string>();
    const visited = new Set<string>();
    let token: string | null = "";
    let complete = false;
    while (token !== null && !visited.has(token)) {
      visited.add(token);
      const page = usages[token] as
        | { projects?: { values?: { id?: string | number }[]; nextPageToken?: unknown } }
        | undefined;
      if (!page?.projects || !Array.isArray(page.projects.values)) break;
      for (const project of page.projects.values)
        if (project.id !== undefined && project.id !== null) projects.add(String(project.id));
      const next = page.projects.nextPageToken;
      token = typeof next === "string" && next.length > 0 ? next : null;
      if (token === null) complete = true;
    }
    if (!complete || projects.size !== 1 || !projects.has(String(fixture.input.projectId)))
      continue;
    const caps = fixture.capabilities as { forgeRules?: { id?: unknown; ruleType?: unknown; ruleKey?: unknown }[] } | undefined;
    const extension = workflowExtension(fixture.input);
    const hasRule = Array.isArray(caps?.forgeRules) && caps.forgeRules.some(
      (rule) =>
        rule.id === extension &&
        rule.ruleType === "Validator" &&
        rule.ruleKey === "forge:expression-validator",
    );
    if (!hasRule) continue;
    const releaseStatus = fixture.input.releaseStatus;
    const releaseStatuses = [releaseStatus, ...(fixture.input.additionalReleaseStatuses ?? [])].map(
      (status) => status.trim().toLowerCase(),
    );
    const entries = statusEntries(inventory);
    if (
      !entries.some((entry) => releaseStatuses.includes(entry.name.trim().toLowerCase())) ||
      fixtureTransitions(fixture, [releaseStatus, ...(fixture.input.additionalReleaseStatuses ?? [])])
        .filter((transition) => transition.guarded).length === 0
    )
      continue;
    result.push({
      file,
      options: {
        fixture: file,
        projectId: fixture.input.projectId,
        issueTypeId: fixture.input.issueTypeId,
        projectShape: "standard",
        linkShape: "standard",
        releaseStatus,
        additionalReleaseStatuses: fixture.input.additionalReleaseStatuses,
        payloadShape: hasNumericIds(fixture) ? "numeric" : "string",
      },
    });
  }
  return result;
})();

async function assertRecordedChain(result: StandardChain): Promise<void> {
  const world = createWorld(result.world);
  const existingGate = world.guardedTransitions.every((transition) =>
    fixtureHasGate(world.fixture, transition.id, workflowExtension(world.fixture.input)),
  );
  result.expectWorkflowUpdate = existingGate ? 0 : 1;
  await runStandardChain(result);
}

function fixtureHasGate(
  fixture: WorkflowFixtureFile,
  transitionId: string,
  extension: string,
): boolean {
  const inventory = fixture.inventory as { workflows?: Record<string, unknown>[] };
  const workflow = Array.isArray(inventory.workflows) ? inventory.workflows[0] : undefined;
  const transitions = workflow && Array.isArray(workflow.transitions) ? workflow.transitions : [];
  const transition = transitions.find(
    (raw) =>
      raw !== null &&
      typeof raw === "object" &&
      String((raw as { id?: unknown }).id) === transitionId,
  ) as { validators?: { ruleKey?: unknown; parameters?: { key?: unknown; disabled?: unknown } }[] } | undefined;
  return Boolean(
    transition?.validators?.some(
      (validator) =>
        validator.ruleKey === "forge:expression-validator" &&
        validator.parameters?.key === extension &&
        (validator.parameters.disabled === undefined || validator.parameters.disabled === "false"),
    ),
  );
}

for (const recorded of RECORDED_CHAINS)
  test(`setup chain: recorded fixture ${recorded.file}`, async () => {
    await assertRecordedChain({
      title: `recorded fixture ${recorded.file}`,
      world: recorded.options,
      expectWorkflowUpdate: 1,
    });
  });

interface ClockAnswer {
  snapshot: {
    hash: string;
    counts: Record<string, number>;
    results: number;
    flagged: number;
    measurements: number;
  };
  gate: { status: number; errorMessages: string[]; lotStatus: { id: string; name: string } };
  fit: Record<string, unknown>;
  fitAt: string;
}

const CLOCK_DATES = ["2027-01-05T00:00:00.000Z", "2027-02-03T23:59:00.000Z"] as const;

async function runClockCase(date: string): Promise<ClockAnswer> {
  mock.timers.enable({ apis: ["Date"], now: Date.parse(date) });
  try {
    return await buildClockAnswer(date);
  } finally {
    mock.timers.reset();
  }
}

async function buildClockAnswer(date: string): Promise<ClockAnswer> {
  assert.equal(new Date().toISOString(), date, "the whole chain runs on the mocked judging-window date");
  const world = createWorld({
    fixture: "team-managed-workflow.json",
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: "Done",
    payloadShape: "string",
    clock: () => date,
  });
  // With Date frozen, a lease wait would poll forever while another holder keeps the lease.
  // Advance the mocked clock by the wait budget on each failed acquire so the wait loop
  // reaches its deadline and fails fast with the lease message instead of hanging.
  const acquireLease = world.db.acquireLease.bind(world.db);
  world.db.acquireLease = async (site, name, owner, ttlSeconds) => {
    const acquired = await acquireLease(site, name, owner, ttlSeconds);
    if (!acquired) mock.timers.tick(LEASE_WAIT_MS);
    return acquired;
  };
  let prepared: ResolverReply | undefined;
  for (let attempt = 0; attempt < 12; attempt++) {
    prepared = await world.invokeAdmin("prepareStorage");
    if (prepared.ok) break;
  }
  assert.equal(prepared?.ok, true, prepared?.error);
  const bootstrap = await world.invokeAdmin("bootstrap");
  assert.equal(bootstrap.ok, true, bootstrap.error);
  const saved = await world.invokeAdmin("saveSettings", {
    settingsVersion: bootstrap.value!.settingsVersion,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: "Done",
  });
  assert.equal(saved.ok, true, saved.error);
  let created = await world.invokeAdmin("createSample", {
    sample: "mass-v3",
    projectId: PROJECT_ID,
  });
  assert.equal(created.ok, true, created.error);
  while (created.value && created.value.done !== true) {
    const operation = created.value.operation;
    assert.equal(typeof operation, "string");
    created = await world.invokeAdmin("createSample", { operation });
    assert.equal(created.ok, true, created.error);
  }
  const bootstrapped = await world.invokeAdmin("bootstrap");
  assert.equal(bootstrapped.ok, true, bootstrapped.error);
  const generation = (bootstrapped.value!.sample as { generation?: unknown }).generation;
  assert.equal(typeof generation, "string");
  const installed = await world.invokeAdmin("installReleaseGate");
  assert.equal(installed.ok, true, installed.error);
  assert.equal((installed.value as { installed?: unknown }).installed, true);
  const verified = await world.invokeAdmin("verifyReleaseGate", {
    generation,
    projectId: PROJECT_ID,
    issueTypeId: TASK_ISSUE_TYPE_ID,
    releaseStatus: "Done",
  });
  assert.equal(verified.ok, true, verified.error);
  assert.equal((verified.value as { verified?: unknown }).verified, true);
  const records = await world.db.listRecords(SITE);
  const failure = records.find(
    (entry) =>
      entry.record.kind === "calibration" &&
      entry.record.data.id === SAMPLES["mass-v3"].failureId,
  );
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(failure?.issueId && lot?.issueId);
  const panelReply = await world.invokeLab(
    "panelSnapshot",
    {},
    { project: { id: PROJECT_ID }, issue: { id: failure.issueId } },
    MEMBER_ACCOUNT,
  );
  assert.equal(panelReply.ok, true, panelReply.error);
  const panel = panelReply.value as unknown as PanelLike;
  assert.deepEqual(panel.report.counts, BASELINE_COUNTS);
  assert.equal(panel.report.results.length, BASELINE_RESULTS);
  assert.equal(panel.report.results.filter(flagged).length, BASELINE_FLAGGED);
  assert.equal(panel.lab.measurements.length, BASELINE_MEASUREMENTS);
  const transition = world.guardedTransitions[0];
  const refusal = await world.releasePost(lot.issueId, transition.id);
  const errorMessages = JSON.parse(await refusal.text()).errorMessages as string[];
  assert.equal(refusal.status, 400);
  assert.deepEqual(errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
  const lotStatus = world.issueStatus(lot.issueId);
  assert.deepEqual(lotStatus, { id: HELD_STATUS_ID, name: "Held" });
  const fit = (await world.actions(
    "check_fit_for_use",
    { instrumentId: "BAL-01" },
    SITE,
  )) as unknown as Record<string, unknown>;
  assert.equal(fit.at, date);
  assert.equal(fit.refused, true);
  const fitAnswer = { ...fit };
  delete fitAnswer.at;
  return {
    snapshot: {
      hash: panel.report.hash,
      counts: panel.report.counts as unknown as Record<string, number>,
      results: panel.report.results.length,
      flagged: panel.report.results.filter(flagged).length,
      measurements: panel.lab.measurements.length,
    },
    gate: { status: refusal.status, errorMessages, lotStatus },
    fit: fitAnswer,
    fitAt: String(fit.at),
  };
}


const SIGNER_ACCOUNT = "account-signer";
const J569_PROPERTY_KEYS = [
  "asfound",
  "asfound-lookback",
  "asfound-containment",
  "asfound-notice",
  "asfound-notice-withdrawal",
  "asfound-event",
  "asfound-event-setup",
  "asfound-check-proposal",
];
const SECOND_RUN_OPTIONS: WorldOptions = {
  fixture: "team-managed-workflow.json",
  projectId: PROJECT_ID,
  issueTypeId: TASK_ISSUE_TYPE_ID,
  projectShape: "standard",
  linkShape: "standard",
  releaseStatus: "Done",
  payloadShape: "string",
};

const MULTI_TRANSITION_FIXTURE = "several-done-statuses.json";

function fixtureChainOptions(file: string): WorldOptions {
  const fixture = loadFixture<WorkflowFixtureFile>(file);
  return {
    fixture: file,
    projectId: fixture.input.projectId,
    issueTypeId: fixture.input.issueTypeId,
    projectShape: "standard",
    linkShape: "standard",
    releaseStatus: fixture.input.releaseStatus,
    additionalReleaseStatuses: fixture.input.additionalReleaseStatuses,
    payloadShape: hasNumericIds(fixture) ? "numeric" : "string",
  };
}

const MULTI_TRANSITION_OPTIONS: WorldOptions = fixtureChainOptions(MULTI_TRANSITION_FIXTURE);

function earlierStopMessage(count: number, example = "OPS-60001"): string {
  return `This space holds Containment sample work items from an earlier installation (${count}, for example ${example}). Delete them or choose an empty software space, then run guided setup again.`;
}

function ambiguousStopMessage(count: number, example: string): string {
  return `This space holds ${count} sample-labeled ${count === 1 ? "work item" : "work items"} whose Containment identity could not be verified (for example ${example}). Inspect ${count === 1 ? "it" : "them"} in Jira or choose another space, then run guided setup again.`;
}

function ambiguousNote(count: number): string {
  return ` ${count} other sample-labeled ${count === 1 ? "work item" : "work items"} could not be verified; inspect ${count === 1 ? "it" : "them"} in Jira or choose another space.`;
}

function rawTransitionGateCount(world: World, raw: Record<string, unknown>): number {
  let count = 0;
  for (const rawValidator of (raw.validators as Record<string, unknown>[] | undefined) ?? []) {
    const params = rawValidator.parameters as { key?: unknown; disabled?: unknown } | undefined;
    if (
      rawValidator.ruleKey === "forge:expression-validator" &&
      params?.key === workflowExtension(world.fixture.input) &&
      (params.disabled === undefined || params.disabled === "false")
    )
      count += 1;
  }
  return count;
}

function enabledGateValidators(world: World): number {
  let count = 0;
  for (const workflow of world.state.workflowInventory.workflows ?? [])
    for (const raw of (workflow.transitions as Record<string, unknown>[] | undefined) ?? [])
      count += rawTransitionGateCount(world, raw);
  return count;
}

function enabledGateValidatorsOn(world: World, transitionId: string): number {
  let count = 0;
  for (const workflow of world.state.workflowInventory.workflows ?? [])
    for (const raw of (workflow.transitions as Record<string, unknown>[] | undefined) ?? [])
      if (String(raw.id) === transitionId) count += rawTransitionGateCount(world, raw);
  return count;
}

function assertGatesOnGuardedTransitions(world: World, expected: number): void {
  assert.ok(world.guardedTransitions.length > 0, "the world has a guarded release transition");
  for (const transition of world.guardedTransitions)
    assert.equal(
      enabledGateValidatorsOn(world, transition.id),
      expected,
      `guarded transition ${transition.id} has ${expected} enabled Containment validator(s)`,
    );
  assert.equal(
    enabledGateValidators(world),
    expected * world.guardedTransitions.length,
    "enabled Containment validators sit exactly on the world's guarded transitions",
  );
}

function stripGateValidators(world: World): void {
  const extension = workflowExtension(world.fixture.input);
  for (const workflow of world.state.workflowInventory.workflows ?? []) {
    for (const raw of (workflow.transitions as Record<string, unknown>[] | undefined) ?? []) {
      const validators = raw.validators as Record<string, unknown>[] | undefined;
      if (!Array.isArray(validators)) continue;
      raw.validators = validators.filter((entry) => {
        if (entry.ruleKey !== "forge:expression-validator") return true;
        const params = entry.parameters as { key?: unknown } | undefined;
        return params?.key !== extension;
      });
    }
  }
}

function sampleIssues(world: World): FakeIssue[] {
  return [...world.issues.values()].filter((issue) =>
    issue.fields.labels.includes("asfound-sample-v1"),
  );
}

function isReadOnlyCall(call: RecordedCall): boolean {
  if (call.method === "GET") return true;
  return (
    call.method === "POST" &&
    [
      "/rest/api/3/search/jql",
      "/rest/api/3/workflows",
      "/rest/api/3/workflows/update/validation",
    ].includes(basePath(call.path))
  );
}

function writeCalls(calls: readonly RecordedCall[]): RecordedCall[] {
  return calls.filter((call) => !isReadOnlyCall(call));
}

function isAppPropertyCall(call: RecordedCall): boolean {
  return basePath(call.path).startsWith("/rest/forge/1/app/properties");
}

function issueOrWorkflowWrites(calls: readonly RecordedCall[]): RecordedCall[] {
  return writeCalls(calls).filter((call) => !isAppPropertyCall(call));
}

function appPropertyWrites(calls: readonly RecordedCall[]): RecordedCall[] {
  return writeCalls(calls).filter(isAppPropertyCall);
}

function snapshotIssue(issue: FakeIssue) {
  return {
    id: issue.id,
    key: issue.key,
    summary: issue.fields.summary,
    status: { ...issue.fields.status },
    labels: [...issue.fields.labels].sort(),
    description: structuredClone(issue.fields.description),
    issuelinks: structuredClone(issue.fields.issuelinks),
    comments: structuredClone(issue._comments),
    properties: Object.fromEntries(
      [...issue._props.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, value]) => [key, JSON.parse(JSON.stringify(value)) as unknown]),
    ),
  };
}

function snapshotIssues(world: World) {
  return [...world.issues.values()]
    .map(snapshotIssue)
    .sort((left, right) => left.key.localeCompare(right.key));
}

function snapshotSampleIssues(world: World) {
  return sampleIssues(world)
    .map(snapshotIssue)
    .sort((left, right) => left.key.localeCompare(right.key));
}

function isStandaloneNotice(issue: FakeIssue): boolean {
  const labels = issue.fields.labels;
  return (
    labels.includes("asfound-draft-notice") &&
    labels.some((label) => /^asfound-notice-[a-f0-9]{24}$/.test(label)) &&
    issue._props.has("asfound-notice")
  );
}

function earlierBlockingIssues(world: World): FakeIssue[] {
  return sampleIssues(world).filter((issue) => !isStandaloneNotice(issue));
}

function earlierExpectation(world: World): string {
  const blocking = earlierBlockingIssues(world);
  assert.ok(blocking.length > 0, "an earlier Containment sample item exists");
  return earlierStopMessage(blocking.length, blocking[0].key);
}

interface SecondRunConfig {
  projectId: string;
  issueTypeId: string;
  linkTypeId: string;
  releaseStatus: string;
  additional?: string[];
  startStatus: { id: string; name: string };
  done: TransitionInfo;
}

function secondRunConfig(world: World): SecondRunConfig {
  const releaseStatus = world.options.releaseStatus.trim().toLowerCase();
  const done = world.guardedTransitions.find(
    (transition) => transition.to.name.trim().toLowerCase() === releaseStatus,
  );
  assert.ok(done, "the world has a guarded transition into its configured release status");
  return {
    projectId: world.options.projectId,
    issueTypeId: world.options.issueTypeId,
    linkTypeId: LINK_TYPE_ID,
    releaseStatus: world.options.releaseStatus,
    additional: world.options.additionalReleaseStatuses,
    startStatus: world.startStatus,
    done,
  };
}

function configureSecondRun(page: AdminPage, config: SecondRunConfig): Promise<void> {
  return configureAdmin(page, {
    projectId: config.projectId,
    issueTypeId: config.issueTypeId,
    linkTypeId: config.linkTypeId,
    releaseStatus: config.releaseStatus,
    additional: config.additional,
  });
}

async function freshGuidedPage(world: World): Promise<AdminPage> {
  const page = await launchAdmin(world);
  assertStoragePreparation(page);
  await configureSecondRun(page, secondRunConfig(world));
  return page;
}

const lotConfirmationBundle = build({
  entryPoints: ["ui/src/main.tsx"],
  bundle: true,
  write: false,
  format: "iife",
  loader: { ".css": "empty" },
  plugins: [{
    name: "local-lot-bridge",
    setup(plugin) {
      plugin.onResolve({ filter: /^@forge\/bridge(?:\/realtime)?$/ }, () => ({
        path: "bridge",
        namespace: "fixture",
      }));
      plugin.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        contents: `
          export const invoke = (...args) => window.testBridge.invoke(...args);
          export const view = { theme: { enable: async () => {} }, getContext: window.testBridge.getContext };
          export const router = {}, requestJira = async () => {}, requestTeamworkGraph = async () => {};
          export const Jira = { Project: "project" };
        export const realtime = { subscribe: async (...args) => window.testBridge.subscribe(...args), publish: async () => ({}) };
        `,
      }));
    },
  }],
});

async function openFixtureNotebook(world: World, actor: string, issue?: string, options: {
  substitute?: { name: string; reply: ResolverReply };
  refresh?: (read: number) => Promise<ResolverReply | undefined>;
} = {}) {
  const dom = new JSDOM('<div id="root"></div>', { runScripts: "outside-only", url: "http://localhost" });
  windows.push(dom);
  const document = dom.window.document;
  const extension = { project: { id: world.options.projectId }, ...(issue ? { issue: { id: issue } } : {}) };
  const calls: { name: string; payload: Record<string, unknown>; reply: ResolverReply }[] = [];
  let reads = 0;
  let invalidate!: () => void;
  const { substitute } = options;
  if (substitute) {
    const setTimeout = dom.window.setTimeout.bind(dom.window);
    dom.window.setTimeout = (handler, timeout, ...args) =>
      setTimeout(handler, timeout && timeout >= 1000 && timeout <= 30_000 ? 0 : timeout, ...args);
  }
  Object.assign(dom.window, {
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    testBridge: {
      getContext: async () => ({ extension, moduleKey: issue ? "asfound-lookback" : "asfound-lab" }),
      async subscribe(_channel: string, onChange: () => void) {
        invalidate = onChange;
        return { async unsubscribe() {} };
      },
      async invoke(name: string, payload: Record<string, unknown> = {}) {
        const replacement = name === "panelSnapshot" ? await options.refresh?.(++reads) : undefined;
        const reply = substitute?.name === name ? substitute.reply
          : replacement ?? await world.invokeLab(name, payload, extension, actor);
        calls.push({ name, payload, reply });
        return structuredClone(reply);
      },
    },
  });
  dom.window.eval((await lotConfirmationBundle).outputFiles[0].text);
  const ready = (check: () => void) => waitFor(check, { container: document.body, timeout: 5000 });
  const click = async (name: string, role = "button") => {
    const element = await waitFor(() => {
      const button = getByRole(document.body, role, { name });
      assert.notEqual(button.getAttribute("aria-disabled"), "true");
      assert.equal((button as HTMLButtonElement).disabled, false);
      return button;
    }, { container: document.body, timeout: 5000 });
    element.click();
  };
  return { dom, document, extension, calls, ready, click, invalidate: () => invalidate() };
}

for (const [sample, lotId] of [["mass-v3", "GP-26Q4"], ["thermal", "ST-2610"]] as const) {
  if (!SELECTABLE_SAMPLES.includes(sample)) continue;
  test(`RC-08: ${sample} lot confirmation follows the refreshed source`, async () => {
    const world = createWorld({ ...SECOND_RUN_OPTIONS });
    const page = await freshGuidedPage(world);
    if (sample === "mass-v3") {
      await runGuidedSetup(page);
      assert.deepEqual(railStates(page.document), ["Done", "Done", "Done", "Done"]);
    }
    fireEvent.submit(page.document.getElementById("settings-form")!);
    await page.settled();
    assert.equal(page.document.getElementById("status")!.textContent, "Settings saved.");
    if (sample === "thermal") {
      fireEvent.change(page.document.getElementById("sample-choice")!, { target: { value: sample } });
      page.document.getElementById("create")!.click();
      await page.settled();
      const installed = await world.invokeAdmin("installReleaseGate");
      assert.equal(installed.value?.installed, true, installed.error);
    }
    const records = await world.db.listRecords(SITE);
    const issueId = (id: string) => {
      const record = records.find(({ record }) => record.data.id === id);
      assert.ok(record?.issueId, id);
      return record.issueId;
    };
    const sourceId = SAMPLES[sample].failureId;
    const holdConfirmed = "Hold recorded for this source. Release needs second-person approval.";
    const approvalConfirmed = "Second-person approval recorded for this source. Release needs current approval of every outstanding cause.";
    const readFailed = "The change was saved, but the refreshed lot could not be read. Refresh before relying on this lot.";

    const source = (reply: ResolverReply) => {
      assert.equal(reply.ok, true, reply.error);
      const lot = reply.value?.lotContext as LotContext;
      const entry = lot.sources.find(({ calibrationId }) => calibrationId === sourceId);
      assert.ok(entry);
      return { lot, entry };
    };
    async function step(
      target: string,
      verb: "Hold" | "Repair hold" | "Approve release",
      expected: LotContext["approval"],
      substitute?: ResolverReply,
      recovery?: "failed" | "delayed",
    ) {
      const approving = verb === "Approve release";
      const action = approving ? "signRelease" : "holdLot";
      const actor = approving ? SIGNER_ACCOUNT : MEMBER_ACCOUNT;
      let finish!: () => void;
      let started = false;
      const { dom, document, extension, calls, ready, click } = await openFixtureNotebook(world, actor, issueId(target), {
        substitute: substitute && { name: action, reply: substitute },
        async refresh(read) {
          if (read !== 2) return;
          started = true;
          if (recovery === "failed") return { ok: false, error: "The requested evidence is unavailable." };
          if (recovery === "delayed") await new Promise<void>((resolve) => { finish = resolve; });
        },
      });
      try {
        const label = `${verb} for ${sourceId} on lot ${target}`;
        await click(label);
        const message = substitute ? PLATFORM_WRITE_ERROR
          : recovery === "failed" ? readFailed : approving ? approvalConfirmed : holdConfirmed;
        if (recovery === "delayed") {
          await ready(() => assert.ok(started));
          assert.ok(!document.body.textContent!.includes(message));
          assert.deepEqual(calls.map(({ name }) => name), ["panelSnapshot", action]);
          finish();
        }
        await ready(() => assert.match(document.body.textContent!, /Hold recorded for this source|Second-person approval recorded for this source|Saved\. The refreshed lot|Forge did not confirm this action|The change was saved, but the refreshed lot/));
        const status = document.body.textContent!;
        const expectedCalls = ["panelSnapshot", action, "panelSnapshot"];
        if (recovery === "failed") {
          assert.equal(calls[2].reply.ok, false);
          await click("Retry");
          await ready(() => assert.ok(document.body.textContent!.includes("A different person needs to approve this source.")));
          expectedCalls.push("panelSnapshot");
        }
        assert.deepEqual(calls.map(({ name }) => name), expectedCalls);
        const [before, write] = calls;
        const after = calls.at(-1)!;
        assert.equal(write.reply.ok, true, write.reply.error);
        const current = source(after.reply);
        assert.equal(current.lot.revision, source(before.reply).lot.revision);
        assert.equal(current.entry.hash, write.payload.hash);
        assert.equal(current.entry.approval, expected);
        assert.equal(current.entry.heldSource, true);
        assert.equal(current.entry.approvedSource, expected === "current");
        if (substitute) {
          assert.equal(source(before.reply).entry.approval, expected);
          assert.deepEqual(source(await world.invokeLab("panelSnapshot", {}, extension, actor)), current);
          const button = getByRole(document.body, "button", { name: label }) as HTMLButtonElement;
          assert.equal(button.disabled, false);
          assert.equal(button.getAttribute("aria-disabled"), "false");
          assert.deepEqual(calls.map(({ name }) => name), ["panelSnapshot", action, "panelSnapshot"]);
        }
        return { receipt: write.reply, hash: write.payload.hash, status, message };
      } finally {
        dom.window.close();
      }
    }

    const hold = await step(sample === "mass-v3" ? "GP-26Q2" : lotId, "Hold", "awaiting", undefined, "failed");
    const old = await step(lotId, "Approve release", "current");
    assert.deepEqual(old.receipt, { ok: true, value: { lotId, held: true, approved: true } });
    const lab = await openFixtureNotebook(world, MEMBER_ACCOUNT);
    await lab.click("CSV import", "tab");
    if (sample === "mass-v3") {
      await lab.click("Load corrected export");
    } else {
      const rows = (await labMeasurements(world)).filter(({ id }) => id === "AC1-13" || id === "AC2-05");
      assert.equal(rows.length, 2);
      const contents = await waitFor(() => getByLabelText(lab.document.body, "CSV contents"),
        { container: lab.document.body });
      fireEvent.change(contents, {
        target: { value: ["id,instrumentId,at,value,lot", ...rows.map(({ id, instrumentId, at, lot }) =>
          [id, instrumentId, at, 122.5, lot].join(","))].join("\n") },
      });
    }
    await lab.click("Preview import");
    await lab.click("Import 2 measurements");
    await lab.ready(() => assert.ok(lab.document.body.textContent?.includes("Saved.")));
    assert.equal(lab.calls.filter(({ name }) => name === "saveMeasurements").length, 1);
    const saved = new Map((await labMeasurements(world)).map(({ id, value }) => [id, value]));
    assert.deepEqual(sample === "mass-v3"
      ? [saved.get("GP-BAL01-03"), saved.get("GP-BAL01-20")]
      : [saved.get("AC1-13"), saved.get("AC2-05")],
    sample === "mass-v3" ? [100015, 100034] : [122.5, 122.5]);
    lab.dom.window.close();

    const stale = await step(lotId, "Repair hold", "stale", old.receipt);
    const repaired = await step(lotId, "Repair hold", "awaiting", undefined, "delayed");
    const awaiting = await step(lotId, "Approve release", "awaiting", old.receipt);
    const approved = await step(lotId, "Approve release", "current");
    assert.notEqual(stale.hash, old.hash);
    assert.equal(awaiting.hash, stale.hash);
    assert.deepEqual(approved.receipt, old.receipt);
    assert.deepEqual([stale, awaiting].map(({ status }) =>
      [status.includes(PLATFORM_WRITE_ERROR), status.includes(holdConfirmed),
        status.includes("Saved. The refreshed lot"), status.includes(approvalConfirmed)]),
    [[true, false, false, false], [true, false, false, false]]);
    for (const { status, message } of [hold, old, repaired, approved]) {
      assert.ok(status.includes(message), message);
      assert.ok(!status.includes(PLATFORM_WRITE_ERROR));
    }

    const target = issueId(lotId);
    let finishLateRead!: (reply: ResolverReply) => void;
    const release = await openFixtureNotebook(world, MEMBER_ACCOUNT, target, {
      async refresh(read) {
        if (read === 2) return { ok: false, error: "The requested evidence is unavailable." };
        if (read === 3) return new Promise<ResolverReply>((resolve) => { finishLateRead = resolve; });
      },
    });
    try {
      await release.ready(() => assert.ok(release.document.body.textContent!.includes("Current approval covers this source.")));
      const done = secondRunConfig(world).done;
      const start = world.calls.length;
      assert.equal((await world.releasePost(target, done.id)).status, 204);
      assert.equal(world.issueStatus(target).name, "Done");
      await release.click("Refresh");
      await release.ready(() => assert.ok(release.document.body.textContent!.includes("The requested evidence is unavailable.")));
      await release.click("Retry");
      await release.ready(() => assert.ok(finishLateRead));
      release.invalidate();
      await release.ready(() => assert.match(release.document.querySelector(".consequence")!.textContent!, /Jira status Done/));
      finishLateRead(release.calls[0].reply);
      await release.ready(() => assert.equal(release.calls.length, 4));
      await release.ready(() => assert.match(release.document.querySelector(".consequence")!.textContent!, /Jira status Done/));
      assert.deepEqual(release.calls.map(({ name }) => name), Array<string>(4).fill("panelSnapshot"));
      assert.deepEqual(release.calls.map(({ reply }) => reply.ok ? source(reply).lot.status : "Failed"),
        [source(release.calls[0].reply).lot.status, "Failed", "Done", source(release.calls[0].reply).lot.status]);
      assert.notEqual(source(release.calls[0].reply).lot.status, "Done");
      assert.equal(world.calls.slice(start).filter(({ method, path }) =>
        method === "POST" && basePath(path) === `/rest/api/3/issue/${target}/transitions`).length, 1);
    } finally {
      release.dom.window.close();
    }

    const failed = records.find(({ record }) => record.data.id === sourceId)!.record;
    assert.equal(failed.kind, "calibration");
    const changeCalibration = async (result: typeof failed.data.result, actor: string) => {
      const current = await world.invokeLab("labSnapshot", {}, undefined, actor);
      assert.equal(current.ok, true, current.error);
      const saved = await world.invokeLab("saveRecord", {
        revision: current.value?.revision, record: { ...failed, data: { ...failed.data, result } },
      }, undefined, actor);
      assert.equal(saved.ok, true, saved.error);
    };
    await changeCalibration("pass", SIGNER_ACCOUNT);
    const cleared = await openFixtureNotebook(world, MEMBER_ACCOUNT, target, {
      async refresh(read) {
        if (read === 2) await changeCalibration(failed.data.result, SIGNER_ACCOUNT);
        return undefined;
      },
    });
    try {
      await cleared.click(`Clear stale hold from ${sourceId} on lot ${lotId}`);
      await cleared.ready(() => assert.ok(cleared.document.body.textContent!.includes("The evidence changed. Review the refreshed lot.")));
      assert.deepEqual(cleared.calls.map(({ name }) => name), ["panelSnapshot", "clearStaleHold", "panelSnapshot"]);
      const [before, write, after] = cleared.calls;
      assert.equal(source(before.reply).entry.clearable, true);
      assert.deepEqual(write.reply, { ok: true, value: { lotId, held: false } });
      assert.notEqual(source(after.reply).lot.revision, source(before.reply).lot.revision);
      assert.equal(source(after.reply).entry.heldSource, false);
      assert.equal(source(after.reply).entry.approvedSource, false);
      assert.ok(!cleared.document.body.textContent!.includes(PLATFORM_WRITE_ERROR));
    } finally {
      cleared.dom.window.close();
    }
    if (sample === "mass-v3") {
      const current = await memberPanel(world, issueId(sourceId));
      assert.deepEqual(world.issueStatus(target), secondRunConfig(world).done.to);
      assert.equal(current.containment.holds.find(({ lotId: id }) => id === lotId)?.held, false);
      const rail = walkthroughState(current, "panel");
      assert.ok(rail);
      assert.doesNotMatch(rail.steps.find(({ id }) => id === "refused")!.action,
        /Try the release transition|Complete the actual Jira release transition/,
        "WE-09: correcting before clearing must not instruct a repeat transition in Step 5");
    }
  });
}

async function memberPanel(world: World, calibrationIssueId: string) {
  const reply = await world.invokeLab(
    "panelSnapshot",
    {},
    { project: { id: world.options.projectId }, issue: { id: calibrationIssueId } },
    MEMBER_ACCOUNT,
  );
  assert.equal(reply.ok, true, reply.error);
  return reply.value as unknown as PanelData & {
    report: LookBackReport;
    revision: string;
    containment: ContainmentView;
  };
}

async function labMeasurements(
  world: World,
): Promise<Array<Record<string, unknown> & { id: string; value: number }>> {
  const snap = await world.invokeLab(
    "labSnapshot",
    {},
    { project: { id: world.options.projectId } },
    MEMBER_ACCOUNT,
  );
  assert.equal(snap.ok, true, snap.error);
  return (snap.value as {
    lab: { measurements: Array<Record<string, unknown> & { id: string; value: number }> };
  }).lab.measurements;
}

test("guided setup walkthrough preserves Jira Done after an early release and correction", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const page = await freshGuidedPage(world);
  await runGuidedSetup(page);
  assert.deepEqual(railStates(page.document), ["Done", "Done", "Done", "Done"]);
  const records = await world.db.listRecords(SITE);
  const failure = records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId);
  const lot = records.find(({ record }) => record.data.id === FIXTURE_HOLD_LOT);
  assert.ok(failure?.issueId && lot?.issueId);
  const project = { id: world.options.projectId };
  const extension = { project, issue: { id: failure.issueId } };
  const before = await memberPanel(world, failure.issueId);
  const evidence = { hash: before.report.hash, revision: before.revision };
  const signed = await world.invokeLab(
    "signRelease", { ...evidence, lotId: FIXTURE_HOLD_LOT }, extension, SIGNER_ACCOUNT,
  );
  assert.equal(signed.ok, true, signed.error);
  const done = secondRunConfig(world).done;
  assert.equal((await world.releasePost(lot.issueId, done.id)).status, 204);

  const measurements = await labMeasurements(world);
  const rows = MASS_V3_CORRECTIONS.map(([id, value]) => {
    const row = measurements.find((entry) => entry.id === id);
    assert.ok(row);
    return { ...row, value };
  });
  const saved = await world.invokeLab("saveMeasurements", { revision: before.revision, rows }, { project }, MEMBER_ACCOUNT);
  assert.equal(saved.ok, true, saved.error);
  assert.deepEqual(world.issueStatus(lot.issueId), { id: done.to.id, name: done.to.name });

  const reply = await world.invokeLab("panelSnapshot", {}, { project, issue: { id: lot.issueId } }, MEMBER_ACCOUNT);
  assert.equal(reply.ok, true, reply.error);
  const panel = reply.value as unknown as PanelData;
  assert.equal(panel.lotContext?.statusId, done.to.id);
  assert.equal(panel.lotContext?.sources.find(({ calibrationId }) => calibrationId === SAMPLES["mass-v3"].failureId)?.approval, "stale");
  const rail = walkthroughState(panel, "panel");
  assert.ok(rail);
  assert.notEqual(rail.steps.find(({ id }) => id === "reapproved")!.state, "done");
  assert.match(rail.headline!, /GP-26Q4 already reached its Jira release status.*Approval is stale/);
  assert.match(rail.nextAction, /failed Calibration's Look-back/);
  assert.doesNotMatch(rail.nextAction, /Try the release transition|Complete the actual Jira release transition/);
});

test("WE-09: clearing the stale hold before correcting does not ask Jira to repeat Done", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const page = await freshGuidedPage(world);
  await runGuidedSetup(page);
  const records = await world.db.listRecords(SITE);
  const failure = records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId);
  const lot = records.find(({ record }) => record.data.id === FIXTURE_HOLD_LOT);
  assert.ok(failure?.issueId && lot?.issueId);
  const failed = failure.record;
  assert.equal(failed.kind, "calibration");
  const project = { id: world.options.projectId };
  const extension = { project, issue: { id: failure.issueId } };
  const lotExtension = { project, issue: { id: lot.issueId } };
  const before = await memberPanel(world, failure.issueId);
  const signed = await world.invokeLab("signRelease", {
    hash: before.report.hash, revision: before.revision, lotId: FIXTURE_HOLD_LOT,
  }, extension, SIGNER_ACCOUNT);
  assert.equal(signed.ok, true, signed.error);
  const done = secondRunConfig(world).done;
  assert.equal((await world.releasePost(lot.issueId, done.id)).status, 204);

  const changeCalibration = async (result: typeof failed.data.result) => {
    const current = await world.invokeLab("labSnapshot", {}, { project }, SIGNER_ACCOUNT);
    assert.equal(current.ok, true, current.error);
    const changed = await world.invokeLab("saveRecord", {
      revision: current.value?.revision, record: { ...failed, data: { ...failed.data, result } },
    }, { project }, SIGNER_ACCOUNT);
    assert.equal(changed.ok, true, changed.error);
  };
  await changeCalibration("pass");
  const lotReply = await world.invokeLab("panelSnapshot", {}, lotExtension, MEMBER_ACCOUNT);
  assert.equal(lotReply.ok, true, lotReply.error);
  const context = (lotReply.value as unknown as PanelData).lotContext;
  assert.ok(context?.sources.find(({ calibrationId }) => calibrationId === failed.data.id)?.clearable);
  const cleared = await world.invokeLab("clearStaleHold", {
    lotId: FIXTURE_HOLD_LOT, calibrationIssueId: failure.issueId, revision: context.revision,
  }, lotExtension, MEMBER_ACCOUNT);
  assert.equal(cleared.ok, true, cleared.error);
  await changeCalibration(failed.data.result);

  const restored = await memberPanel(world, failure.issueId);
  const rows = MASS_V3_CORRECTIONS.map(([id, value]) => {
    const row = restored.lab.measurements.find((entry) => entry.id === id);
    assert.ok(row);
    return { ...row, value };
  });
  const saved = await world.invokeLab("saveMeasurements", { revision: restored.revision, rows }, { project }, MEMBER_ACCOUNT);
  assert.equal(saved.ok, true, saved.error);
  assert.deepEqual(world.issueStatus(lot.issueId), done.to);
  const corrected = await memberPanel(world, failure.issueId);
  assert.equal(corrected.containment.holds.find(({ lotId }) => lotId === FIXTURE_HOLD_LOT)?.held, false);
  const rail = walkthroughState(corrected, "panel");
  assert.ok(rail);
  const recovery = rail.recoveries.find(({ deviation }) => deviation === "corrected-before-approval");
  assert.ok(recovery);
  assert.doesNotMatch(recovery.next, /Try the release transition|Complete the actual Jira release transition/);
  assert.doesNotMatch(rail.steps.find(({ id }) => id === "refused")!.action,
    /Try the release transition|Complete the actual Jira release transition/);
});

async function heroRun(
  world: World,
  onset: "complete" | "interrupt" = "complete",
): Promise<{ noticeId: string; noticeKey: string; edited: unknown }> {
  const records = await world.db.listRecords(SITE);
  const failure = records.find(
    (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES["mass-v3"].failureId,
  );
  const lotQ4 = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(failure?.issueId && failure.issueKey, "failure calibration is mapped");
  assert.ok(lotQ4?.issueId, "held lot is mapped");
  const failureIssueId = failure.issueId;
  const lotIssueId = lotQ4.issueId;
  const failExt = { project: { id: world.options.projectId }, issue: { id: failureIssueId } };
  let panel = await memberPanel(world, failureIssueId);
  const baseHash = panel.report.hash;
  const baseRev = panel.revision;

  const drafted = await world.invokeLab(
    "draftNotice",
    { lotId: "GP-26Q2", hash: baseHash, revision: baseRev },
    failExt,
    MEMBER_ACCOUNT,
  );
  assert.equal(drafted.ok, true, drafted.error);
  const noticeId = (drafted.value as { noticeIssueId: string }).noticeIssueId;
  const edited = {
    type: "doc",
    version: 1,
    content: [
      { type: "paragraph", content: [{ type: "text", text: "Quality manager edit to the unsent notice draft" }] },
    ],
  };
  const editReply = await world.userTransport(`/rest/api/3/issue/${noticeId}`, {
    method: "PUT",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ fields: { description: edited } }),
  });
  assert.equal(editReply.status, 204, "the human edit to the draft description is saved");

  const signed = await world.invokeLab(
    "signRelease",
    { lotId: FIXTURE_HOLD_LOT, hash: baseHash, revision: baseRev },
    failExt,
    SIGNER_ACCOUNT,
  );
  assert.equal(signed.ok, true, signed.error);

  const lab = await labMeasurements(world);
  const m03 = lab.find((row) => row.id === "GP-BAL01-03");
  const m20 = lab.find((row) => row.id === "GP-BAL01-20");
  assert.ok(m03 && m20, "correction rows exist");
  const saved = await world.invokeLab(
    "saveMeasurements",
    { revision: baseRev, rows: [{ ...m03, value: m20.value }, { ...m20, value: m03.value }] },
    { project: { id: world.options.projectId } },
    MEMBER_ACCOUNT,
  );
  assert.equal(saved.ok, true, saved.error);

  panel = await memberPanel(world, failureIssueId);
  const corrHash = panel.report.hash;
  const corrRev = panel.revision;
  assert.notEqual(corrHash, baseHash);
  const done = secondRunConfig(world).done;
  const refusal = await world.releasePost(lotIssueId, done.id);
  assert.equal(refusal.status, 400);
  assert.deepEqual(
    JSON.parse(await refusal.text()).errorMessages,
    [NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"]],
  );

  const withdrawn = await world.invokeLab(
    "withdrawNotice",
    { lotId: "GP-26Q2", noticeIssueId: noticeId, hash: corrHash, revision: corrRev },
    failExt,
    MEMBER_ACCOUNT,
  );
  assert.equal(withdrawn.ok, true, withdrawn.error);

  const repaired = await world.invokeLab(
    "holdLot",
    { lotId: FIXTURE_HOLD_LOT, hash: corrHash, revision: corrRev },
    failExt,
    MEMBER_ACCOUNT,
  );
  assert.equal(repaired.ok, true, repaired.error);
  const resigned = await world.invokeLab(
    "signRelease",
    { lotId: FIXTURE_HOLD_LOT, hash: corrHash, revision: corrRev },
    failExt,
    SIGNER_ACCOUNT,
  );
  assert.equal(resigned.ok, true, resigned.error);
  const released = await world.releasePost(lotIssueId, done.id);
  assert.equal(released.status, 204);
  assert.deepEqual(world.issueStatus(lotIssueId), { id: done.to.id, name: done.to.name });

  panel = await memberPanel(world, failureIssueId);
  const candidatesReply = await world.invokeLab("onsetCandidates", {}, failExt, MEMBER_ACCOUNT);
  assert.equal(candidatesReply.ok, true, candidatesReply.error);
  const candidates = (candidatesReply.value as {
    onsetCandidates: Array<{ date: string; issueKey: string; fingerprint?: string }>;
  }).onsetCandidates;
  const july = candidates.find(
    (entry) => entry.date === MASS_V3_JULY_ONSET && typeof entry.fingerprint === "string",
  );
  assert.ok(july?.fingerprint, "14 July onset candidate");
  const proposed = await world.invokeLab(
    "proposeOnset",
    { revision: panel.revision, issueKey: july.issueKey, rationale: "Audit date", fingerprint: july.fingerprint },
    failExt,
    MEMBER_ACCOUNT,
  );
  assert.equal(proposed.ok, true, proposed.error);
  const generation = (proposed.value as { proposal: { generation: string } }).proposal.generation;
  const approve = () =>
    world.invokeLab(
      "approveOnset",
      { revision: panel.revision, generation },
      failExt,
      SIGNER_ACCOUNT,
    );
  let approved = await approve();
  assert.equal(approved.ok, true, approved.error);
  if (onset === "complete") {
    // The production Look-back UI repeats approveOnset while it reports pending.
    let retries = 0;
    while ((approved.value as { pending?: unknown }).pending) {
      retries += 1;
      assert.ok(retries <= 3, "onset approval finishes within the retry loop");
      approved = await approve();
      assert.equal(approved.ok, true, approved.error);
    }
    assert.equal((approved.value as { pending?: unknown }).pending, undefined);
    assert.deepEqual(
      world.issueStatus(lotIssueId),
      { id: HELD_STATUS_ID, name: "Held" },
      "completed onset approval moves the sample lot to Held",
    );
  } else {
    assert.equal((approved.value as { pending?: unknown }).pending, true);
    assert.deepEqual(
      world.issueStatus(lotIssueId),
      { id: done.to.id, name: done.to.name },
      "an interrupted onset approval leaves the sample lot at Done",
    );
  }
  const finalPanel = await memberPanel(world, failureIssueId);
  assert.deepEqual(finalPanel.report.counts, {
    "still conforms": 54,
    "now fails": 4,
    indeterminate: 7,
    "not made worse": 0,
    "not accepted at release": 0,
  });
  assert.equal(finalPanel.report.results.filter(flagged).length, 11);
  const notice = world.issues.get(noticeId);
  assert.ok(notice, "the withdrawn notice draft is in Jira");
  return { noticeId, noticeKey: notice.key, edited };
}

test("WE-05: saved-onset Lab save and reopen check Jira after the lot was released", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const page = await freshGuidedPage(world);
  await runGuidedSetup(page);
  await heroRun(world);

  const records = await world.db.listRecords(SITE);
  const failure = records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId);
  const lot = records.find(({ record }) => record.data.id === FIXTURE_HOLD_LOT);
  assert.ok(failure?.issueId && lot?.issueId);
  const project = { id: world.options.projectId };
  const extension = { project, issue: { id: failure.issueId } };
  const done = secondRunConfig(world).done;
  const before = await memberPanel(world, failure.issueId);
  assert.equal(before.report.pinnedOnset, MASS_V3_JULY_ONSET);
  const signed = await world.invokeLab("signRelease", {
    lotId: FIXTURE_HOLD_LOT, hash: before.report.hash, revision: before.revision,
  }, extension, SIGNER_ACCOUNT);
  assert.equal(signed.ok, true, signed.error);
  assert.equal((await world.releasePost(lot.issueId, done.id)).status, 204);

  const measurements = await labMeasurements(world);
  const rows = MASS_V3_ONSET_CORRECTIONS.map(([id, value]) => {
    const row = measurements.find((entry) => entry.id === id);
    assert.ok(row);
    return { ...row, value };
  });
  const saved = await world.invokeLab("saveMeasurements", { revision: before.revision, rows }, { project }, MEMBER_ACCOUNT);
  assert.equal(saved.ok, true, saved.error);
  const corrected = await memberPanel(world, failure.issueId);
  const stale = corrected.containment.holds.find(({ lotId }) => lotId === FIXTURE_HOLD_LOT);
  assert.equal(stale?.released, true);
  assert.equal(stale?.gate, "stale");

  const evidence = { lotId: FIXTURE_HOLD_LOT, hash: corrected.report.hash, revision: corrected.revision };
  const repair = await world.invokeLab("holdLot", evidence, extension, MEMBER_ACCOUNT);
  assert.equal(repair.ok, true, repair.error);
  const renewed = await world.invokeLab("signRelease", evidence, extension, SIGNER_ACCOUNT);
  assert.equal(renewed.ok, true, renewed.error);
  assert.equal((await world.releasePost(lot.issueId, done.id)).status, 204);
  const released = await memberPanel(world, failure.issueId);
  const approved = released.containment.holds.find(({ lotId }) => lotId === FIXTURE_HOLD_LOT);
  assert.equal(approved?.released, true);
  assert.equal(approved?.gate, "approved");

  const reopened = await world.invokeLab("labSnapshot", {}, { project }, MEMBER_ACCOUNT);
  assert.equal(reopened.ok, true, reopened.error);
  for (const [label, reply] of [["save", saved], ["reopen", reopened]] as const) {
    const rail = walkthroughState(reply.value as unknown as LabView, "lab");
    assert.ok(rail, label);
    assert.match(rail.nextAction, /The saved-onset exchange is applied/, label);
    assert.match(rail.nextAction, /calibration.*check.*Jira status/i, label);
    assert.match(rail.nextAction, /Propose restoring the unpinned assessment.*Approve restoration/, label);
    assert.doesNotMatch(rail.nextAction, /approve and release|release transition/i, label);
  }
});

test("WE-06: an older withdrawal cannot complete a replacement notice with a lost acknowledgement", async (t) => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const page = await freshGuidedPage(world);
  await runGuidedSetup(page);

  const records = await world.db.listRecords(SITE);
  const failure = records.find(({ record }) => record.data.id === SAMPLES["mass-v3"].failureId);
  const lot = records.find(({ record }) => record.data.id === FIXTURE_HOLD_LOT);
  assert.ok(failure?.issueId && lot?.issueId);
  const project = { id: world.options.projectId };
  const extension = { project, issue: { id: failure.issueId } };
  const panel = () => memberPanel(world, failure.issueId!);
  const before = await panel();
  const original = MASS_V3_CORRECTIONS.map(([id]) => {
    const row = before.lab.measurements.find((entry) => entry.id === id);
    assert.ok(row);
    return row;
  });
  const corrected = original.map((row, i) => ({ ...row, value: MASS_V3_CORRECTIONS[i][1] }));
  const save = async (revision: string, rows: typeof original) => {
    const reply = await world.invokeLab("saveMeasurements", { revision, rows }, { project }, MEMBER_ACCOUNT);
    assert.equal(reply.ok, true, reply.error);
  };
  const notice = (view: Awaited<ReturnType<typeof panel>>) =>
    view.containment.holds.find(({ lotId }) => lotId === "GP-26Q2");
  const evidence = (view: Awaited<ReturnType<typeof panel>>) =>
    ({ hash: view.report.hash, revision: view.revision });
  const firstDraft = await world.invokeLab("draftNotice", { ...evidence(before), lotId: "GP-26Q2" }, extension, MEMBER_ACCOUNT);
  assert.equal(firstDraft.ok, true, firstDraft.error);
  const firstNoticeId = (firstDraft.value as { noticeIssueId: string }).noticeIssueId;
  const sign = await world.invokeLab("signRelease", { ...evidence(before), lotId: FIXTURE_HOLD_LOT }, extension, SIGNER_ACCOUNT);
  assert.equal(sign.ok, true, sign.error);
  await save(before.revision, corrected);

  const firstCorrection = await panel();
  const firstWithdrawal = await world.invokeLab("withdrawNotice", {
    ...evidence(firstCorrection), lotId: "GP-26Q2", noticeIssueId: firstNoticeId,
  }, extension, MEMBER_ACCOUNT);
  assert.equal(firstWithdrawal.ok, true, firstWithdrawal.error);
  await t.test("WE-13: the only receipt with a missing marker offers reconciliation without draft actions", async () => {
    const draft = world.issues.get(firstNoticeId);
    assert.ok(draft);
    const labels = draft.fields.labels;
    draft.fields.labels = labels.filter((label) => label !== "asfound-notice-withdrawn");
    const { dom, document, ready } = await openFixtureNotebook(world, MEMBER_ACCOUNT, failure.issueId!);
    try {
      await ready(() => getByRole(document.body, "button", { name: `Open obsolete draft ${draft.key}` }));
      assert.ok(!document.querySelector('[aria-label="Draft notice for lot GP-26Q2"]'));
      assert.ok(![...document.querySelectorAll("button")].some(({ textContent }) =>
        textContent === `Withdraw draft ${draft.key}`));
      assert.match(document.body.textContent!, /restore.*asfound-notice-withdrawn/i);
    } finally {
      draft.fields.labels = labels;
      dom.window.close();
    }
  });
  await save(firstCorrection.revision, original);

  const restored = await panel();
  world.loseNextNoticeAck();
  const interrupted = await world.invokeLab("draftNotice", {
    ...evidence(restored), lotId: "GP-26Q2",
  }, extension, MEMBER_ACCOUNT);
  assert.equal(interrupted.ok, false);
  const replacement = sampleIssues(world).find(
    (issue) => issue.id !== firstNoticeId && issue._props.has("asfound-notice"),
  );
  assert.ok(replacement, "Jira stored the replacement before the acknowledgement was lost");

  async function checkInterruptedDraft() {
    const frame = await panel();
    assert.deepEqual(notice(frame)?.withdrawals?.map(({ issueId }) => issueId), [firstNoticeId]);
    assert.equal(notice(frame)?.noticeIssueId, undefined);
    assert.equal(frame.containment.historicalNoticeLots, undefined);
    const rail = walkthroughState(frame, "panel");
    assert.ok(rail);
    assert.notEqual(rail.withdrawalState, "done");
    assert.match(rail.nextAction, /Draft notice on GP-26Q2/);
    assert.doesNotMatch(rail.nextAction, /Resume notice/);
  }
  await t.test("WE-08: a lost acknowledgement keeps withdrawal unresolved while B is flagged", checkInterruptedDraft);

  async function releaseGuidance() {
    const { dom, document, ready } = await openFixtureNotebook(world, MEMBER_ACCOUNT, failure!.issueId!);
    try {
      await ready(() => getByRole(document.body, "region", { name: "Hero walkthrough" }));
      const rail = getByRole(document.body, "region", { name: "Hero walkthrough" });
      rail.querySelector("details")!.open = true;
      return {
        headline: rail.querySelector(".walkthrough-action")!.textContent!,
        notice: rail.querySelector('[data-step="refused"]')!.textContent!,
        renewal: rail.querySelector('[data-step="reapproved"]')!.textContent!,
      };
    } finally {
      dom.window.close();
    }
  }

  const holdEvidence = { ...evidence(restored), lotId: FIXTURE_HOLD_LOT };
  const repair = await world.invokeLab("holdLot", holdEvidence, extension, MEMBER_ACCOUNT);
  assert.equal(repair.ok, true, repair.error);
  const approve = await world.invokeLab("signRelease", holdEvidence, extension, SIGNER_ACCOUNT);
  assert.equal(approve.ok, true, approve.error);
  const done = secondRunConfig(world).done;
  const lotIssue = world.state.issues.get(lot.issueId);
  assert.ok(lotIssue);
  const originalStatus = lotIssue.fields.status;
  const beforeFirstRelease = await releaseGuidance();
  assert.equal((await world.releasePost(lot.issueId, done.id)).status, 204);
  await t.test("WE-12: Step 5 guides draft reconciliation before the first accepted transition", () => {
    assert.match(beforeFirstRelease.headline, /^Step 5 of 7: Review Customer B's notice.*Draft notice/);
    assert.match(beforeFirstRelease.notice, /Draft notice on GP-26Q2/);
    assert.doesNotMatch(beforeFirstRelease.notice, /refus/i);
  });
  await t.test("WE-08: the same interrupted replacement stays unresolved after Jira Done", checkInterruptedDraft);
  await save(restored.revision, corrected);

  const pending = await panel();
  assert.equal(pending.containment.holds.find(({ lotId }) => lotId === FIXTURE_HOLD_LOT)?.released, true);
  assert.deepEqual(pending.containment.historicalNoticeLots, ["GP-26Q2"]);
  assert.deepEqual(notice(pending)?.withdrawals?.map(({ issueId }) => issueId), [firstNoticeId]);
  const pendingRail = walkthroughState(pending, "panel");
  assert.ok(pendingRail);
  assert.notEqual(pendingRail.withdrawalState, "done");
  assert.match(pendingRail.nextAction, /Resume notice for GP-26Q2/);

  // Reopen the lot in the fixture to exercise a second real release from its prior status.
  lotIssue.fields.status = originalStatus;
  const beforeRefusal = await releaseGuidance();
  const refused = await world.releasePost(lot.issueId, done.id);
  assert.equal(refused.status, 400);
  assert.deepEqual(
    JSON.parse(await refused.text()).errorMessages,
    [NATIVE_RELEASE_REFUSAL_MESSAGES["approval-stale"]],
  );
  assert.deepEqual(lotIssue.fields.status, originalStatus);
  await t.test("WE-12: Step 5 asks the judge to observe the release outcome with stale evidence", () => {
    assert.match(beforeRefusal.headline, /^Step 5 of 7: Check release and review Customer B's notice/);
    assert.match(beforeRefusal.notice, /Check whether Jira refuses it/);
    assert.match(beforeRefusal.notice, /Resume notice for GP-26Q2/);
    assert.doesNotMatch(beforeRefusal.notice, /should be refused/);
  });

  const renewedEvidence = { ...evidence(pending), lotId: FIXTURE_HOLD_LOT };
  const repaired = await world.invokeLab("holdLot", renewedEvidence, extension, MEMBER_ACCOUNT);
  assert.equal(repaired.ok, true, repaired.error);
  const renewed = await world.invokeLab("signRelease", renewedEvidence, extension, SIGNER_ACCOUNT);
  assert.equal(renewed.ok, true, renewed.error);
  const beforeSecondRelease = await releaseGuidance();
  assert.equal((await world.releasePost(lot.issueId, done.id)).status, 204);
  await t.test("WE-12: Step 5 guides notice recovery before the second accepted transition", () => {
    assert.match(beforeSecondRelease.headline, /^Step 5 of 7: Review Customer B's notice.*Resume notice/);
    assert.match(beforeSecondRelease.notice, /Resume notice for GP-26Q2/);
    assert.doesNotMatch(beforeSecondRelease.notice, /refus/i);
    assert.match(beforeSecondRelease.renewal, /Complete the actual Jira release transition/);
  });

  const lotIssueId = lot.issueId;
  const calibrationIssueId = failure.issueId;
  const renderedWalkthrough = async (issueId: string, noticeResolved?: true) => {
    const { dom, document, calls, ready } = await openFixtureNotebook(world, MEMBER_ACCOUNT, issueId);
    try {
      await ready(() => getByRole(document.body, "region", { name: "Hero walkthrough" }));
      const rail = getByRole(document.body, "region", { name: "Hero walkthrough" });
      rail.querySelector("details")!.open = true;
      if (issueId === lotIssueId) {
        const snapshot = calls.find(({ name }) => name === "panelSnapshot")?.reply;
        assert.ok(snapshot?.ok, snapshot?.error);
        const data = snapshot.value as unknown as PanelData;
        assert.equal(data.lotContext?.statusId, done.to.id);
        const source = data.lotContext?.sources.find(({ calibrationId }) =>
          calibrationId === SAMPLES["mass-v3"].failureId);
        assert.ok(source);
        assert.equal(source.approval, "current");
        assert.equal(source.heroNoticeResolved, noticeResolved);
        assert.equal(Object.hasOwn(source, "heroNoticeResolved"), noticeResolved === true);
        assert.equal(data.containment, undefined, "the lot reply omits calibration containment details");
        assert.ok(!JSON.stringify(data).includes(replacement.key), "the lot reply omits the draft key");
        const open = getByRole(document.body, "button", { name: `Open source calibration ${source.issueKey}` });
        assert.equal((open as HTMLButtonElement).disabled, false);
        assert.ok(!document.body.textContent!.includes(replacement.key), "the lot panel omits the draft key");
      }
      return {
        action: rail.querySelector(".walkthrough-action")!.textContent!,
        approvalAction: rail.querySelector('[data-step="reapproved"] > p')!.textContent!,
        previewCurrent: rail.querySelector('[data-step="preview"]')!.getAttribute("aria-current") === "step",
      };
    } finally {
      dom.window.close();
    }
  };
  async function checkNoticeReview(action: RegExp) {
    const calibrationView = await renderedWalkthrough(calibrationIssueId);
    assert.match(calibrationView.action, action);
    const lotView = await renderedWalkthrough(lotIssueId);
    assert.match(lotView.action, /failed calibration|Open source calibration/i);
    assert.match(lotView.action, /notice/i);
    for (const view of [calibrationView, lotView]) {
      assert.equal(view.previewCurrent, false);
      assert.doesNotMatch(view.action, /choose the 14 July marker/i);
      assert.doesNotMatch(view.approvalAction, /choose the 14 July marker/i);
    }
  }
  await t.test("WE-07: released lot and calibration defer preview before notice recovery", async () => {
    await checkNoticeReview(/Resume notice for GP-26Q2/);
  });

  const recovery = await world.invokeLab("recoverNotice", {
    lotId: "GP-26Q2", revision: pending.revision,
  }, extension, MEMBER_ACCOUNT);
  assert.equal(recovery.ok, true, recovery.error);
  const recovered = await panel();
  assert.equal(recovered.containment.historicalNoticeLots, undefined);
  assert.equal(notice(recovered)?.obsoleteNotice?.issueId, replacement.id);
  assert.equal(notice(recovered)?.obsoleteNotice?.mayWithdraw, true);
  assert.equal(walkthroughState(recovered, "panel")?.withdrawalState, "current");
  await t.test("WE-07: released lot and calibration defer preview until the recovered draft is withdrawn", async () => {
    await checkNoticeReview(/Withdraw draft/);
  });

  await t.test("WE-08: an unavailable recovered replacement cannot be completed by an older receipt", async () => {
    world.state.issues.delete(replacement.id);
    try {
      const unavailable = await panel();
      assert.deepEqual(notice(unavailable)?.withdrawals?.map(({ issueId }) => issueId), [firstNoticeId]);
      assert.equal(notice(unavailable)?.obsoleteNotice, undefined);
      assert.ok(!JSON.stringify(unavailable).includes(replacement.key), "the view omits the unavailable draft key");
      const rail = walkthroughState(unavailable, "panel");
      assert.ok(rail);
      assert.notEqual(rail.withdrawalState, "done");
      assert.notEqual(rail.active, "preview");
    } finally {
      world.state.issues.set(replacement.id, replacement);
    }
  });

  const secondWithdrawal = await world.invokeLab("withdrawNotice", {
    ...evidence(recovered), lotId: "GP-26Q2", noticeIssueId: replacement.id,
  }, extension, MEMBER_ACCOUNT);
  assert.equal(secondWithdrawal.ok, true, secondWithdrawal.error);
  const withdrawn = await panel();
  assert.deepEqual(notice(withdrawn)?.withdrawals?.map(({ issueId }) => issueId), [firstNoticeId, replacement.id]);
  assert.equal(walkthroughState(withdrawn, "panel")?.withdrawalState, "done");
  await t.test("WE-07: both panels reach Step 7 after the actual replacement withdrawal", async () => {
    const lotView = await renderedWalkthrough(lotIssueId, true);
    assert.equal(lotView.previewCurrent, true);
    assert.match(lotView.action, /^Step 7 of 7: Preview 14 July.*Open source calibration.*14 July marker/);
    const calibrationView = await renderedWalkthrough(calibrationIssueId);
    assert.equal(calibrationView.previewCurrent, true);
    assert.match(calibrationView.action, /^Step 7 of 7: Preview 14 July.*14 July marker/);
  });
  await t.test("WE-07: an unavailable latest withdrawal receipt leaves lot preview unconfirmed", async () => {
    world.state.issues.delete(replacement.id);
    try {
      const lotView = await renderedWalkthrough(lotIssueId);
      assert.equal(lotView.previewCurrent, false);
      assert.match(lotView.action, /failed calibration|Open source calibration/i);
      assert.doesNotMatch(lotView.action, /choose the 14 July marker/i);
      assert.doesNotMatch(lotView.approvalAction, /choose the 14 July marker/i);
    } finally {
      world.state.issues.set(replacement.id, replacement);
    }
  });

  const labels = replacement.fields.labels;
  const withdrawnLabel = "asfound-notice-withdrawn";
  assert.ok(labels.includes(withdrawnLabel));

  await t.test("WE-13: a missing withdrawal marker calls for reconciliation instead of a no-op retry", async () => {
    replacement.fields.labels = labels.filter((label) => label !== withdrawnLabel);
    try {
      const damaged = await panel();
      const retry = await world.invokeLab("withdrawNotice", {
        ...evidence(damaged), lotId: "GP-26Q2", noticeIssueId: replacement.id,
      }, extension, MEMBER_ACCOUNT);
      const refreshed = await panel();
      assert.deepEqual({
        mayWithdraw: notice(damaged)?.obsoleteNotice?.mayWithdraw,
        retryAccepted: retry.ok,
        stillMissing: !replacement.fields.labels.includes(withdrawnLabel),
        unresolved: notice(refreshed)?.noticeUnresolved,
      }, { mayWithdraw: false, retryAccepted: false, stillMissing: true, unresolved: "unknown" });
      assert.match(retry.error ?? "", /restore.*asfound-notice-withdrawn/i);
      assert.match(notice(refreshed)?.obsoleteNotice?.withdrawalReason ?? "", /restore.*asfound-notice-withdrawn/i);
      assert.notEqual(walkthroughState(refreshed, "panel")?.withdrawalState, "done");
      await checkNoticeReview(/restore.*asfound-notice-withdrawn/i);
    } finally {
      replacement.fields.labels = labels;
    }
    assert.equal((await renderedWalkthrough(calibrationIssueId)).previewCurrent, true);
    assert.equal((await renderedWalkthrough(lotIssueId, true)).previewCurrent, true);
  });

  for (const shape of ["null", "absent"] as const) {
    await t.test(`WE-14: ${shape} withdrawal labels preserve both panels and defer preview`, async () => {
      if (shape === "null") Object.assign(replacement.fields, { labels: null });
      else Reflect.deleteProperty(replacement.fields, "labels");
      try {
        const snapshots = await Promise.all([calibrationIssueId, lotIssueId].map((id) =>
          world.invokeLab("panelSnapshot", {}, { project, issue: { id } }, MEMBER_ACCOUNT)));
        assert.deepEqual(snapshots.map(({ ok, error }) => ok ? true : error), [true, true]);
        const calibration = await panel();
        const approval = calibration.containment.holds.find(({ lotId }) => lotId === FIXTURE_HOLD_LOT);
        assert.equal(approval?.released, true);
        assert.equal(approval?.gate, "approved");
        assert.equal(notice(calibration)?.noticeUnresolved, "unknown");
        assert.equal(notice(calibration)?.obsoleteNotice, undefined);
        assert.notEqual(walkthroughState(calibration, "panel")?.withdrawalState, "done");
        await checkNoticeReview(/notice/i);
      } finally {
        replacement.fields.labels = labels;
      }
      assert.equal((await renderedWalkthrough(calibrationIssueId)).previewCurrent, true);
      assert.equal((await renderedWalkthrough(lotIssueId, true)).previewCurrent, true);
    });
  }
});

async function createOrdinaryItem(world: World, summary: string): Promise<{ id: string; key: string }> {
  const response = await world.userTransport("/rest/api/3/issue", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: {
        project: { id: world.options.projectId },
        issuetype: { id: world.options.issueTypeId },
        summary,
      },
    }),
  });
  assert.equal(response.status, 201);
  return JSON.parse(await response.text()) as { id: string; key: string };
}

async function transitionOrdinary(world: World, issueId: string, transitionId: string) {
  const response = await world.userTransport(`/rest/api/3/issue/${issueId}/transitions`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ transition: { id: transitionId } }),
  });
  const text = await response.text();
  return {
    status: response.status,
    body: text ? (JSON.parse(text) as { errorMessages?: string[] }) : undefined,
    issueStatus: world.issueStatus(issueId),
  };
}

async function resetThroughAdmin(page: AdminPage): Promise<void> {
  const document = page.document;
  const resetPanel = document.getElementById("reset-panel") as HTMLDetailsElement;
  resetPanel.open = true;
  const confirmation = document.getElementById("confirmation") as HTMLInputElement;
  confirmation.value = "RESET";
  confirmation.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
  const resetButton = document.getElementById("reset") as HTMLButtonElement;
  assert.equal(resetButton.disabled, false, "Reset is enabled after typing RESET");
  resetButton.click();
  assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "true");
  await page.settled();
  assert.equal(document.getElementById("status")!.textContent, "Sample lab reset. Settings retained.");
  assert.equal(document.getElementById("error")!.textContent, "");
}

if (SELECTABLE_SAMPLES.includes("thermal")) {
  for (const rerun of ["immediate Create", "reload then Create", "guided rerun", "explicit mass-v3 switch"]) {
    test(`SR-11: thermal Reset followed by ${rerun}`, async () => {
      const world = createWorld({ ...SECOND_RUN_OPTIONS });
      await configuredForCreate(world);
      let page = await launchAdmin(world);
      let choice = page.document.querySelector<HTMLSelectElement>("#sample-choice")!;
      assert.equal(choice.value, "mass-v3", "a fresh site defaults to mass-v3");
      choice.value = "thermal";
      choice.dispatchEvent(new page.dom.window.Event("change"));
      page.document.querySelector<HTMLButtonElement>("#create")!.click();
      await page.settled();
      const original = await world.db.listRecords(SITE);
      assert.equal(original.length, 13);
      const standards = original.filter(({ record }) => record.kind === "instrument");
      const events = await Promise.all(standards.map(({ issueId }) => world.db.getSampleEvents(SITE, issueId!)));
      assert.ok(events.some((entry) => entry !== undefined), "thermal Create stores event ownership");

      const resetStart = page.bridgeCalls.length;
      await resetThroughAdmin(page);
      assert.deepEqual(await world.db.listRecords(SITE), []);
      assert.deepEqual(sampleIssues(world), []);
      for (const { issueId } of standards)
        assert.equal(await world.db.getSampleEvents(SITE, issueId!), undefined);
      assert.equal(await world.db.getSampleOperation(SITE, true), undefined);
      assert.equal(page.bridgeCalls.slice(resetStart).some(({ name }) => name === "createSample"), false);

      if (rerun === "reload then Create") {
        page.dom.window.close();
        page = await launchAdmin(world);
        choice = page.document.querySelector<HTMLSelectElement>("#sample-choice")!;
      }
      const prepare = page.document.querySelector<HTMLButtonElement>("#prepare-walkthrough")!;
      const create = page.document.querySelector<HTMLButtonElement>("#create")!;
      const rerunStart = page.bridgeCalls.length;
      const sample = rerun === "explicit mass-v3 switch" ? "mass-v3" : "thermal";
      if (rerun === "guided rerun") {
        prepare.dispatchEvent(new page.dom.window.Event("click"));
        await page.settled();
        assert.deepEqual(page.bridgeCalls.slice(rerunStart), [], "guided setup cannot start a mass sample");
      }

      assert.equal(choice.value, "thermal");
      assert.equal(choice.disabled, false);
      assert.ok([...page.document.querySelectorAll<HTMLElement>("[data-mass]")].every((control) => control.hidden));
      if (sample === "mass-v3") {
        choice.value = sample;
        choice.dispatchEvent(new page.dom.window.Event("change"));
        assert.equal(prepare.hidden, false);
        await runGuidedSetup(page);
        assert.deepEqual(railStates(page.document), ["Done", "Done", "Done", "Done"]);
      } else {
        assert.equal(create.disabled, false);
        create.click();
        await page.settled();
      }
      assert.deepEqual(
        page.bridgeCalls.slice(rerunStart).find(({ name }) => name === "createSample")?.payload,
        { sample, projectId: world.options.projectId },
      );
      const ids = (await world.db.listRecords(SITE)).map(({ record }) => record.data.id);
      assert.ok(ids.includes(sample === "thermal" ? "CAL-PRT-OCT-FAILED" : "CAL-REF100G-NOV-FAILED"));
      assert.deepEqual(ids.sort(), sampleRecords(SAMPLES[sample]).map(({ data }) => data.id).sort());
    });
  }
}

async function assertBaselinePanel(world: World, failureIssueId: string): Promise<void> {
  const reply = await world.invokeLab(
    "panelSnapshot",
    {},
    { project: { id: world.options.projectId }, issue: { id: failureIssueId } },
    MEMBER_ACCOUNT,
  );
  assert.equal(reply.ok, true, reply.error);
  const panel = reply.value as unknown as PanelLike;
  assert.deepEqual(panel.report.counts, BASELINE_COUNTS);
  assert.equal(panel.report.results.length, BASELINE_RESULTS);
  assert.equal(panel.report.results.filter(flagged).length, BASELINE_FLAGGED);
  assert.equal(panel.lab.measurements.length, BASELINE_MEASUREMENTS);
}

async function assertGuidedRerun(world: World, page: AdminPage): Promise<string> {
  const document = page.document;
  assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
  assert.equal(document.getElementById("status")!.textContent, "Guided setup ready. Open the failed calibration to begin.");
  assert.equal(document.getElementById("problem")!.hidden, true);
  assert.match(
    document.getElementById("gate-protection")!.textContent ?? "",
    /^Workflow protection verified in Jira\./,
  );
  const records = await world.db.listRecords(SITE);
  const failure = records.find(
    (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES["mass-v3"].failureId,
  );
  const lot = records.find(
    (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
  );
  assert.ok(failure?.issueId && lot?.issueId, "the re-run maps fresh sample work items");
  const refusal = await world.releasePost(lot.issueId!, secondRunConfig(world).done.id);
  assert.equal(refusal.status, 400);
  assert.deepEqual(JSON.parse(await refusal.text()).errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
  return failure.issueId!;
}

const SECOND_RUN_CASES: { title: string; options: WorldOptions }[] = [
  { title: "baseline", options: SECOND_RUN_OPTIONS },
  { title: `fixture ${MULTI_TRANSITION_FIXTURE}`, options: MULTI_TRANSITION_OPTIONS },
  ...RECORDED_CHAINS.map((recorded) => ({
    title: `recorded ${recorded.file}`,
    options: recorded.options,
  })),
];

function secondRunSuffix(run: { title: string }): string {
  return run.title === "baseline" ? "" : ` [${run.title}]`;
}

for (const run of SECOND_RUN_CASES) {
  const suffix = secondRunSuffix(run);

  test(`second run: Reset after a full hero run keeps the standalone notice draft and guided setup runs again${suffix}`, { timeout: 120_000 }, async () => {
    const world = createWorld({ ...run.options });
    const page = await freshGuidedPage(world);
    await runGuidedSetup(page);
    const document = page.document;
    assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
    const notice = await heroRun(world, "complete");
    assert.equal(sampleIssues(world).length, 23);
    assertGatesOnGuardedTransitions(world, 1);
    const retained = world.issues.get(notice.noticeId);
    assert.ok(retained, "the withdrawn notice draft exists");
    const retainedBefore = snapshotIssue(retained);
    assert.deepEqual(retained.fields.description, notice.edited);
    assert.deepEqual(
      [...retained._props.keys()].sort(),
      ["asfound-notice", "asfound-notice-withdrawal"],
      "the retained draft keeps its notice and withdrawal history properties",
    );
    assert.ok(retained.fields.labels.includes("asfound-notice-withdrawn"));
    assert.ok(retained.fields.labels.includes("asfound-draft-notice"));

    await resetThroughAdmin(page);

    const remaining = sampleIssues(world);
    assert.deepEqual(remaining.map((issue) => issue.id), [notice.noticeId], "only the standalone notice draft remains");
    const retainedAfter = world.issues.get(notice.noticeId);
    assert.ok(retainedAfter, "Reset retains the edited withdrawn notice draft");
    assert.deepEqual(snapshotIssue(retainedAfter), retainedBefore, "the exact retained item, edits and history survive Reset");
    assert.deepEqual(retainedAfter.fields.description, notice.edited);
    const leftoverPropertyKeys: string[] = [];
    for (const issue of world.issues.values())
      if (issue.id !== notice.noticeId)
        for (const key of issue._props.keys())
          if (J569_PROPERTY_KEYS.includes(key)) leftoverPropertyKeys.push(`${issue.key}:${key}`);
    assert.deepEqual(leftoverPropertyKeys, [], "no other app property key from jira.ts:569 remains");
    assertGatesOnGuardedTransitions(world, 1);
    assert.equal((await world.db.listRecords(SITE)).length, 0);
    assert.ok(await world.db.getSettings(SITE), "Reset retains settings");

    await runGuidedSetup(page);
    const failureIssueId = await assertGuidedRerun(world, page);
    assert.deepEqual(snapshotIssue(world.issues.get(notice.noticeId)!), retainedBefore, "the retained item, edits and history survive the new four-step run");
    const refusal = await world.releasePost(
      (await world.db.listRecords(SITE)).find(
        (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
      )!.issueId!,
      secondRunConfig(world).done.id,
    );
    assert.equal(refusal.status, 400);
    assert.deepEqual(JSON.parse(await refusal.text()).errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);

    const selfTest = document.getElementById("self-test") as HTMLButtonElement;
    selfTest.click();
    assert.equal(document.getElementById("admin")!.getAttribute("aria-busy"), "true");
    await page.settled();
    await waitFor(
      () => assert.equal(document.getElementById("self-test-results")!.hidden, false),
      { container: document.body, timeout: 15000 },
    );
    const results = [...document.querySelectorAll("#self-test-results > li")];
    assert.equal(results[0].querySelector("strong")!.textContent, "Reference arithmetic: passed");
    assert.match(results[0].querySelector("p")!.textContent ?? "", /^71 of 71 reference rows match\./);
    await assertBaselinePanel(world, failureIssueId);
  });

  for (const keepValidator of [true, false]) {
    const variant = keepValidator ? "validator still installed" : "validator removed";

    for (const onset of ["interrupt", "complete"] as const) {
      const onsetLabel =
        onset === "interrupt" ? "interrupted onset at Done" : "completed onset at Held";
      test(`second run: reinstall after a full hero run with ${onsetLabel} (${variant}) stops before any Jira write${suffix}`, { timeout: 120_000 }, async () => {
        const first = createWorld({ ...run.options });
        const firstPage = await freshGuidedPage(first);
        await runGuidedSetup(firstPage);
        assert.deepEqual(railStates(firstPage.document), ["Done", "Done", "Done", "Done"]);
        const notice = await heroRun(first, onset);
        const firstRecords = await first.db.listRecords(SITE);
        const firstLot = firstRecords.find(
          (entry) => entry.record.kind === "lot" && entry.record.data.id === FIXTURE_HOLD_LOT,
        );
        const earlierFailure = firstRecords.find(
          (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES["mass-v3"].failureId,
        );
        assert.ok(firstLot?.issueId && earlierFailure?.issueId, "hero run mapped the lot and failure calibration");
        const config = secondRunConfig(first);
        if (onset === "interrupt")
          assert.deepEqual(first.issueStatus(firstLot.issueId), { id: config.done.to.id, name: config.done.to.name });
        else
          assert.deepEqual(first.issueStatus(firstLot.issueId), { id: HELD_STATUS_ID, name: "Held" });
        assert.equal(sampleIssues(first).length, 23);
        assertGatesOnGuardedTransitions(first, 1);
        const expectedMessage = earlierExpectation(first);
        const earlierSnapshot = snapshotSampleIssues(first);
        assert.ok(notice.noticeId);

        const second = createWorld({ ...run.options }, first.state);
        if (!keepValidator) {
          stripGateValidators(second);
          assertGatesOnGuardedTransitions(second, 0);
        }
        const secondStart = second.calls.length;

        const coldItem = await createOrdinaryItem(second, "Ordinary task before storage preparation");
        const cold = await transitionOrdinary(second, coldItem.id, config.done.id);
        assert.deepEqual(cold, { status: 204, body: undefined, issueStatus: config.done.to });

        let prepared: ResolverReply | undefined;
        for (let attempt = 0; attempt < 12; attempt++) {
          prepared = await second.invokeAdmin("prepareStorage");
          if (prepared.ok) break;
        }
        assert.equal(prepared?.ok, true, prepared?.error);
        const preparedItem = await createOrdinaryItem(second, "Ordinary task after storage preparation");
        const warm = await transitionOrdinary(second, preparedItem.id, config.done.id);
        assert.equal(warm.status, 204);
        assert.deepEqual(warm.issueStatus, config.done.to);

        const beforeTick = second.calls.length;
        const reconciled = await second.reconcile({}, { cloudId: SITE });
        assert.deepEqual(reconciled, { statusCode: 204 }, "the production reconcile handler returns 204");
        const tickCalls = second.calls.slice(beforeTick);
        assert.deepEqual(writeCalls(tickCalls), [], "the reconcile tick makes zero Jira writes");
        assert.deepEqual(tickCalls, [], "the reconcile tick makes no Jira call on the empty reinstalled storage");

        const panel = await second.invokeLab(
          "panelSnapshot",
          {},
          { project: { id: config.projectId }, issue: { id: earlierFailure.issueId } },
          MEMBER_ACCOUNT,
        );
        assert.equal(panel.ok, false);
        assert.equal(panel.error, SETUP_REQUIRED);
        assert.notEqual(panel.error, "The requested evidence is unavailable.");

        const configureStart = second.calls.length;
        const page = await launchAdmin(second);
        const preparedStart = second.calls.length;
        await configureSecondRun(page, config);
        await runGuidedSetup(page);

        const allCalls = second.calls.slice(secondStart);
        const configureCalls = second.calls.slice(configureStart);
        const preparedCalls = second.calls.slice(preparedStart);
        assert.deepEqual(
          issueOrWorkflowWrites(allCalls).map((call) => `${call.method} ${basePath(call.path)}`),
          [
            "POST /rest/api/3/issue",
            `POST /rest/api/3/issue/${coldItem.id}/transitions`,
            "POST /rest/api/3/issue",
            `POST /rest/api/3/issue/${preparedItem.id}/transitions`,
          ],
          "the only issue mutations are the deliberate ordinary probe transitions",
        );
        const claimWrites = appPropertyWrites(allCalls);
        assert.deepEqual(
          claimWrites.map((call) => call.method).sort(),
          ["DELETE", "DELETE", "PUT"],
          "the cold storage claim writes are disclosed separately",
        );
        assert.deepEqual(writeCalls(configureCalls), [], "Configure launch through refusal makes zero writes once storage is prepared");
        assert.deepEqual(writeCalls(preparedCalls), [], "zero writes of any kind from prepared Configure through refusal");
        assert.deepEqual(railStates(page.document), ["Done", "Stopped", "Not started", "Not started"]);
        const errorText = page.document.getElementById("error")!.textContent ?? "";
        assert.equal(errorText, expectedMessage);
        assert.notEqual(
          errorText,
          "The fictional lot is already in the release status. Put it back on hold before checking protection.",
        );
        assert.equal(errorText.includes("Duplicate sample records were found."), false);
        assert.equal(page.document.getElementById("status")!.textContent, "");
        assert.equal((await second.db.listRecords(SITE)).length, 0);
        assert.equal(sampleIssues(second).length, 23);
        assert.deepEqual(snapshotSampleIssues(second), earlierSnapshot, "the earlier sample items are unchanged");
      });
    }

    test(`second run: reinstall after setup only (${variant}) stops before any Jira write${suffix}`, { timeout: 120_000 }, async () => {
      const first = createWorld({ ...run.options });
      const firstPage = await freshGuidedPage(first);
      await runGuidedSetup(firstPage);
      assert.deepEqual(railStates(firstPage.document), ["Done", "Done", "Done", "Done"]);
      assert.equal(sampleIssues(first).length, 22);
      assertGatesOnGuardedTransitions(first, 1);
      const config = secondRunConfig(first);
      const expectedMessage = earlierExpectation(first);
      const earlierSnapshot = snapshotSampleIssues(first);

      const second = createWorld({ ...run.options }, first.state);
      if (!keepValidator) {
        stripGateValidators(second);
        assertGatesOnGuardedTransitions(second, 0);
      }
      const secondStart = second.calls.length;
      const page = await launchAdmin(second);
      assertStoragePreparation(page);
      const preparedStart = second.calls.length;
      await configureSecondRun(page, config);
      await runGuidedSetup(page);

      const allCalls = second.calls.slice(secondStart);
      const preparedCalls = second.calls.slice(preparedStart);
      assert.deepEqual(issueOrWorkflowWrites(allCalls), [], "no issue or workflow mutations throughout");
      const claimWrites = appPropertyWrites(allCalls);
      assert.deepEqual(
        claimWrites.map((call) => call.method).sort(),
        ["DELETE", "DELETE", "PUT"],
        "the cold storage claim writes are disclosed separately",
      );
      assert.equal(
        claimWrites.every((call) => basePath(call.path).startsWith("/rest/forge/1/app/properties/")),
        true,
      );
      assert.deepEqual(writeCalls(preparedCalls), [], "zero writes of any kind from prepared Configure through refusal");
      assert.deepEqual(railStates(page.document), ["Done", "Stopped", "Not started", "Not started"]);
      const errorText = page.document.getElementById("error")!.textContent ?? "";
      assert.equal(errorText, expectedMessage);
      assert.notEqual(
        errorText,
        "The fictional lot is already in the release status. Put it back on hold before checking protection.",
      );
      assert.equal(errorText.includes("Duplicate sample records were found."), false);
      assert.equal(page.document.getElementById("status")!.textContent, "");
      assert.equal((await second.db.listRecords(SITE)).length, 0);
      assert.equal(sampleIssues(second).length, 22);
      assert.deepEqual(snapshotSampleIssues(second), earlierSnapshot, "the earlier sample items are unchanged");
    });
  }

  test(`second run: reinstall then Reset before any Create makes no Jira write to earlier items${suffix}`, { timeout: 120_000 }, async () => {
    const first = createWorld({ ...run.options });
    const firstPage = await freshGuidedPage(first);
    await runGuidedSetup(firstPage);
    const notice = await heroRun(first, "complete");
    assert.equal(sampleIssues(first).length, 23);
    assert.equal(
      sampleIssues(first).filter((issue) => issue.id === notice.noticeId).length,
      1,
      "the hero run leaves the standalone notice draft",
    );
    const config = secondRunConfig(first);
    const expectedMessage = earlierExpectation(first);
    const earlierSnapshot = snapshotSampleIssues(first);

    const second = createWorld({ ...run.options }, first.state);
    const secondStart = second.calls.length;
    const page = await launchAdmin(second);
    assertStoragePreparation(page);
    const preparedStart = second.calls.length;
    await configureSecondRun(page, config);
    const form = page.document.getElementById("settings-form") as HTMLFormElement;
    form.dispatchEvent(new page.dom.window.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(page.document.getElementById("admin")!.getAttribute("aria-busy"), "true");
    await page.settled();
    assert.equal(page.document.getElementById("status")!.textContent, "Settings saved.");
    assert.equal((await second.db.listRecords(SITE)).length, 0);

    const confirmation = page.document.getElementById("confirmation") as HTMLInputElement;
    const resetButton = page.document.getElementById("reset") as HTMLButtonElement;
    assert.equal(confirmation.disabled, true, "confirmation is disabled with no sample generation");
    assert.equal(resetButton.disabled, true, "Reset is disabled with no mapped sample lab");
    confirmation.value = "RESET";
    confirmation.dispatchEvent(new page.dom.window.Event("input", { bubbles: true }));
    assert.equal(resetButton.disabled, true, "Reset stays disabled after typing RESET with no sample generation");

    const before = snapshotIssues(second);
    const callsBefore = second.calls.length;
    const reset = await second.invokeAdmin("resetSample", {
      confirmation: "RESET",
      generation: legacyResetGeneration([]),
    });
    assert.equal(reset.ok, false);
    assert.equal(reset.error, "The sample lab changed. Reload and confirm Reset for the current sample lab.");
    assert.deepEqual(writeCalls(second.calls.slice(callsBefore)), []);
    assert.deepEqual(snapshotIssues(second), before);
    assert.equal(sampleIssues(second).length, 23);

    await runGuidedSetup(page);
    assert.deepEqual(railStates(page.document), ["Done", "Stopped", "Not started", "Not started"]);
    assert.equal(page.document.getElementById("error")!.textContent, expectedMessage);
    assert.equal((await second.db.listRecords(SITE)).length, 0);
    assert.equal(sampleIssues(second).length, 23);
    assert.deepEqual(snapshotSampleIssues(second), earlierSnapshot, "all 23 earlier items are byte-identical");

    assert.deepEqual(issueOrWorkflowWrites(second.calls.slice(secondStart)), [], "no issue or workflow mutations throughout");
    const claimWrites = appPropertyWrites(second.calls.slice(secondStart));
    assert.deepEqual(
      claimWrites.map((call) => call.method).sort(),
      ["DELETE", "DELETE", "PUT"],
      "the cold storage claim writes are disclosed separately",
    );
    assert.deepEqual(writeCalls(second.calls.slice(preparedStart)), [], "zero writes of any kind from prepared Configure through refusal");
  });

  test(`second run: Reset and rerun keep a pending notice draft after a lost acknowledgement${suffix}`, { timeout: 120_000 }, async () => {
    const world = createWorld({ ...run.options });
    const page = await freshGuidedPage(world);
    await runGuidedSetup(page);
    const document = page.document;
    assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
    const records = await world.db.listRecords(SITE);
    const failure = records.find(
      (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES["mass-v3"].failureId,
    );
    const q2 = records.find(
      (entry) => entry.record.kind === "lot" && entry.record.data.id === "GP-26Q2",
    );
    assert.ok(failure?.issueId && q2?.issueId, "failure calibration and GP-26Q2 are mapped");
    const failExt = { project: { id: world.options.projectId }, issue: { id: failure.issueId } };
    const before = await memberPanel(world, failure.issueId);

    world.loseNextNoticeAck();
    const drafted = await world.invokeLab(
      "draftNotice",
      { lotId: "GP-26Q2", hash: before.report.hash, revision: before.revision },
      failExt,
      MEMBER_ACCOUNT,
    );
    assert.equal(drafted.ok, false);
    assert.equal(drafted.error, "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.");
    const pendingNotices = sampleIssues(world).filter((issue) => issue._props.has("asfound-notice"));
    assert.equal(pendingNotices.length, 1, "Jira holds the pending notice draft");
    const pending = pendingNotices[0];
    assert.ok(pending.fields.labels.includes("asfound-draft-notice"));
    assert.ok(pending.fields.labels.some((label) => /^asfound-notice-[a-f0-9]{24}$/.test(label)));
    const pendingState = await world.db.getContainment(SITE, q2.issueId);
    assert.equal(pendingState?.notice?.pending, true);
    assert.equal(pendingState?.notice?.issueId, undefined);
    assert.equal(pendingState?.notice?.label, pending.fields.labels.find((label) => /^asfound-notice-[a-f0-9]{24}$/.test(label)));
    const pendingSnapshot = snapshotIssue(pending);

    await resetThroughAdmin(page);
    assert.deepEqual(sampleIssues(world).map((issue) => issue.id), [pending.id], "only the pending standalone notice remains");
    assert.deepEqual(snapshotIssue(pending), pendingSnapshot, "the pending notice draft survives Reset unchanged");
    assert.deepEqual([...pending._props.keys()].sort(), ["asfound-notice"]);
    assert.equal((await world.db.listRecords(SITE)).length, 0);

    await runGuidedSetup(page);
    const failureIssueId = await assertGuidedRerun(world, page);
    assert.deepEqual(snapshotIssue(pending), pendingSnapshot, "the pending notice draft survives the new four-step run");
    await assertBaselinePanel(world, failureIssueId);
  });

  test(`second run: Reset and rerun keep three successive notice revisions${suffix}`, { timeout: 120_000 }, async () => {
    const world = createWorld({ ...run.options });
    const page = await freshGuidedPage(world);
    await runGuidedSetup(page);
    const document = page.document;
    assert.deepEqual(railStates(document), ["Done", "Done", "Done", "Done"]);
    const records = await world.db.listRecords(SITE);
    const failure = records.find(
      (entry) => entry.record.kind === "calibration" && entry.record.data.id === SAMPLES["mass-v3"].failureId,
    );
    assert.ok(failure?.issueId, "failure calibration is mapped");
    const failExt = { project: { id: world.options.projectId }, issue: { id: failure.issueId } };
    const projectExt = { project: { id: world.options.projectId } };
    const draft = async (lotId: string) => {
      const panel = await memberPanel(world, failure.issueId!);
      const reply = await world.invokeLab(
        "draftNotice",
        { lotId, hash: panel.report.hash, revision: panel.revision },
        failExt,
        MEMBER_ACCOUNT,
      );
      assert.equal(reply.ok, true, reply.error);
      return (reply.value as { noticeIssueId: string }).noticeIssueId;
    };

    const notice1 = await draft("GP-26Q2");
    const original = await labMeasurements(world);
    const row = original.find((entry) => entry.id === "GP-BAL02-10");
    assert.ok(row, "a measurement outside GP-26Q2 exists");
    const firstSave = await memberPanel(world, failure.issueId);
    const savedForward = await world.invokeLab(
      "saveMeasurements",
      { revision: firstSave.revision, rows: [{ ...row, value: row.value + 1 }] },
      projectExt,
      MEMBER_ACCOUNT,
    );
    assert.equal(savedForward.ok, true, savedForward.error);
    const notice2 = await draft("GP-26Q2");
    assert.notEqual(notice2, notice1);

    const secondSave = await memberPanel(world, failure.issueId);
    const savedAgain = await world.invokeLab(
      "saveMeasurements",
      { revision: secondSave.revision, rows: [{ ...row, value: row.value + 2 }] },
      projectExt,
      MEMBER_ACCOUNT,
    );
    assert.equal(savedAgain.ok, true, savedAgain.error);
    const notice3 = await draft("GP-26Q2");
    assert.equal(new Set([notice1, notice2, notice3]).size, 3, "three distinct notice revisions exist");
    for (const id of [notice1, notice2, notice3]) {
      assert.ok(world.issues.get(id)?.fields.labels.includes("asfound-draft-notice"));
      assert.ok(world.issues.get(id)?._props.has("asfound-notice"));
    }
    assert.ok(world.issues.get(notice1)!.fields.labels.includes("asfound-notice-superseded"));
    assert.ok(world.issues.get(notice2)!.fields.labels.includes("asfound-notice-superseded"));
    assert.equal(world.issues.get(notice3)!.fields.labels.includes("asfound-notice-superseded"), false);
    const drafts = [notice1, notice2, notice3];
    const expectedProperties = [
      ["asfound-notice"],
      ["asfound-notice"],
      ["asfound-notice"],
    ];
    const draftsBefore = drafts.map((id) => snapshotIssue(world.issues.get(id)!));

    await resetThroughAdmin(page);
    assert.deepEqual(
      sampleIssues(world).map((issue) => issue.id).sort(),
      [...drafts].sort(),
      "all three standalone notice revisions remain after Reset",
    );
    for (let index = 0; index < drafts.length; index += 1) {
      const retained = world.issues.get(drafts[index])!;
      assert.deepEqual(snapshotIssue(retained), draftsBefore[index], "the exact notice revision survives Reset");
      assert.deepEqual([...retained._props.keys()].sort(), expectedProperties[index]);
    }
    assert.equal((await world.db.listRecords(SITE)).length, 0);

    await runGuidedSetup(page);
    const failureIssueId = await assertGuidedRerun(world, page);
    for (let index = 0; index < drafts.length; index += 1)
      assert.deepEqual(
        snapshotIssue(world.issues.get(drafts[index])!),
        draftsBefore[index],
        "the exact notice revision survives the new four-step run",
      );
    await assertBaselinePanel(world, failureIssueId);
  });
}

function instrumentRecord(id: string) {
  return {
    version: 1,
    kind: "instrument",
    sample: true,
    data: { id, kind: "instrument", unit: "mg" },
  };
}

function lotRecord(id: string, instrumentId: string) {
  return {
    version: 1,
    kind: "lot",
    sample: true,
    data: {
      id,
      customer: "Fictional Customer Z",
      shipped: false,
      instrumentIds: [instrumentId],
      specifications: [
        {
          instrumentId,
          lower: 0,
          upper: 10,
          U: 1,
          k: 2,
          decisionRule: { kind: "simple" },
        },
      ],
    },
  };
}

function recordIdentityLabel(record: { kind: string; data: { id: string } }): string {
  return `asfound-${createHash("sha256")
    .update(`${record.kind}:${record.data.id}`)
    .digest("hex")
    .slice(0, 20)}`;
}

async function craftSampleItem(
  world: World,
  input: {
    labels: string[];
    properties?: { key: string; value: unknown }[];
    summary?: string;
  },
): Promise<{ id: string; key: string }> {
  const response = await world.userTransport("/rest/api/3/issue", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      fields: {
        project: { id: world.options.projectId },
        issuetype: { id: world.options.issueTypeId },
        summary: input.summary ?? "Crafted sample-labeled item",
        labels: ["asfound-sample-v1", ...input.labels],
      },
      properties: input.properties ?? [],
    }),
  });
  assert.equal(response.status, 201);
  return JSON.parse(await response.text()) as { id: string; key: string };
}

function draftNoticeIdentity() {
  const suffix = "b".repeat(64);
  return {
    property: {
      version: 1,
      draft: true,
      lotId: "GP-26Q2",
      lotIssueId: "60010",
      calibrationIssueId: "60005",
      hash: "a".repeat(64),
      revision: suffix,
    },
    withdrawal: {
      version: 1,
      original: { calibrationIssueId: "60005", hash: "a".repeat(64), revision: suffix },
      superseding: { calibrationIssueId: "60005", hash: "c".repeat(64), revision: "d".repeat(64) },
    },
  };
}

async function configuredForCreate(world: World): Promise<void> {
  let prepared: ResolverReply | undefined;
  for (let attempt = 0; attempt < 12; attempt++) {
    prepared = await world.invokeAdmin("prepareStorage");
    if (prepared.ok) break;
  }
  assert.equal(prepared?.ok, true, prepared?.error);
  const boot = await world.invokeAdmin("bootstrap");
  assert.equal(boot.ok, true, boot.error);
  const payload: Record<string, unknown> = {
    settingsVersion: boot.value!.settingsVersion,
    projectId: world.options.projectId,
    issueTypeId: world.options.issueTypeId,
    linkTypeId: LINK_TYPE_ID,
    policy: "step",
    writeBack: "system",
    releaseStatus: world.options.releaseStatus,
  };
  if (world.options.additionalReleaseStatuses)
    payload.additionalReleaseStatuses = world.options.additionalReleaseStatuses;
  const saved = await world.invokeAdmin("saveSettings", payload);
  assert.equal(saved.ok, true, saved.error);
}

async function attemptCreate(world: World): Promise<ResolverReply> {
  await configuredForCreate(world);
  return world.invokeAdmin("createSample", {
    sample: "mass-v3",
    projectId: world.options.projectId,
  });
}

async function craftEarlierReleaseLot(
  world: World,
  lotId: string,
  instrumentId: string,
): Promise<{ id: string; key: string }> {
  const lot = lotRecord(lotId, instrumentId);
  const created = await craftSampleItem(world, {
    labels: [recordIdentityLabel(lot)],
    properties: [{ key: "asfound", value: lot }],
  });
  world.issues.get(created.id)!.fields.status = { ...secondRunConfig(world).done.to };
  return created;
}

function eventProbeValue(at: string) {
  return { version: 1, id: "x", instrumentId: "y", at, kind: "maintenance", summary: "z" };
}

const EVENT_PROBE_LABELS = ["asfound-event", `asfound-event-${"a".repeat(24)}`];

test("second run: Create refuses an earlier record carrying an explicit Containment property key", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const record = instrumentRecord("BAL-91");
  const created = await craftSampleItem(world, {
    labels: [recordIdentityLabel(record)],
    properties: [
      { key: "asfound", value: record },
      { key: "asfound-lookback", value: { hash: "e".repeat(64) } },
    ],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, earlierStopMessage(1, created.key));
});

test("second run: Create refuses a work item carrying the held marker", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const record = instrumentRecord("BAL-92");
  const created = await craftSampleItem(world, {
    labels: [recordIdentityLabel(record), "asfound-held"],
    properties: [{ key: "asfound", value: record }],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, earlierStopMessage(1, created.key));
});

test("second run: Create refuses a verified lot in a release status", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const record = lotRecord("GP-2691", "BAL-93");
  const created = await craftSampleItem(world, {
    labels: [recordIdentityLabel(record)],
    properties: [{ key: "asfound", value: record }],
  });
  const lot = world.issues.get(created.id)!;
  lot.fields.status = { ...world.guardedTransitions[0].to };
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, earlierStopMessage(1, created.key));
});

test("second run: Create allows a plain instrument record carrying only asfound", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const record = instrumentRecord("BAL-94");
  await craftSampleItem(world, {
    labels: [recordIdentityLabel(record)],
    properties: [{ key: "asfound", value: record }],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, true, reply.error);
});

test("second run: Create ignores an unrelated third-party property on a plain record", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const record = instrumentRecord("BAL-95");
  await craftSampleItem(world, {
    labels: [recordIdentityLabel(record)],
    properties: [
      { key: "asfound", value: record },
      { key: "third.party", value: { note: "unrelated" } },
    ],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, true, reply.error);
});

test("second run: Create asks for inspection instead of deletion for a label-only item", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const created = await craftSampleItem(world, { labels: [] });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, ambiguousStopMessage(1, created.key));
  assert.equal(reply.error!.includes("Delete"), false);
});

test("second run: Create asks for inspection for an item carrying only the sample label and a third-party property", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const created = await craftSampleItem(world, {
    labels: [],
    properties: [{ key: "third.party", value: { note: "unrelated" } }],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, ambiguousStopMessage(1, created.key));
  assert.equal(reply.error!.includes("Delete"), false);
});

test("second run: Create asks for inspection when the asfound property is malformed", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const created = await craftSampleItem(world, {
    labels: ["asfound-0123456789abcdef0123"],
    properties: [{ key: "asfound", value: { version: 1, kind: "bogus", sample: true, data: {} } }],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, ambiguousStopMessage(1, created.key));
  assert.equal(reply.error!.includes("Delete"), false);
});

test("second run: Create excludes unrelated items from the earlier-installation count and example", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const unrelated = await craftSampleItem(world, { labels: [] });
  const lot = lotRecord("GP-2692", "BAL-96");
  const lotItem = await craftSampleItem(world, {
    labels: [recordIdentityLabel(lot)],
    properties: [{ key: "asfound", value: lot }],
  });
  world.issues.get(lotItem.id)!.fields.status = { ...world.guardedTransitions[0].to };
  const held = instrumentRecord("BAL-97");
  const heldItem = await craftSampleItem(world, {
    labels: [recordIdentityLabel(held), "asfound-held"],
    properties: [{ key: "asfound", value: held }],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(
    reply.error,
    `${earlierStopMessage(2, lotItem.key)}${ambiguousNote(1)}`,
  );
  assert.equal(reply.error!.includes(unrelated.key), false);
  assert.equal(reply.error!.includes(heldItem.key), false);
});

test("second run: Create exempts a well-formed standalone withdrawn notice draft", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const identity = draftNoticeIdentity();
  await craftSampleItem(world, {
    labels: ["asfound-notice-aaaaaaaaaaaaaaaaaaaaaaaa", "asfound-draft-notice", "asfound-notice-withdrawn"],
    properties: [
      { key: "asfound-notice", value: identity.property },
      { key: "asfound-notice-withdrawal", value: identity.withdrawal },
    ],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, true, reply.error);
});

test("second run: Create still counts a held marker while excluding a standalone notice draft", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const identity = draftNoticeIdentity();
  await craftSampleItem(world, {
    labels: ["asfound-notice-bbbbbbbbbbbbbbbbbbbbbbbb", "asfound-draft-notice"],
    properties: [{ key: "asfound-notice", value: identity.property }],
  });
  const held = instrumentRecord("BAL-98");
  const heldItem = await craftSampleItem(world, {
    labels: [recordIdentityLabel(held), "asfound-held"],
    properties: [{ key: "asfound", value: held }],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, earlierStopMessage(1, heldItem.key));
});

test("second run: Create asks for inspection for a notice item with a conflicting record identity", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const identity = draftNoticeIdentity();
  const record = instrumentRecord("BAL-99");
  const created = await craftSampleItem(world, {
    labels: [
      recordIdentityLabel(record),
      "asfound-notice-cccccccccccccccccccccccc",
      "asfound-draft-notice",
    ],
    properties: [
      { key: "asfound", value: record },
      { key: "asfound-notice", value: identity.property },
    ],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, ambiguousStopMessage(1, created.key));
  assert.equal(reply.error!.includes("Delete"), false);
});

test("second run: the baseline world keeps a single guarded transition while the three-way fixture exposes three", () => {
  const baseline = createWorld({ ...SECOND_RUN_OPTIONS });
  assert.equal(baseline.guardedTransitions.length, 1);
  assert.equal(secondRunConfig(baseline).done.to.name, "Done");
  const multi = createWorld({ ...MULTI_TRANSITION_OPTIONS });
  assert.equal(multi.guardedTransitions.length, 3);
  assert.deepEqual(
    [...new Set(multi.guardedTransitions.map((transition) => transition.to.name))].sort(),
    ["Done", "Released"],
  );
  assert.equal(secondRunConfig(multi).done.to.name, "Done");
});

test("second run: Create asks for inspection for a lone held label without Containment properties", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const created = await craftSampleItem(world, { labels: ["asfound-held"] });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, ambiguousStopMessage(1, created.key));
  assert.equal(reply.error!.includes("Delete"), false);
});

test("second run: a lone held label is excluded from the earlier-installation count and example", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const malformed = await craftSampleItem(world, { labels: ["asfound-held"] });
  const earlier = await craftEarlierReleaseLot(world, "GP-2693", "BAL-100");
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, `${earlierStopMessage(1, earlier.key)}${ambiguousNote(1)}`);
  assert.equal(reply.error!.includes(malformed.key), false);
});

test("second run: Create asks for inspection for an event item whose payload has an invalid time", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const created = await craftSampleItem(world, {
    labels: EVENT_PROBE_LABELS,
    properties: [{ key: "asfound-event", value: eventProbeValue("not-a-time") }],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, ambiguousStopMessage(1, created.key));
  assert.equal(reply.error!.includes("Delete"), false);
});

test("second run: an event item with an invalid time is excluded from the earlier-installation count and example", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const malformed = await craftSampleItem(world, {
    labels: EVENT_PROBE_LABELS,
    properties: [{ key: "asfound-event", value: eventProbeValue("not-a-time") }],
  });
  const earlier = await craftEarlierReleaseLot(world, "GP-2694", "BAL-101");
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, `${earlierStopMessage(1, earlier.key)}${ambiguousNote(1)}`);
  assert.equal(reply.error!.includes(malformed.key), false);
});

test("second run: Create asks for inspection for an event item carrying a conflicting record identity label", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const created = await craftSampleItem(world, {
    labels: [...EVENT_PROBE_LABELS, `asfound-${"b".repeat(20)}`],
    properties: [{ key: "asfound-event", value: eventProbeValue("2026-07-14T00:00:00Z") }],
  });
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, ambiguousStopMessage(1, created.key));
  assert.equal(reply.error!.includes("Delete"), false);
});

test("second run: an event item with a conflicting record identity label is excluded from the earlier-installation count and example", async () => {
  const world = createWorld({ ...SECOND_RUN_OPTIONS });
  const malformed = await craftSampleItem(world, {
    labels: [...EVENT_PROBE_LABELS, `asfound-${"b".repeat(20)}`],
    properties: [{ key: "asfound-event", value: eventProbeValue("2026-07-14T00:00:00Z") }],
  });
  const earlier = await craftEarlierReleaseLot(world, "GP-2695", "BAL-102");
  const reply = await attemptCreate(world);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, `${earlierStopMessage(1, earlier.key)}${ambiguousNote(1)}`);
  assert.equal(reply.error!.includes(malformed.key), false);
});

async function setupOnlyWorld(
  options: WorldOptions = SECOND_RUN_OPTIONS,
): Promise<World> {
  const world = createWorld({ ...options });
  await configuredForCreate(world);
  let created = await world.invokeAdmin("createSample", {
    sample: "mass-v3",
    projectId: options.projectId,
  });
  assert.equal(created.ok, true, created.error);
  while (created.value && created.value.done !== true) {
    const operation = created.value.operation;
    assert.equal(typeof operation, "string");
    created = await world.invokeAdmin("createSample", { operation });
    assert.equal(created.ok, true, created.error);
  }
  assert.equal(sampleIssues(world).length, 22);
  return world;
}

function eventSampleIssue(world: World, eventId: string): FakeIssue {
  const found = sampleIssues(world).find((issue) => {
    const value = issue._props.get("asfound-event");
    return (
      value !== null &&
      typeof value === "object" &&
      (value as { id?: unknown }).id === eventId
    );
  });
  assert.ok(found, `the earlier setup created event ${eventId}`);
  return found;
}

function firstSampleKey(world: World): string {
  const first = sampleIssues(world)[0];
  assert.ok(first, "the earlier setup created sample items");
  return first.key;
}

test("second run: Create excludes a swapped event payload from the earlier-installation count and example", async () => {
  const first = await setupOnlyWorld();
  const maintenance = eventSampleIssue(first, "EV-0512-MAINT");
  const tag = eventSampleIssue(first, "EV-0714-TAG");
  assert.notEqual(maintenance.id, tag.id);
  maintenance._props.set(
    "asfound-event",
    structuredClone(tag._props.get("asfound-event")),
  );
  const exampleKey = firstSampleKey(first);
  assert.notEqual(exampleKey, maintenance.key);
  const before = snapshotSampleIssues(first);
  const second = createWorld({ ...SECOND_RUN_OPTIONS }, first.state);
  const marker = second.calls.length;
  const reply = await attemptCreate(second);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, `${earlierStopMessage(21, exampleKey)}${ambiguousNote(1)}`);
  assert.equal(reply.error!.includes(maintenance.key), false);
  assert.deepEqual(snapshotSampleIssues(second), before);
  assert.deepEqual(issueOrWorkflowWrites(second.calls.slice(marker)), []);
});

test("second run: Create asks for inspection only for an isolated foreign event item", async () => {
  const first = await setupOnlyWorld();
  const maintenance = eventSampleIssue(first, "EV-0512-MAINT");
  const tag = eventSampleIssue(first, "EV-0714-TAG");
  maintenance._props.set(
    "asfound-event",
    structuredClone(tag._props.get("asfound-event")),
  );
  const isolatedId = maintenance.id;
  const isolatedKey = maintenance.key;
  for (const issue of sampleIssues(first))
    if (issue.id !== isolatedId) first.state.issues.delete(issue.id);
  assert.deepEqual(
    sampleIssues(first).map((issue) => issue.id),
    [isolatedId],
    "only the swapped event item remains",
  );
  const before = snapshotSampleIssues(first);
  const second = createWorld({ ...SECOND_RUN_OPTIONS }, first.state);
  const marker = second.calls.length;
  const reply = await attemptCreate(second);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, ambiguousStopMessage(1, isolatedKey));
  assert.equal(reply.error!.includes("Delete"), false);
  assert.deepEqual(snapshotSampleIssues(second), before);
  assert.deepEqual(issueOrWorkflowWrites(second.calls.slice(marker)), []);
});

test("second run: Create excludes a duplicated event identity from the earlier-installation count and example", async () => {
  const first = await setupOnlyWorld();
  const original = eventSampleIssue(first, "EV-0512-MAINT");
  const duplicate = await craftSampleItem(first, {
    labels: original.fields.labels.filter((label) => label !== "asfound-sample-v1"),
    properties: [
      {
        key: "asfound-event",
        value: structuredClone(original._props.get("asfound-event")),
      },
    ],
  });
  assert.equal(sampleIssues(first).length, 23);
  const exampleKey = firstSampleKey(first);
  assert.notEqual(exampleKey, duplicate.key);
  const before = snapshotSampleIssues(first);
  const second = createWorld({ ...SECOND_RUN_OPTIONS }, first.state);
  const marker = second.calls.length;
  const reply = await attemptCreate(second);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, `${earlierStopMessage(22, exampleKey)}${ambiguousNote(1)}`);
  assert.equal(reply.error!.includes(duplicate.key), false);
  assert.deepEqual(snapshotSampleIssues(second), before);
  assert.deepEqual(issueOrWorkflowWrites(second.calls.slice(marker)), []);
});

test("second run: Create asks for inspection for an event recovered after an interrupted create", async () => {
  const first = createWorld({ ...SECOND_RUN_OPTIONS });
  await configuredForCreate(first);
  const projectId = first.options.projectId;
  first.loseNextEventAck("EV-0512-MAINT");
  let operation = "";
  let reply = await first.invokeAdmin("createSample", { sample: "mass-v3", projectId });
  while (reply.ok && reply.value?.done !== true) {
    operation = String(reply.value?.operation);
    assert.match(operation, /\S/, "Create returns an operation to resume");
    reply = await first.invokeAdmin("createSample", { operation });
  }
  assert.equal(reply.ok, false);
  assert.equal(reply.error, "Containment stopped on an unexpected reply from Jira or storage. Retry; if it repeats, open Configure and run Self-test.");
  const maintenance = eventSampleIssue(first, "EV-0512-MAINT");
  let resumed = await first.invokeAdmin("createSample", { operation });
  while (resumed.ok && resumed.value?.done !== true)
    resumed = await first.invokeAdmin("createSample", {
      operation: String(resumed.value?.operation ?? operation),
    });
  assert.equal(resumed.ok, true, resumed.error);
  assert.equal(resumed.value?.done, true);
  assert.equal(sampleIssues(first).length, 22);
  const standard = sampleIssues(first).find((issue) =>
    issue._props.has("asfound-event-setup"),
  );
  assert.ok(standard, "the standard carries the sample event mirror");
  const setup = standard._props.get("asfound-event-setup") as {
    events: { event: { id: string }; issueId?: string; recovered?: boolean }[];
  };
  const entry = setup.events.find((candidate) => candidate.event.id === "EV-0512-MAINT");
  assert.ok(entry, "the event mirror lists the maintenance event");
  assert.equal(entry.issueId, maintenance.id);
  assert.equal(entry.recovered, true);
  const exampleKey = firstSampleKey(first);
  assert.notEqual(exampleKey, maintenance.key);
  const before = snapshotSampleIssues(first);
  const second = createWorld({ ...SECOND_RUN_OPTIONS }, first.state);
  const marker = second.calls.length;
  const secondReply = await attemptCreate(second);
  assert.equal(secondReply.ok, false);
  assert.equal(secondReply.error, `${earlierStopMessage(21, exampleKey)}${ambiguousNote(1)}`);
  assert.equal(secondReply.error!.includes(maintenance.key), false);
  assert.deepEqual(snapshotSampleIssues(second), before);
  assert.deepEqual(issueOrWorkflowWrites(second.calls.slice(marker)), []);
});

test("second run: Create asks for inspection for an event entry marked recovered in the mirror", async () => {
  const first = await setupOnlyWorld();
  const maintenance = eventSampleIssue(first, "EV-0512-MAINT");
  const standard = sampleIssues(first).find((issue) =>
    issue._props.has("asfound-event-setup"),
  );
  assert.ok(standard, "the standard carries the sample event mirror");
  const setup = structuredClone(standard._props.get("asfound-event-setup")) as {
    events: { event: { id: string }; issueId?: string; recovered?: boolean }[];
  };
  const entry = setup.events.find((candidate) => candidate.event.id === "EV-0512-MAINT");
  assert.ok(entry, "the event mirror lists the maintenance event");
  assert.equal(entry.issueId, maintenance.id);
  assert.equal(entry.recovered, undefined);
  entry.recovered = true;
  standard._props.set("asfound-event-setup", setup);
  const exampleKey = firstSampleKey(first);
  assert.notEqual(exampleKey, maintenance.key);
  const before = snapshotSampleIssues(first);
  const second = createWorld({ ...SECOND_RUN_OPTIONS }, first.state);
  const marker = second.calls.length;
  const reply = await attemptCreate(second);
  assert.equal(reply.ok, false);
  assert.equal(reply.error, `${earlierStopMessage(21, exampleKey)}${ambiguousNote(1)}`);
  assert.equal(reply.error!.includes(maintenance.key), false);
  assert.deepEqual(snapshotSampleIssues(second), before);
  assert.deepEqual(issueOrWorkflowWrites(second.calls.slice(marker)), []);
});

test("judging clock keeps step 1 and the gate unchanged at both window edges", { timeout: 120_000 }, async () => {
  const answers: ClockAnswer[] = [];
  for (const date of CLOCK_DATES) {
    const answer = await runClockCase(date);
    assert.equal(answer.fitAt, date);
    assert.equal(answer.gate.status, 400);
    assert.deepEqual(answer.gate.errorMessages, [NATIVE_RELEASE_REFUSAL_MESSAGES["awaiting-approval"]]);
    assert.deepEqual(answer.snapshot.counts, { ...BASELINE_COUNTS });
    assert.equal(answer.snapshot.results, BASELINE_RESULTS);
    assert.equal(answer.snapshot.flagged, BASELINE_FLAGGED);
    assert.equal(answer.snapshot.measurements, BASELINE_MEASUREMENTS);
    assert.equal(answer.fit.instrumentId, "BAL-01");
    assert.equal(answer.fit.refused, true);
    assert.deepEqual(answer.fit.missingExpiry, ["BAL-01", "REF-100G"]);
    assert.deepEqual(answer.fit.reasons, [
      "REF-100G failed calibration CAL-REF100G-NOV-FAILED.",
      "BAL-01 remains in the traceability window of failed calibration CAL-REF100G-NOV-FAILED.",
    ]);
    answers.push(answer);
  }
  const [first, second] = answers;
  assert.deepEqual(second.snapshot, first.snapshot);
  assert.deepEqual(second.gate, first.gate);
  assert.deepEqual(second.fit, first.fit);
});
